create table public.shuttle_locations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 120),
  is_airport boolean not null default false
);
create unique index shuttle_locations_name_key on public.shuttle_locations (lower(name));

create table public.shuttle_routes (
  id uuid primary key default gen_random_uuid(),
  origin uuid not null references public.shuttle_locations(id),
  destination uuid not null references public.shuttle_locations(id),
  estimated_duration_minutes integer not null check (estimated_duration_minutes between 1 and 1440),
  buffer_minutes integer not null default 0 check (buffer_minutes between 0 and 1440),
  is_active boolean not null default true,
  unique (origin, destination),
  check (origin <> destination)
);

alter table public.shuttle_locations enable row level security;
alter table public.shuttle_routes enable row level security;
revoke all on public.shuttle_locations, public.shuttle_routes from public, anon, authenticated;
grant select, insert on public.shuttle_locations, public.shuttle_routes to authenticated;
grant update (estimated_duration_minutes, buffer_minutes, is_active) on public.shuttle_routes to authenticated;
grant select on public.shuttle_locations, public.shuttle_routes to service_role;
create policy "admins read shuttle locations" on public.shuttle_locations for select to authenticated using (public.is_admin());
create policy "admins add shuttle locations" on public.shuttle_locations for insert to authenticated with check (public.is_admin());
create policy "admins read shuttle routes" on public.shuttle_routes for select to authenticated using (public.is_admin());
create policy "admins add shuttle routes" on public.shuttle_routes for insert to authenticated with check (public.is_admin());
create policy "admins update shuttle route settings" on public.shuttle_routes for update to authenticated using (public.is_admin()) with check (public.is_admin());

insert into public.shuttle_locations (name, is_airport)
values ('AmanVilla Parking', false), ('KLIA T1', true), ('KLIA T2', true), ('ERL Salak Tinggi', false);

-- Initial planning estimates. Each direction can be tuned independently.
insert into public.shuttle_routes (origin, destination, estimated_duration_minutes, buffer_minutes)
select origin.id, destination.id, seed.minutes, 10
from (values
  ('AmanVilla Parking', 'KLIA T1', 20), ('KLIA T1', 'AmanVilla Parking', 20),
  ('AmanVilla Parking', 'KLIA T2', 25), ('KLIA T2', 'AmanVilla Parking', 25),
  ('AmanVilla Parking', 'ERL Salak Tinggi', 10), ('ERL Salak Tinggi', 'AmanVilla Parking', 10)
) seed(origin, destination, minutes)
join public.shuttle_locations origin on origin.name = seed.origin
join public.shuttle_locations destination on destination.name = seed.destination;

alter table public.shuttle_jobs
  add column route_id uuid references public.shuttle_routes(id),
  add column route_duration_minutes integer,
  add column route_buffer_minutes integer,
  add constraint shuttle_jobs_route_snapshot check (
    (route_id is null and route_duration_minutes is null and route_buffer_minutes is null)
    or (route_id is not null and route_duration_minutes is not null and route_buffer_minutes is not null
        and route_duration_minutes between 1 and 1440 and route_buffer_minutes between 0 and 1440)
  );
create index shuttle_jobs_route_idx on public.shuttle_jobs (route_id) where route_id is not null;

create function booking_private.guard_shuttle_route_snapshot()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.route_id is null then return new; end if;
  if (old.route_id, old.route_duration_minutes, old.route_buffer_minutes, old.pickup_location, old.destination)
    is distinct from (new.route_id, new.route_duration_minutes, new.route_buffer_minutes, new.pickup_location, new.destination) then
    raise exception 'Managed shuttle route cannot be changed on this job' using errcode = 'RT002';
  end if;
  if new.scheduled_pickup_at is not null and new.expected_end_at <
    new.scheduled_pickup_at + make_interval(mins => new.route_duration_minutes + new.route_buffer_minutes) then
    raise exception 'Scheduled interval is shorter than the route and buffer' using errcode = 'RT003';
  end if;
  return new;
end;
$$;

create trigger shuttle_jobs_guard_route_snapshot before update of route_id, route_duration_minutes,
  route_buffer_minutes, pickup_location, destination, scheduled_pickup_at, expected_end_at
  on public.shuttle_jobs for each row execute function booking_private.guard_shuttle_route_snapshot();


create or replace function public.submit_guest_booking(p_key uuid, p_data jsonb, p_rate_key text, p_phone_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_reference text;
  v_saved_digest bytea;
  v_digest bytea := sha256(convert_to(p_data::text, 'UTF8'));
  v_leg jsonb;
  v_route record;
  v_direction public.shuttle_job_type;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_key::text, 1));
  select b.reference, b.submission_digest into v_reference, v_saved_digest
  from public.bookings b where b.submission_key = p_key;
  if found then
    if v_saved_digest is distinct from v_digest then
      return jsonb_build_object('status', 'conflict');
    end if;
    return jsonb_build_object('status', 'ok', 'reference', v_reference);
  end if;

  if not booking_private.consume_limit('submit:' || p_rate_key, 10) then
    return jsonb_build_object('status', 'limited');
  end if;
  if not booking_private.consume_limit('phone:' || p_phone_key, 5) then
    return jsonb_build_object('status', 'limited');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(encode(v_digest, 'hex'), 2));
  if exists (select 1 from public.bookings b
    where b.submission_digest = v_digest and b.created_at >= now() - interval '15 minutes') then
    return jsonb_build_object('status', 'duplicate');
  end if;

  if jsonb_typeof(p_data->'vehicles') is distinct from 'array'
    or jsonb_array_length(p_data->'vehicles') not between 1 and 10 then
    raise exception 'Invalid vehicle count' using errcode = '22023';
  end if;

  insert into public.bookings (
    status, guest_name, guest_phone, guest_email, parking_type, parking_start_at, parking_end_at,
    passenger_count, large_suitcase_count, terms_accepted_at, terms_version, submission_key, submission_digest
  ) values (
    'pending_confirmation', p_data->>'name', p_data->>'phone', p_data->>'email',
    (p_data->>'type')::public.parking_type, (p_data->>'start')::timestamptz, (p_data->>'end')::timestamptz,
    greatest(1, (p_data->'departure'->>'passengers')::integer, (p_data->'return'->>'passengers')::integer),
    greatest(0, (p_data->'departure'->>'suitcases')::integer, (p_data->'return'->>'suitcases')::integer),
    now(), 'booking-v1', p_key, v_digest
  ) returning id, reference into v_id, v_reference;

  insert into public.booking_vehicles (booking_id, registration_number, model)
  select v_id, vehicle->>'plate', vehicle->>'model' from jsonb_array_elements(p_data->'vehicles') vehicle;

  foreach v_direction in array array['departure', 'return']::public.shuttle_job_type[] loop
    v_leg := p_data->v_direction::text;
    if jsonb_typeof(v_leg) = 'object' then
      select r.id, r.estimated_duration_minutes, r.buffer_minutes, o.name as origin,
        d.name as destination, o.is_airport into v_route
      from public.shuttle_routes r
      join public.shuttle_locations o on o.id = r.origin
      join public.shuttle_locations d on d.id = r.destination
      where r.id = (v_leg->>'routeId')::uuid and r.is_active
      for share of r;
      if not found or (nullif(v_leg->>'flight', '') is not null
        and (v_direction <> 'return' or not v_route.is_airport)) then
        raise exception 'Select a valid active shuttle route' using errcode = 'RT001';
      end if;
      insert into public.shuttle_jobs (
        booking_id, job_type, status, requested_pickup_at, pickup_location, destination,
        requested_passengers, requested_large_suitcases, flight_number, notes,
        route_id, route_duration_minutes, route_buffer_minutes
      ) values (
        v_id, v_direction, 'draft', (v_leg->>'pickup')::timestamptz,
        v_route.origin, v_route.destination,
        (v_leg->>'passengers')::smallint, (v_leg->>'suitcases')::smallint,
        v_leg->>'flight', v_leg->>'notes', v_route.id, v_route.estimated_duration_minutes, v_route.buffer_minutes
      );
    end if;
  end loop;

  return jsonb_build_object('status', 'ok', 'reference', v_reference);
end;
$$;

create or replace function public.admin_dispatch_job(p_job uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return booking_private.dispatch_entry(p_job) || jsonb_build_object(
    'route_minutes', (select route_duration_minutes + route_buffer_minutes from public.shuttle_jobs where id = p_job),
    'issues', coalesce((
    select jsonb_agg(to_jsonb(report) order by created_at desc, id)
    from (
      select i.id, i.kind, i.description, i.created_at, d.full_name as driver
      from public.shuttle_issues i join public.shuttle_assignments a on a.id = i.assignment_id
      left join public.drivers d on d.id = a.driver_id where a.job_id = p_job
      order by i.created_at desc, i.id limit 30
    ) report
  ), '[]'::jsonb));
end;
$$;
