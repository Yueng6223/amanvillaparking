-- A legacy vehicle slot counts for occupancy even when its plate is still unknown.
create table public.legacy_import_batches (
  id uuid primary key default gen_random_uuid(),
  source_file text not null,
  checksum text not null unique check (checksum ~ '^[0-9a-f]{64}$'),
  operator_id uuid not null references public.user_profiles(id),
  imported_at timestamptz not null default now(),
  booking_count integer not null check (booking_count > 0),
  version integer not null default 31,
  rolled_back_at timestamptz
);

alter table public.bookings
  add column legacy_booking_id text unique check (legacy_booking_id ~ '^AVP-[0-9]+$'),
  add column original_submission_at timestamptz,
  add column legacy_batch_id uuid references public.legacy_import_batches(id),
  add constraint legacy_booking_identity_pair check ((legacy_booking_id is null and legacy_batch_id is null and original_submission_at is null)
    or (legacy_booking_id is not null and legacy_batch_id is not null and original_submission_at is not null));
create index bookings_legacy_batch_idx on public.bookings (legacy_batch_id) where legacy_batch_id is not null;

create table public.legacy_booking_review (
  booking_id uuid primary key references public.bookings(id) on delete restrict,
  source jsonb not null,
  flags text[] not null,
  historical_price jsonb not null,
  price_verified_at timestamptz,
  price_verified_by uuid references public.user_profiles(id),
  payment_verified_at timestamptz,
  payment_verified_by uuid references public.user_profiles(id),
  imported_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.legacy_import_batches enable row level security;
alter table public.legacy_booking_review enable row level security;
revoke all on public.legacy_import_batches, public.legacy_booking_review from public, anon, authenticated, service_role;
grant select on public.legacy_import_batches, public.legacy_booking_review to authenticated;
create policy "admins read legacy batches" on public.legacy_import_batches for select to authenticated using (public.is_admin());
create policy "admins read legacy booking review" on public.legacy_booking_review for select to authenticated using (public.is_admin());
create trigger legacy_review_updated_at before update on public.legacy_booking_review for each row execute function public.set_updated_at();
create function booking_private.audit_legacy_review() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.audit_logs(actor_profile_id, booking_id, table_name, record_id, action, old_data, new_data)
  values (auth.uid(), new.booking_id, 'legacy_booking_review', new.booking_id::text, 'update',
    to_jsonb(old)-'source', to_jsonb(new)-'source');
  return null;
end;
$$;
revoke all on function booking_private.audit_legacy_review() from public, anon, authenticated, service_role;
create trigger legacy_review_audit after update on public.legacy_booking_review for each row execute function booking_private.audit_legacy_review();

alter table public.booking_vehicles alter column registration_number drop not null;
create function booking_private.guard_unidentified_vehicle() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.registration_number is null and not exists (
    select 1 from public.bookings where id = new.booking_id and legacy_booking_id is not null
  ) then raise exception 'Vehicle registration is required' using errcode = '23502'; end if;
  return new;
end;
$$;
create trigger booking_vehicle_registration_guard before insert or update of registration_number, booking_id on public.booking_vehicles
  for each row execute function booking_private.guard_unidentified_vehicle();

alter table public.shuttle_jobs add column legacy_review_state text check (legacy_review_state in ('unverified','historical','verified'));
alter table public.shuttle_jobs alter column requested_small_suitcases drop not null;
alter table public.shuttle_jobs add constraint shuttle_small_luggage_required
  check (requested_small_suitcases is not null or legacy_review_state in ('unverified','historical') and legacy_review_state is not null);

-- Keep the original timestamp accessible, but withheld trips have no dispatch interval.
create or replace function booking_private.dispatch_interval(p_job public.shuttle_jobs)
returns table (pickup_at timestamptz, end_at timestamptz)
language sql stable set search_path = '' as $$
  select case when p_job.legacy_review_state in ('unverified','historical') then null
      when p_job.route_id is not null then p_job.requested_pickup_at else p_job.scheduled_pickup_at end,
    case when p_job.legacy_review_state in ('unverified','historical') then null
      when p_job.route_id is not null then p_job.requested_pickup_at
        + make_interval(mins => p_job.route_duration_minutes + p_job.route_buffer_minutes)
      else p_job.expected_end_at end;
$$;

create function booking_private.guard_legacy_shuttle_assignment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.released_at is null and exists (
    select 1 from public.shuttle_jobs where id = new.job_id and legacy_review_state in ('unverified','historical')
  ) then raise exception 'Verify legacy shuttle requirements before assignment' using errcode = 'PR006'; end if;
  return new;
end;
$$;
create trigger legacy_shuttle_assignment_guard before insert or update of job_id, released_at on public.shuttle_assignments
  for each row execute function booking_private.guard_legacy_shuttle_assignment();

alter function booking_private.vehicle_reservation_plan(jsonb, uuid) rename to plan_known_vehicle_capacity;
create function booking_private.vehicle_reservation_plan(p_requested jsonb, p_exclude_booking uuid default null)
returns jsonb language plpgsql stable set search_path = '' as $$
begin
  if exists (
    select 1 from jsonb_array_elements(p_requested) t
    join public.bookings b on b.status = 'confirmed'
    join public.shuttle_jobs j on j.booking_id = b.id and j.legacy_review_state = 'unverified'
      and j.status in ('draft','scheduled','in_transit')
    cross join lateral (
      select coalesce(j.requested_pickup_at,
          date_trunc('day', b.parking_start_at, 'Asia/Kuala_Lumpur')) as starts,
        coalesce(j.requested_pickup_at + make_interval(mins => j.route_duration_minutes + j.route_buffer_minutes),
          date_trunc('day', b.parking_end_at, 'Asia/Kuala_Lumpur') + interval '24 hours') as ends
    ) h
    cross join lateral (
      select make_interval(mins => coalesce(max(estimated_duration_minutes + buffer_minutes),0)) as positioning
      from public.shuttle_routes where is_active
    ) r
    where h.ends > statement_timestamp()
      and h.starts < (t->>'end')::timestamptz + r.positioning
      and h.ends > (t->>'start')::timestamptz - r.positioning
  ) then raise exception 'Unresolved legacy shuttle capacity overlaps the requested interval' using errcode = 'PR006'; end if;
  return booking_private.plan_known_vehicle_capacity(p_requested, p_exclude_booking);
end;
$$;
revoke all on function booking_private.vehicle_reservation_plan(jsonb, uuid),
  booking_private.guard_unidentified_vehicle(), booking_private.guard_legacy_shuttle_assignment()
  from public, anon, authenticated, service_role;

-- Operational edits on legacy records keep the independently stored agreed price.
alter function booking_private.admin_vehicle_revision(uuid, jsonb, boolean) rename to regular_vehicle_revision;
create function booking_private.admin_vehicle_revision(p_id uuid, p_data jsonb, p_lock boolean)
returns jsonb language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.bookings where id = p_id and legacy_booking_id is not null) then return null; end if;
  return booking_private.regular_vehicle_revision(p_id, p_data, p_lock);
end;
$$;
revoke all on function booking_private.admin_vehicle_revision(uuid, jsonb, boolean) from public, anon, authenticated, service_role;

alter function booking_private.save_booking_shuttle(uuid, public.shuttle_job_type, jsonb) rename to save_reviewed_booking_shuttle;
create function booking_private.save_booking_shuttle(p_booking uuid, p_direction public.shuttle_job_type, p_leg jsonb)
returns void language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.shuttle_jobs where booking_id = p_booking and job_type = p_direction
    and legacy_review_state in ('unverified','historical')) then return; end if;
  perform booking_private.save_reviewed_booking_shuttle(p_booking,p_direction,p_leg);
end;
$$;
revoke all on function booking_private.save_booking_shuttle(uuid, public.shuttle_job_type, jsonb) from public, anon, authenticated, service_role;

create or replace function booking_private.booking_vehicle_trips(p_booking uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(booking_private.vehicle_commitment(j, b) || jsonb_build_object('key', j.job_type::text)
    order by j.job_type), '[]'::jsonb)
  from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
  where b.id = p_booking and j.status in ('draft','scheduled','in_transit')
    and (j.legacy_review_state is null or j.legacy_review_state='verified');
$$;

create function booking_private.legacy_route(p_code text, p_direction text)
returns table (id uuid, origin text, destination text, duration integer, buffer integer)
language sql stable set search_path = '' as $$
  select r.id, o.name, d.name, r.estimated_duration_minutes, r.buffer_minutes
  from public.shuttle_routes r
  join public.shuttle_locations o on o.id = r.origin
  join public.shuttle_locations d on d.id = r.destination
  cross join lateral (
    select case p_code when 'KLIA_T1' then array['KLIA T1','KLIA Terminal 1']
      when 'KLIA_T2' then array['KLIA T2','KLIA Terminal 2']
      when 'ERL' then array['ERL Salak Tinggi'] end as destinations
  ) aliases
  where r.is_active and case p_direction
    when 'departure' then o.name = 'AmanVilla Parking' and d.name = any(aliases.destinations)
    when 'return' then d.name = 'AmanVilla Parking' and o.name = any(aliases.destinations)
  end;
$$;

-- A provisional plan makes unanswered luggage explicit and is used only for reporting.
create function booking_private.legacy_passenger_plan(p_trip jsonb, p_booking uuid)
returns integer language plpgsql stable set search_path = '' as $$
declare
  plan jsonb;
begin
  plan := booking_private.plan_known_vehicle_capacity(jsonb_build_array(p_trip || jsonb_build_object('key','legacy-preview')),p_booking);
  return (select count(*) from jsonb_array_elements(plan) v where v->'trip'->>'key' = 'legacy-preview');
exception when sqlstate 'PR006' then return null;
end;
$$;
revoke all on function booking_private.legacy_passenger_plan(jsonb,uuid) from public, anon, authenticated, service_role;

create function public.inspect_legacy_booking_import(p_rows jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'Expected booking array'; end if;
  return (
    with input as materialized (
      select r, r->>'legacyId' as ref, (r->>'start')::timestamptz as starts,
        (r->>'end')::timestamptz as ends, (r->>'type')::public.parking_type as kind,
        (r->>'quantity')::integer as quantity from jsonb_array_elements(p_rows) r
    ), legs as materialized (
      select i.ref, i.starts, i.ends, l as leg, (l->>'pickup')::timestamptz as pickup,
        (l->>'passengers')::integer as passengers
      from input i cross join lateral jsonb_array_elements(i.r->'legs') l
    ), routes as (
      select distinct leg->>'direction' as direction, leg->>'route' as code from legs
    ), new_parking as materialized (
      select i.* from input i where not exists (select 1 from public.bookings b where b.legacy_booking_id = i.ref)
    ), periods as (
      select i.ref, t.capacity, t.occupied, t.starts_at, i.kind
      from new_parking i cross join lateral booking_private.parking_timeline(i.kind, i.starts, i.ends, null, false) t
    ), parking_points as (
      select * from periods
      union all
      select a.ref, t.capacity, t.occupied, b.starts, a.kind
      from new_parking a join new_parking b on b.kind = a.kind and b.starts > a.starts and b.starts < a.ends
      cross join lateral booking_private.parking_timeline(a.kind, b.starts, b.starts + interval '1 microsecond', null, false) t
    ), fleet as (
      select count(*) as vehicles, max(seats) as largest, coalesce(sum(seats), 0) as seats
      from (select v.id, max(p.passenger_capacity) as seats
        from public.shuttle_vehicles v join public.shuttle_vehicle_capacity_profiles p on p.vehicle_id = v.id
        where v.is_active and p.is_active group by v.id) v
    ), trip_windows as materialized (
      select l.*, r.origin, r.destination, b.id as existing_id,
        coalesce(l.pickup, date_trunc('day', l.starts, 'Asia/Kuala_Lumpur')) as hold_start,
        coalesce(l.pickup + make_interval(mins => r.duration + r.buffer),
          date_trunc('day', l.ends, 'Asia/Kuala_Lumpur') + interval '24 hours') as hold_end
      from legs l left join lateral booking_private.legacy_route(l.leg->>'route', l.leg->>'direction') r on true
      left join public.bookings b on b.legacy_booking_id=l.ref
    ), planned as materialized (
      select w.*, case when w.origin is not null and w.pickup is not null and w.passengers is not null and w.hold_end > now()
        then booking_private.legacy_passenger_plan(jsonb_build_object('start',w.hold_start,'end',w.hold_end,
          'origin',w.origin,'destination',w.destination,'passengers',w.passengers,
          'large',coalesce((w.leg->>'large')::integer,0),'small',coalesce((w.leg->>'small')::integer,0)),w.existing_id)
      end as minimum_vehicles from trip_windows w
    )
    select jsonb_build_object(
      'existing', coalesce((select jsonb_agg(i.ref order by i.ref) from input i
        join public.bookings b on b.legacy_booking_id = i.ref join public.legacy_booking_review m on m.booking_id = b.id
        where m.source = i.r), '[]'),
      'changed', coalesce((select jsonb_agg(i.ref order by i.ref) from input i
        join public.bookings b on b.legacy_booking_id = i.ref left join public.legacy_booking_review m on m.booking_id = b.id
        where m.source is distinct from i.r), '[]'),
      'duplicate', coalesce((select jsonb_agg(ref) from (select ref from input group by ref having count(*) > 1) d), '[]'),
      'routes', coalesce((select jsonb_agg(to_jsonb(m) order by code, direction) from (select code, direction,
          (select count(*) from booking_private.legacy_route(code, direction)) as matches,
          (select coalesce(jsonb_agg(to_jsonb(r)), '[]') from booking_private.legacy_route(code, direction) r) as configured
        from routes) m), '[]'),
      'missingParkingRules', coalesce((select jsonb_agg(distinct ref) from periods where capacity is null), '[]'),
      'parkingConflicts', coalesce((select jsonb_agg(distinct p.ref) from parking_points p
        where p.capacity is not null and p.occupied + coalesce((select sum(i.quantity) from new_parking i
          where i.kind = p.kind and i.starts <= p.starts_at and i.ends > p.starts_at), 0) > p.capacity), '[]'),
      'fleet', (select to_jsonb(fleet) from fleet),
      'shuttle', coalesce((select jsonb_agg(jsonb_build_object('ref', w.ref, 'direction', w.leg->>'direction',
        'passengerVehicleLowerBound', ceil(w.passengers::numeric / nullif(f.largest, 0)),
        'provisionalVehiclesAvailable', w.minimum_vehicles,
        'unresolved', w.pickup is null or w.passengers is null or w.leg->>'large' is null or w.leg->>'small' is null,
        'historical', w.hold_end <= statement_timestamp(),
        'potentialConflict', w.hold_end > statement_timestamp() and (f.vehicles = 0
          or w.passengers > f.seats or w.passengers is not null and w.pickup is not null and w.minimum_vehicles is null
          or exists (select 1 from trip_windows x where (x.ref, x.leg->>'direction') <> (w.ref, w.leg->>'direction')
            and x.hold_start < w.hold_end and x.hold_end > w.hold_start)
          or exists (select 1 from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
            cross join lateral booking_private.dispatch_interval(j) di
            where b.status = 'confirmed' and b.legacy_booking_id is distinct from w.ref
              and j.status in ('draft','scheduled','in_transit') and di.pickup_at < w.hold_end and di.end_at > w.hold_start)
        ))) from planned w cross join fleet f), '[]')
    )
  );
end;
$$;

create function public.apply_legacy_booking_import(p_rows jsonb, p_file text, p_checksum text, p_operator uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  report jsonb;
  batch uuid;
  booking uuid;
  item jsonb;
  leg jsonb;
  price jsonb;
  existing_count integer;
  route record;
begin
  if not exists (select 1 from public.user_profiles where id = p_operator and role = 'admin' and is_active) then
    raise exception 'An active administrator operator is required' using errcode = '42501';
  end if;
  perform booking_private.lock_vehicle_booking();
  perform pg_advisory_xact_lock(hashtextextended('covered', 0));
  perform pg_advisory_xact_lock(hashtextextended('uncovered', 0));
  report := public.inspect_legacy_booking_import(p_rows);
  if jsonb_array_length(report->'changed') > 0 or jsonb_array_length(report->'duplicate') > 0
    or jsonb_array_length(report->'missingParkingRules') > 0
    or exists(select 1 from jsonb_array_elements(report->'routes') r where (r->>'matches')::integer <> 1) then
    raise exception 'Legacy import has blocking validation conflicts';
  end if;
  existing_count := jsonb_array_length(report->'existing');
  if existing_count = jsonb_array_length(p_rows) and existing_count > 0 then
    return jsonb_build_object('inserted', 0, 'existing', existing_count);
  end if;
  if p_file is null or char_length(p_file) not between 1 and 200 then raise exception 'Invalid source filename'; end if;
  insert into public.legacy_import_batches (source_file, checksum, operator_id, booking_count)
  values (p_file, p_checksum, p_operator, jsonb_array_length(p_rows) - existing_count)
  returning id into batch;

  for item in select value from jsonb_array_elements(p_rows) loop
    if exists (select 1 from public.bookings where legacy_booking_id = item->>'legacyId') then continue; end if;
    if (item->>'end')::timestamptz <= (item->>'start')::timestamptz
      or ((item->>'end')::timestamptz at time zone 'Asia/Kuala_Lumpur')::date < date '2026-11-27'
      or coalesce((item->>'quantity')::integer, 0) not between 1 and 100
      or not coalesce(isfinite((item->>'submitted')::timestamptz), false)
      or not coalesce(isfinite((item->>'start')::timestamptz) and isfinite((item->>'end')::timestamptz), false)
      or nullif(btrim(item->>'name'), '') is null or coalesce(item->>'phone','') !~ '^\+[1-9][0-9]{6,14}$' then
      raise exception 'Invalid source booking %', item->>'legacyId';
    end if;
    price := item->'price';
    insert into public.bookings (guest_name, guest_phone, secondary_phone, status, parking_type, parking_start_at,
      parking_end_at, created_at, original_submission_at, created_by_staff, legacy_batch_id, legacy_booking_id, notes,
      total_amount_myr, payment_total_reason)
    values (item->>'name', item->>'phone', item->>'secondaryPhone', 'confirmed', (item->>'type')::public.parking_type,
      (item->>'start')::timestamptz, (item->>'end')::timestamptz, (item->>'submitted')::timestamptz,
      (item->>'submitted')::timestamptz, p_operator, batch, item->>'legacyId', item->>'notes',
      (price->>'agreed')::numeric, case when price->>'agreed' is not null then 'Legacy agreed price' end)
    returning id into booking;
    insert into public.legacy_booking_review (booking_id, source, flags, historical_price, price_verified_at, price_verified_by)
    values (booking, item, array(select jsonb_array_elements_text(item->'flags')), price,
      case when price->>'agreed' is not null then now() end,
      case when price->>'agreed' is not null then p_operator end);
    insert into public.booking_vehicles(booking_id, registration_number, model)
    select booking, item->'plates'->>(n - 1),
      case when (item->>'quantity')::integer = 1 then item->>'vehicleOriginal' end
    from generate_series(1, (item->>'quantity')::integer) n;

    for leg in select value from jsonb_array_elements(item->'legs') loop
      select * into strict route from booking_private.legacy_route(leg->>'route', leg->>'direction');
      insert into public.shuttle_jobs (booking_id, job_type, pickup_location, destination, requested_pickup_at,
        flight_number, requested_passengers, requested_large_suitcases, requested_small_suitcases,
        route_id, route_duration_minutes, route_buffer_minutes, legacy_review_state)
      values (booking, (leg->>'direction')::public.shuttle_job_type, route.origin, route.destination,
        (leg->>'pickup')::timestamptz, leg->>'flight',
        (leg->>'passengers')::integer, (leg->>'large')::integer, (leg->>'small')::integer,
        route.id, route.duration, route.buffer, 'unverified');
    end loop;
  end loop;
  return jsonb_build_object('batch', batch, 'inserted', jsonb_array_length(p_rows) - existing_count, 'existing', existing_count);
end;
$$;

-- Customer RLS uses insertion grants, so the privileged import identity must be protected separately.
create function booking_private.guard_legacy_booking_identity() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (old.legacy_booking_id, old.legacy_batch_id, old.original_submission_at)
    is distinct from (new.legacy_booking_id, new.legacy_batch_id, new.original_submission_at)
  then raise exception 'Legacy booking identity is immutable' using errcode = '42501'; end if;
  if tg_op = 'INSERT' and new.legacy_booking_id is not null and current_user in ('anon','authenticated','service_role')
  then raise exception 'Legacy booking identity is assigned through the import only' using errcode = '42501'; end if;
  return new;
end;
$$;
create trigger legacy_booking_identity_guard before insert or update on public.bookings
  for each row execute function booking_private.guard_legacy_booking_identity();

revoke all on function booking_private.legacy_route(text,text), booking_private.guard_legacy_booking_identity(),
  public.inspect_legacy_booking_import(jsonb), public.apply_legacy_booking_import(jsonb,text,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.inspect_legacy_booking_import(jsonb), public.apply_legacy_booking_import(jsonb,text,text,uuid)
  to service_role;

create function public.rollback_legacy_booking_import(p_batch uuid, p_operator uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  batch public.legacy_import_batches;
begin
  if not exists (select 1 from public.user_profiles where id = p_operator and role = 'admin' and is_active) then
    raise exception 'An active administrator operator is required' using errcode = '42501';
  end if;
  perform booking_private.lock_vehicle_booking();
  perform pg_advisory_xact_lock(hashtextextended('covered', 0));
  perform pg_advisory_xact_lock(hashtextextended('uncovered', 0));
  select * into batch from public.legacy_import_batches where id = p_batch for update;
  if not found or batch.rolled_back_at is not null then raise exception 'Batch is unavailable for rollback'; end if;
  perform 1 from public.bookings where legacy_batch_id = p_batch for update;
  if (select count(*) from public.bookings where legacy_batch_id = p_batch) <> batch.booking_count
    or exists (
      select 1 from public.bookings b left join public.legacy_booking_review m on m.booking_id = b.id
      where b.legacy_batch_id = p_batch and (b.updated_at <> batch.imported_at or b.status <> 'confirmed'
        or b.checked_in_at is not null or b.checked_out_at is not null or m.updated_at is distinct from batch.imported_at
        or exists(select 1 from public.payments p where p.booking_id = b.id)
        or exists(select 1 from public.booking_price_snapshots s where s.booking_id = b.id)
        or exists(select 1 from public.booking_vehicles v where v.booking_id = b.id and v.updated_at <> batch.imported_at)
        or (select count(*) from public.booking_vehicles v where v.booking_id = b.id) <> (m.source->>'quantity')::integer
        or (select count(*) from public.shuttle_jobs j where j.booking_id = b.id) <> jsonb_array_length(m.source->'legs')
        or exists(select 1 from public.shuttle_jobs j where j.booking_id = b.id and (j.updated_at <> batch.imported_at
          or exists(select 1 from public.shuttle_assignments a where a.job_id = j.id)))
      )
    ) then raise exception 'Batch contains operationally modified bookings. Review them before cleanup'; end if;

  delete from public.shuttle_jobs j using public.bookings b where b.legacy_batch_id = p_batch and j.booking_id = b.id;
  delete from public.booking_vehicles v using public.bookings b where b.legacy_batch_id = p_batch and v.booking_id = b.id;
  delete from public.legacy_booking_review r using public.bookings b where b.legacy_batch_id = p_batch and r.booking_id = b.id;
  delete from public.bookings where legacy_batch_id = p_batch;
  update public.legacy_import_batches set rolled_back_at = now() where id = p_batch;
  insert into public.audit_logs(actor_profile_id, table_name, record_id, action, new_data)
  values (p_operator, 'legacy_import_batches', p_batch::text, 'update', jsonb_build_object('rolledBack', batch.booking_count));
  return batch.booking_count;
end;
$$;
revoke all on function public.rollback_legacy_booking_import(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.rollback_legacy_booking_import(uuid,uuid) to service_role;

create function public.admin_review_legacy_booking(p_booking uuid, p_kind text, p_values jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_job public.shuttle_jobs;
  v_flag text;
  v_total numeric;
  v_price jsonb;
  v_vehicle uuid;
  v_plate text;
  v_pickup timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform booking_private.lock_vehicle_booking();
  perform 1 from public.bookings where id = p_booking and legacy_booking_id is not null for update;
  if not found then raise exception 'Legacy booking not found' using errcode = '22023'; end if;
  perform 1 from public.legacy_booking_review where booking_id = p_booking for update;

  case p_kind
    when 'payment' then
      update public.legacy_booking_review set flags = array_remove(flags,'payment_unknown'),
        payment_verified_at = now(), payment_verified_by = auth.uid() where booking_id = p_booking;
    when 'price' then
      v_total := booking_private.parse_myr(p_values->>'agreed', true);
      v_price := jsonb_build_object('agreed', v_total::text, 'parking', null, 'departure', null, 'returning', null,
        'shuttle', null, 'discount', null, 'sourceRow', null);
      foreach v_flag in array array['parking','departure','returning','discount'] loop
        if nullif(p_values->>v_flag,'') is not null then
          v_price := jsonb_set(v_price, array[v_flag], to_jsonb(booking_private.parse_myr(p_values->>v_flag, true)::text));
        end if;
      end loop;
      if v_price->>'parking' is not null and v_price->>'departure' is not null and v_price->>'returning' is not null
        and (v_price->>'parking')::numeric + (v_price->>'departure')::numeric + (v_price->>'returning')::numeric
          - coalesce((v_price->>'discount')::numeric, 0) <> v_total then
        raise exception 'The breakdown differs from the agreed total' using errcode = '22023';
      end if;
      if exists (select 1 from public.legacy_booking_review where booking_id = p_booking and price_verified_at is not null)
        and nullif(btrim(p_values->>'reason'),'') is null then
        raise exception 'Record the reason for changing the agreed price' using errcode = '22023';
      end if;
      update public.bookings set total_amount_myr=v_total, payment_total_reason='Verified legacy agreed price'
      where id = p_booking;
      update public.legacy_booking_review set historical_price = v_price || jsonb_build_object('reason', p_values->>'reason'),
        price_verified_by=auth.uid(), price_verified_at=now(),
        flags=array_remove(array_remove(flags,'legacy_price_unverified'),'price_breakdown_differs') where booking_id=p_booking;
    when 'vehicle' then
      v_vehicle := (p_values->>'vehicle')::uuid;
      v_plate := upper(btrim(p_values->>'plate'));
      if v_plate is null or v_plate !~ '^[A-Z0-9][A-Z0-9 -]{1,19}$' or length(p_values->>'model') > 80 then
        raise exception 'Enter valid vehicle details' using errcode='22023';
      end if;
      if exists(select 1 from public.booking_vehicles where booking_id=p_booking and registration_number=v_plate and id<>v_vehicle)
        then raise exception 'This plate is already on the booking' using errcode='22023'; end if;
      update public.booking_vehicles set registration_number=v_plate, model=nullif(btrim(p_values->>'model'),'')
        where id=v_vehicle and booking_id=p_booking;
      if not found then raise exception 'Vehicle slot not found' using errcode='22023'; end if;
      if not exists(select 1 from public.booking_vehicles where booking_id=p_booking and registration_number is null) then
        update public.legacy_booking_review set flags=array_remove(flags,'vehicle_registration_review') where booking_id=p_booking;
      end if;
    when 'shuttle', 'historical' then
      select * into v_job from public.shuttle_jobs where id=(p_values->>'job')::uuid and booking_id=p_booking
        and legacy_review_state='unverified' and status='draft' for update;
      if not found then raise exception 'This trip has already been reviewed' using errcode='22023'; end if;
      if p_kind = 'historical' then
        if v_job.requested_pickup_at is not null and v_job.requested_pickup_at > now() then
          raise exception 'Future pickups cannot be archived as historical' using errcode='22023';
        end if;
        update public.shuttle_jobs set legacy_review_state='historical' where id=v_job.id;
      else
        v_pickup := (p_values->>'pickup')::timestamptz;
        if v_pickup is null or not isfinite(v_pickup) or v_pickup <= now()
          or coalesce((p_values->>'passengers')::integer,0) not between 1 and 100
          or coalesce((p_values->>'large')::integer,-1) not between 0 and 100
          or coalesce((p_values->>'small')::integer,-1) not between 0 and 100 then
          raise exception 'Enter a future pickup and verified passenger and luggage counts' using errcode='22023';
        end if;
        update public.shuttle_jobs set legacy_review_state='verified', requested_pickup_at=v_pickup,
          requested_passengers=(p_values->>'passengers')::integer, requested_large_suitcases=(p_values->>'large')::integer,
          requested_small_suitcases=(p_values->>'small')::integer where id=v_job.id;
      end if;
      update public.legacy_booking_review set flags=array_remove(flags,v_job.job_type::text || '_pickup_review') where booking_id=p_booking;
      if not exists(select 1 from public.shuttle_jobs where booking_id=p_booking and legacy_review_state='unverified') then
        update public.legacy_booking_review set flags=array_remove(array_remove(flags,'passenger_review'),'luggage_unknown') where booking_id=p_booking;
      end if;
    when 'flag' then
      v_flag := p_values->>'flag';
      if v_flag is null or v_flag not in ('operational_status_unverified','phone_review','return_pickup_differs',
        'departure_pickup_differs','submission_after_scheduled_arrival','vehicle_registration_review','price_breakdown_differs') then
        raise exception 'Review the underlying record to resolve this flag' using errcode='22023';
      end if;
      if v_flag='vehicle_registration_review' and exists (
        select 1 from public.booking_vehicles where booking_id=p_booking and registration_number is null
      ) then raise exception 'Provide the missing vehicle registrations first' using errcode='22023'; end if;
      update public.legacy_booking_review set flags=array_remove(flags,v_flag) where booking_id=p_booking;
    else raise exception 'Invalid review action' using errcode='22023';
  end case;
  -- Bump the booking version for review operations that only touch related rows.
  update public.bookings set updated_at=now() where id=p_booking;
end;
$$;
revoke all on function public.admin_review_legacy_booking(uuid,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.admin_review_legacy_booking(uuid,text,jsonb) to authenticated;

create or replace function booking_private.payment_status(p_id uuid)
returns text language sql stable set search_path = '' as $$
  select case when m.booking_id is not null and m.payment_verified_at is null then 'unknown'
    else booking_private.financial_state(b.total_amount_myr, t.received, t.refunded) end
  from public.bookings b cross join lateral booking_private.payment_totals(b.id) t
  left join public.legacy_booking_review m on m.booking_id = b.id
  where b.id = p_id;
$$;

alter function public.admin_booking_payments(uuid) rename to regular_admin_booking_payments;
alter function public.regular_admin_booking_payments(uuid) set schema booking_private;
revoke all on function booking_private.regular_admin_booking_payments(uuid) from public, anon, authenticated, service_role;
create function public.admin_booking_payments(p_booking uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  summary jsonb := booking_private.regular_admin_booking_payments(p_booking);
begin
  if exists(select 1 from public.legacy_booking_review where booking_id=p_booking and payment_verified_at is null) then
    return summary || jsonb_build_object('state','unknown','balance',null,'credit',null);
  end if;
  return summary;
end;
$$;
revoke all on function public.admin_booking_payments(uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_booking_payments(uuid) to authenticated;

create function public.reconcile_legacy_booking_import(p_batch uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from public.legacy_import_batches where id=p_batch) then raise exception 'Batch not found'; end if;
  return (
    with actual as (
      select b.id, b.legacy_booking_id as ref, b.status, b.parking_type, b.total_amount_myr,
        b.parking_start_at, b.parking_end_at, b.original_submission_at, m.source, m.payment_verified_at, m.price_verified_at,
        (select count(*) from public.booking_vehicles where booking_id=b.id) as vehicles,
        (select count(*) from public.shuttle_jobs where booking_id=b.id and job_type='departure') as departure,
        (select count(*) from public.shuttle_jobs where booking_id=b.id and job_type='return') as return_jobs,
        (select count(*) from public.payments where booking_id=b.id) as payments,
        (select count(*) from public.shuttle_assignments a join public.shuttle_jobs j on a.job_id=j.id where j.booking_id=b.id) as assignments
      from public.bookings b left join public.legacy_booking_review m on b.id=m.booking_id where b.legacy_batch_id=p_batch
    )
    select jsonb_build_object('bookings',count(*),'confirmed',count(*) filter (where status='confirmed'),
      'vehicles',coalesce(sum(vehicles),0),'covered',count(*) filter (where parking_type='covered'),
      'uncovered',count(*) filter (where parking_type='uncovered'),'departure',coalesce(sum(departure),0),
      'return',coalesce(sum(return_jobs),0),'payments',coalesce(sum(payments),0),'assignments',coalesce(sum(assignments),0),
      'matchedPrices',count(*) filter (where source->'price'->>'agreed' is not null),
      'unverifiedPrices',count(*) filter (where price_verified_at is null),
      'unknownPayments',count(*) filter (where payment_verified_at is null),
      'mismatches',coalesce(jsonb_agg(ref order by ref) filter (where source is null or status <> 'confirmed'
        or vehicles <> (source->>'quantity')::integer or departure + return_jobs <> jsonb_array_length(source->'legs')
        or parking_start_at is distinct from (source->>'start')::timestamptz or parking_end_at is distinct from (source->>'end')::timestamptz
        or original_submission_at is distinct from (source->>'submitted')::timestamptz
        or total_amount_myr is distinct from (source->'price'->>'agreed')::numeric
        or payments <> 0 or assignments <> 0 or payment_verified_at is not null
        or exists(select 1 from public.shuttle_jobs j where j.booking_id=actual.id and not exists(
          select 1 from jsonb_array_elements(actual.source->'legs') l where l->>'direction'=j.job_type::text
            and (l->>'pickup')::timestamptz is not distinct from j.requested_pickup_at
        ))), '[]'))
    from actual
  );
end;
$$;
revoke all on function public.reconcile_legacy_booking_import(uuid) from public, anon, authenticated, service_role;
grant execute on function public.reconcile_legacy_booking_import(uuid) to service_role;
create or replace function public.admin_operations_dashboard(
  p_from date, p_to date, p_week date, p_day date, p_driver_start time, p_driver_end time
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_now timestamptz := statement_timestamp();
  v_today date := (v_now at time zone 'Asia/Kuala_Lumpur')::date;
  v_today_start timestamptz;
  v_tomorrow timestamptz;
  v_range_start timestamptz;
  v_range_end timestamptz;
  v_week_start timestamptz;
  v_week_end timestamptz;
  v_day_start timestamptz;
  v_day_end timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_week is null or p_day is null
    or not isfinite(p_from) or not isfinite(p_to) or not isfinite(p_week) or not isfinite(p_day)
    or p_to < p_from or extract(isodow from p_week) <> 1
    or (p_driver_start is null) <> (p_driver_end is null)
    or p_driver_start = p_driver_end or p_driver_start = time '24:00' then
    raise exception 'Invalid dashboard dates or interval' using errcode = 'OP001';
  end if;
  v_today_start := v_today::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_tomorrow := (v_today + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_range_start := p_from::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_range_end := (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_week_start := p_week::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_week_end := (p_week + 7)::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_day_start := p_day::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_day_end := (p_day + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';

  return (
    with windows as (
      select 'week' as kind, p_week as first_day, 7 as length
      union all select 'demand', v_today, 14
    ), days as (
      select w.kind, w.first_day + i.day_index as day,
        (w.first_day + i.day_index)::timestamp at time zone 'Asia/Kuala_Lumpur' as starts,
        (w.first_day + i.day_index + 1)::timestamp at time zone 'Asia/Kuala_Lumpur' as ends
      from windows w cross join lateral generate_series(0, w.length - 1) i(day_index)
    ), parking as materialized (
      select w.kind, k.parking_type, t.*
      from windows w cross join unnest(enum_range(null::public.parking_type)) k(parking_type)
      cross join lateral booking_private.parking_timeline(k.parking_type,
        w.first_day::timestamp at time zone 'Asia/Kuala_Lumpur',
        (w.first_day + w.length)::timestamp at time zone 'Asia/Kuala_Lumpur', null, true) t
    ), parking_days as (
      select d.kind, d.day, p.parking_type,
        max(p.occupied) as peak_occupied, max(p.pending) as peak_pending,
        bool_and(p.capacity is not null) as configured,
        min(p.capacity) as min_capacity, max(p.capacity) as max_capacity,
        round(max(case when p.capacity > 0 then 100 * p.occupied::numeric / p.capacity
          when p.occupied > 0 then 100 else 0 end), 1) as peak_percent,
        round(max(case when p.capacity > 0 then 100 * (p.occupied + p.pending)::numeric / p.capacity
          when p.occupied + p.pending > 0 then 100 else 0 end), 1) as demand_percent,
        bool_or(p.capacity is not null and p.occupied > p.capacity) as over_capacity
      from days d join parking p on p.kind = d.kind and p.starts_at < d.ends and p.ends_at > d.starts
      group by d.kind, d.day, p.parking_type
    ), parking_now as (
      select k.parking_type, t.occupied, t.capacity,
        case when t.capacity is not null then greatest(0, t.capacity - t.occupied) end as available
      from unnest(enum_range(null::public.parking_type)) k(parking_type)
      cross join lateral booking_private.parking_timeline(k.parking_type, v_now, v_now + interval '1 microsecond', null, false) t
    ), movements as materialized (
      select 'check_in' as kind, b.id, b.reference, b.parking_start_at as at, b.parking_type, b.customer_profile_id, b.guest_name
      from public.bookings b where b.status = 'confirmed' and (
        (b.parking_start_at >= v_today_start and b.parking_start_at < v_tomorrow)
        or (b.parking_start_at >= v_week_start and b.parking_start_at < v_week_end)
        or (b.parking_start_at >= v_day_start and b.parking_start_at < v_day_end))
      union all
      select 'check_out', b.id, b.reference, b.parking_end_at, b.parking_type, b.customer_profile_id, b.guest_name
      from public.bookings b where b.status = 'confirmed' and (
        (b.parking_end_at >= v_today_start and b.parking_end_at < v_tomorrow)
        or (b.parking_end_at >= v_week_start and b.parking_end_at < v_week_end)
        or (b.parking_end_at >= v_day_start and b.parking_end_at < v_day_end))
    ), dated_jobs as (
      select j.id, j.booking_id, j.job_type, j.status, j.pickup_location, j.destination, j.assignment_conflict,
        b.reference, b.status as booking_status, j.scheduled_pickup_at, j.expected_end_at, j.requested_pickup_at,
        coalesce(j.scheduled_pickup_at, j.requested_pickup_at,
          case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) as starts,
        coalesce(j.requested_passengers, b.passenger_count) as passengers,
        coalesce(j.requested_large_suitcases, b.large_suitcase_count) as suitcases
      from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
      where j.status <> 'cancelled' and b.status not in ('cancelled', 'no_show')
        and (j.legacy_review_state is null or j.legacy_review_state = 'verified')
    ), jobs as materialized (
      select j.*, coalesce(j.expected_end_at, j.starts + interval '1 microsecond') as ends,
        j.status in ('draft', 'scheduled', 'in_transit') and j.booking_status <> 'completed' as actionable,
        s.assignment_count, s.fully_staffed and j.assignment_conflict is null as fully_staffed,
        s.conflicts as resource_conflict,
        s.conflicts or j.assignment_conflict is not null as conflict
      from dated_jobs j
      cross join lateral booking_private.dispatch_staffing(j.id, j.passengers, j.suitcases) s
      where (j.starts < v_range_end and coalesce(j.expected_end_at, j.starts + interval '1 microsecond') > v_range_start)
        or (j.starts < v_week_end and coalesce(j.expected_end_at, j.starts + interval '1 microsecond') > v_week_start)
        or (j.starts < v_day_end and coalesce(j.expected_end_at, j.starts + interval '1 microsecond') > v_day_start)
    ), selected_jobs as materialized (
      select * from jobs j where j.starts < v_range_end and j.ends > v_range_start and j.actionable
    ), timeline as materialized (
      select a.id, a.job_id, a.driver_id, d.full_name as driver, b.reference,
        a.scheduled_pickup_at as starts, a.expected_end_at as ends,
        booking_private.resource_assignment_issue('driver', d.id, a) as driver_issue,
        booking_private.resource_assignment_issue('vehicle', a.vehicle_id, a) as vehicle_issue
      from public.shuttle_assignments a join public.drivers d on d.id = a.driver_id
      join public.shuttle_jobs j on j.id = a.job_id join public.bookings b on b.id = j.booking_id
      where a.released_at is null and a.driver_id is not null and a.scheduled_pickup_at < v_week_end and a.expected_end_at > v_week_start
        and j.status <> 'cancelled' and b.status not in ('cancelled', 'no_show')
    ), active_drivers as (
      select d.id from public.drivers d left join public.user_profiles p on p.id = d.profile_id
      where d.is_active and (d.profile_id is null or (p.is_active and p.role = 'driver'))
    ), availability_days as (
      select day from days where kind = 'week' union select p_day
    ), availability as materialized (
      select a.day, case when p_driver_start is not null then (
        select count(*) from active_drivers d
        where booking_private.resource_issue('driver', d.id,
          (a.day + p_driver_start) at time zone 'Asia/Kuala_Lumpur',
          (a.day + p_driver_end + case when p_driver_end < p_driver_start then interval '1 day' else interval '0' end)
            at time zone 'Asia/Kuala_Lumpur', null) is null
      ) end as available_drivers
      from availability_days a
    ), week as (
      select d.day, a.available_drivers,
        (select count(*) from movements m where m.kind = 'check_in' and m.at >= d.starts and m.at < d.ends) as check_ins,
        (select count(*) from movements m where m.kind = 'check_out' and m.at >= d.starts and m.at < d.ends) as check_outs,
        (select count(*) from jobs j where j.starts < d.ends and j.ends > d.starts) as jobs,
        (select count(*) from jobs j where j.starts < d.ends and j.ends > d.starts and j.actionable and not j.fully_staffed) as understaffed,
        (select count(distinct t.driver_id) from timeline t where t.starts < d.ends and t.ends > d.starts) as scheduled_drivers,
        (select count(*) from timeline t where t.starts < d.ends and t.ends > d.starts) as assignments,
        (select jsonb_agg(to_jsonb(p) - array['kind', 'day'] order by p.parking_type) from parking_days p where p.kind = 'week' and p.day = d.day) as parking
      from days d join availability a on a.day = d.day where d.kind = 'week'
    ), daily as (
      select m.kind, m.id, m.reference, m.at, null::timestamptz as ends,
        null::timestamptz as scheduled_at, null::timestamptz as requested_at,
        coalesce(m.guest_name, p.full_name) as detail, m.parking_type::text as extra,
        null::boolean as editable, null::boolean as fully_staffed, null::boolean as conflict
      from movements m left join public.user_profiles p on p.id = m.customer_profile_id
      where m.at >= v_day_start and m.at < v_day_end
      union all
      select 'shuttle', j.id, j.reference, j.starts, j.expected_end_at, j.scheduled_pickup_at, j.requested_pickup_at,
        j.pickup_location || ' to ' || j.destination, j.job_type::text,
        j.status in ('draft', 'scheduled') and j.booking_status <> 'completed', j.fully_staffed, j.conflict
      from jobs j where j.starts < v_day_end and j.ends > v_day_start
    )
    select jsonb_build_object(
      'today', v_today,
      'parking', (select jsonb_agg(to_jsonb(n) order by n.parking_type) from parking_now n),
      'kpis', jsonb_build_object(
        'occupied', (select coalesce(sum(occupied), 0) from parking_now),
        'check_ins', (select count(*) from movements m where m.kind = 'check_in' and m.at >= v_today_start and m.at < v_tomorrow),
        'check_outs', (select count(*) from movements m where m.kind = 'check_out' and m.at >= v_today_start and m.at < v_tomorrow),
        'pending_bookings', (select count(*) from public.bookings b where b.status = 'pending_confirmation'),
        'pending_payments', (select count(*) from public.payments p where p.verification_status = 'unverified'),
        'unassigned', (select count(*) from selected_jobs where assignment_count = 0),
        'partial', (select count(*) from selected_jobs where assignment_count > 0 and not fully_staffed),
        'conflicts', (select count(*) from selected_jobs where resource_conflict),
        'available_drivers', (select available_drivers from availability where day = p_day),
        'active_drivers', (select count(*) from active_drivers)
      ),
      'week', (select jsonb_agg(to_jsonb(w) order by w.day) from week w),
      'daily_count', (select count(*) from daily),
      'daily', coalesce((select jsonb_agg(to_jsonb(e) order by e.at, e.kind, e.id)
        from (select * from daily order by at, kind, id limit 60) e), '[]'::jsonb),
      'timeline', coalesce((select jsonb_agg(to_jsonb(t) order by t.driver, t.starts, t.id) from timeline t), '[]'::jsonb),
      'high_demand', coalesce((select jsonb_agg(to_jsonb(p) - 'kind' order by p.day, p.parking_type)
        from parking_days p where p.kind = 'demand' and p.configured and p.demand_percent >= 85), '[]'::jsonb)
    )
  );
end;
$$;

create or replace function public.admin_set_booking_total(p_booking uuid, p_amount text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_booking public.bookings; v_amount numeric;
begin
  v_booking := booking_private.lock_payment_booking(p_booking);
  if v_booking.legacy_booking_id is not null then
    raise exception 'Use legacy price review for this booking' using errcode = 'PM007';
  end if;
  v_amount := booking_private.parse_myr(p_amount, true);
  if v_booking.total_amount_myr is not distinct from v_amount then return; end if;
  if coalesce(length(btrim(p_reason)), 0) > 500
    or (v_booking.total_amount_myr is not null and coalesce(length(btrim(p_reason)), 0) = 0) then
    raise exception 'Provide a reason for changing the booking total' using errcode = 'PM003';
  end if;
  update public.bookings set total_amount_myr = v_amount, payment_total_reason = nullif(btrim(p_reason), '')
  where id = p_booking;
end;
$$;

create function booking_private.legacy_capacity_review(p_id uuid)
returns boolean language plpgsql stable set search_path = '' as $$
declare
  b public.bookings;
  trips jsonb;
begin
  select * into b from public.bookings where id=p_id and legacy_booking_id is not null and status='confirmed';
  if not found then return false; end if;
  if not booking_private.parking_available(b.parking_type, b.parking_start_at, b.parking_end_at, 0) then return true; end if;
  if exists (select 1 from public.shuttle_jobs j where j.booking_id=p_id and j.legacy_review_state='unverified'
      and coalesce(j.requested_pickup_at + make_interval(mins=>j.route_duration_minutes+j.route_buffer_minutes), b.parking_end_at) > now()) then
    return true;
  end if;
  select coalesce(jsonb_agg(booking_private.vehicle_commitment(j,b) || jsonb_build_object('key', j.job_type)), '[]')
  into trips from public.shuttle_jobs j where j.booking_id=p_id and j.legacy_review_state='verified'
    and j.status in ('draft','scheduled','in_transit') and coalesce(j.expected_end_at,
      j.requested_pickup_at+make_interval(mins=>j.route_duration_minutes+j.route_buffer_minutes)) > now();
  perform booking_private.vehicle_reservation_plan(trips, p_id);
  return false;
exception when sqlstate 'PR006' then return true;
end;
$$;
revoke all on function booking_private.legacy_capacity_review(uuid) from public, anon, authenticated, service_role;

create function public.admin_list_bookings_filtered(
  p_query text, p_from date, p_to date, p_status text, p_parking text, p_payment text,
  p_assignment text, p_sort text, p_page integer, p_legacy text
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (
    with candidates as (
      select b.id, b.reference, b.legacy_booking_id, b.created_at, b.parking_start_at, b.parking_end_at, b.parking_type,
        case when b.rejected_at is not null then 'rejected'
          when b.status = 'confirmed' and b.checked_in_at is not null then 'checked_in'
          else b.status::text end as status,
        coalesce(b.guest_name, p.full_name) as customer_name, coalesce(b.guest_phone, p.phone) as customer_phone
      from public.bookings b left join public.user_profiles p on p.id = b.customer_profile_id
      left join public.legacy_booking_review legacy on legacy.booking_id = b.id
      where (p_legacy is null or case p_legacy
          when 'imported' then legacy.booking_id is not null
          when 'review' then cardinality(legacy.flags) > 0 or booking_private.legacy_capacity_review(b.id)
          when 'payment' then legacy.booking_id is not null and legacy.payment_verified_at is null
          when 'price' then legacy.booking_id is not null and (legacy.price_verified_at is null or 'price_breakdown_differs' = any(legacy.flags))
          when 'shuttle' then exists (select 1 from public.shuttle_jobs j where j.booking_id=b.id and j.legacy_review_state='unverified')
          when 'capacity' then booking_private.legacy_capacity_review(b.id)
          else false end)
        and (p_from is null or b.parking_start_at >= p_from::timestamp at time zone 'Asia/Kuala_Lumpur')
        and (p_to is null or b.parking_start_at < (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur')
        and (p_parking is null or b.parking_type::text = p_parking)
        and (p_payment is null or booking_private.payment_status(b.id) = p_payment)
        and (p_assignment is null or booking_private.booking_staffing(b) = p_assignment)
        and (p_query is null or strpos(lower(coalesce(b.reference, '')), lower(p_query)) > 0
          or strpos(lower(coalesce(b.legacy_booking_id, '')), lower(p_query)) > 0
          or strpos(lower(coalesce(b.guest_name, p.full_name, '')), lower(p_query)) > 0
          or (booking_private.phone_search_value(p_query) <> '' and p_query ~ '^[+0-9() .-]+$'
            and strpos(booking_private.phone_search_value(coalesce(b.guest_phone, p.phone)),
              booking_private.phone_search_value(p_query)) > 0)
          or (regexp_replace(upper(p_query), '[^A-Z0-9]', '', 'g') <> '' and exists (
            select 1 from public.booking_vehicles v where v.booking_id = b.id
              and strpos(regexp_replace(upper(v.registration_number), '[^A-Z0-9]', '', 'g'),
                regexp_replace(upper(p_query), '[^A-Z0-9]', '', 'g')) > 0
          )))
    ), matching as (
      select * from candidates c
      where p_status is null or c.status = p_status
    ), page as (
      select matching.*, row_number() over (order by
        case when p_sort = 'reference_asc' then reference end asc nulls last,
        case when p_sort = 'reference_desc' then reference end desc nulls last,
        case when p_sort = 'customer_asc' then lower(customer_name) end asc nulls last,
        case when p_sort = 'customer_desc' then lower(customer_name) end desc nulls last,
        case when p_sort = 'checkin' then parking_start_at end asc nulls last,
        case when p_sort = 'checkin_desc' then parking_start_at end desc nulls last,
        case when p_sort = 'checkout_asc' then parking_end_at end asc nulls last,
        case when p_sort = 'checkout_desc' then parking_end_at end desc nulls last,
        case when p_sort = 'status' then status end asc nulls last,
        created_at desc, id) as sort_position
      from matching
      order by sort_position
      limit 25 offset ((greatest(1, least(1000000, coalesce(p_page, 1))) - 1) * 25)
    ), enriched as (
      select page.*,
        case when b.parking_type is not null then greatest(1, (select count(*) from public.booking_vehicles v where v.booking_id = b.id))
          else 0 end as spaces,
        booking_private.payment_status(b.id) as payment_status,
        booking_private.booking_staffing(b) as staffing
      from page join public.bookings b on b.id = page.id
    )
    select jsonb_build_object('total', (select count(*) from matching),
      'rows', coalesce((select jsonb_agg(to_jsonb(enriched) - 'sort_position' order by sort_position) from enriched), '[]'::jsonb))
  );
end;
$$;

revoke all on function public.admin_list_bookings_filtered(text,date,date,text,text,text,text,text,integer,text) from public, anon, authenticated, service_role;
grant execute on function public.admin_list_bookings_filtered(text,date,date,text,text,text,text,text,integer,text) to authenticated;

create function public.admin_legacy_booking_review(p_booking uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (select to_jsonb(m) || jsonb_build_object('capacity_review', booking_private.legacy_capacity_review(p_booking),
      'evaluated_at', statement_timestamp())
    from public.legacy_booking_review m where m.booking_id = p_booking);
end;
$$;
revoke all on function public.admin_legacy_booking_review(uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_legacy_booking_review(uuid) to authenticated;

create or replace function public.admin_list_bookings(
  p_query text, p_from date, p_to date, p_status text, p_parking text, p_payment text,
  p_assignment text, p_sort text, p_page integer
)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.admin_list_bookings_filtered(p_query,p_from,p_to,p_status,p_parking,p_payment,p_assignment,p_sort,p_page,null);
$$;

create or replace function public.admin_dispatch_board(p_from date, p_to date, p_filter text, p_page integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_start timestamptz; v_end timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_from > p_to
    or (p_filter is not null and p_filter not in ('assigned', 'unassigned', 'partial', 'full', 'conflicts')) then
    raise exception 'Invalid dispatch filters' using errcode = 'DS001';
  end if;
  v_start := p_from::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_end := (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';
  return (
    with candidates as (
      select j.id, j.assignment_conflict,
        coalesce(j.scheduled_pickup_at, j.requested_pickup_at,
          case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) as sort_at,
        coalesce(j.requested_passengers, b.passenger_count) as passengers,
        coalesce(j.requested_large_suitcases, b.large_suitcase_count) as suitcases
      from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
      where (j.legacy_review_state is null or j.legacy_review_state = 'verified')
        and ((j.scheduled_pickup_at < v_end and j.expected_end_at > v_start)
        or (j.scheduled_pickup_at is null and
          coalesce(j.requested_pickup_at, case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) >= v_start
          and coalesce(j.requested_pickup_at, case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) < v_end))
    ), matching as (
      select c.id, c.sort_at from candidates c
      where p_filter is null or exists (
        select 1 from booking_private.dispatch_staffing(c.id, c.passengers, c.suitcases) s
        where case p_filter
          when 'assigned' then s.assignment_count > 0
          when 'unassigned' then s.assignment_count = 0
          when 'partial' then s.assignment_count > 0 and (not s.fully_staffed or c.assignment_conflict is not null)
          when 'full' then s.fully_staffed and c.assignment_conflict is null
          when 'conflicts' then s.conflicts or c.assignment_conflict is not null
          else false end
      )
    ), page as (
      select * from matching order by sort_at, id limit 40
      offset ((greatest(1, least(1000000, coalesce(p_page, 1))) - 1) * 40)
    )
    select jsonb_build_object('total', (select count(*) from matching),
      'jobs', coalesce((select jsonb_agg(booking_private.dispatch_entry(page.id) order by sort_at, id) from page), '[]'::jsonb))
  );
end;
$$;

create or replace function public.admin_dispatch_staffing_queue(p_page integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;

  return (
    with matching as materialized (
      select j.id, coalesce(j.scheduled_pickup_at, j.requested_pickup_at,
        case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) as sort_at
      from public.shuttle_jobs j
      join public.bookings b on b.id = j.booking_id
      cross join lateral booking_private.dispatch_staffing(j.id,
        coalesce(j.requested_passengers, b.passenger_count), coalesce(j.requested_large_suitcases, b.large_suitcase_count)) s
      where (j.legacy_review_state is null or j.legacy_review_state = 'verified')
        and j.status in ('draft', 'scheduled', 'in_transit')
        and b.status not in ('cancelled', 'completed', 'no_show')
        and (s.fully_staffed is not true or j.assignment_conflict is not null)
    ), totals as (
      select count(*) as total from matching
    ), pagination as (
      select total, least(greatest(1, coalesce(p_page, 1)), greatest(1, (total + 39) / 40)) as page
      from totals
    ), result_page as (
      select id, sort_at from matching order by sort_at, id
      limit 40 offset (select (page - 1) * 40 from pagination)
    )
    select jsonb_build_object('total', total, 'page', page,
      'jobs', coalesce((select jsonb_agg(booking_private.dispatch_entry(id) order by sort_at, id) from result_page), '[]'::jsonb))
    from pagination
  );
end;
$$;

create or replace function public.admin_outstanding_balances()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (
    with outstanding as (
      select b.id, b.reference, b.created_at,
        coalesce(b.guest_name, p.full_name) as customer,
        (b.total_amount_myr - t.received + t.refunded)::numeric(30,2) as balance
      from public.bookings b
      left join public.user_profiles p on p.id = b.customer_profile_id
      cross join lateral booking_private.payment_totals(b.id) t
      where b.total_amount_myr > t.received - t.refunded
        and not exists (select 1 from public.legacy_booking_review m where m.booking_id=b.id and m.payment_verified_at is null)
    ), recent as (
      select * from outstanding order by created_at desc, id limit 8
    )
    select jsonb_build_object(
      'total', coalesce((select sum(balance) from outstanding), 0)::numeric(30,2)::text,
      'count', (select count(*) from outstanding),
      'records', coalesce((select jsonb_agg(jsonb_build_object(
        'id', id, 'reference', reference, 'customer', customer, 'balance', balance::text
      ) order by created_at desc, id) from recent), '[]'::jsonb)
    )
  );
end;
$$;
