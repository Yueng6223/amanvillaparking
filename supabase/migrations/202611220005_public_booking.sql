alter table public.bookings alter column customer_profile_id drop not null;
alter table public.bookings
  add column guest_name text,
  add column guest_phone text,
  add column guest_email text,
  add column terms_accepted_at timestamptz,
  add column terms_version text,
  add column submission_key uuid unique,
  add column submission_digest bytea,
  add constraint bookings_customer_contact check (
    customer_profile_id is not null or (
      guest_name is not null and guest_phone is not null
      and terms_accepted_at is not null and terms_version is not null
    )
  );

create index bookings_guest_submission_digest_idx on public.bookings (submission_digest, created_at)
  where submission_digest is not null;

create or replace function public.generate_booking_reference()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_sequence text;
begin
  if new.reference is null then
    v_sequence := nextval('public.booking_reference_seq')::text;
    new.reference := 'AV-' || to_char(timezone('Asia/Kuala_Lumpur', now()), 'YYMM') || '-'
      || lpad(v_sequence, greatest(6, length(v_sequence)), '0');
  end if;
  return new;
end;
$$;

alter table public.shuttle_jobs
  add column requested_pickup_at timestamptz,
  add column requested_passengers smallint check (requested_passengers between 1 and 100),
  add column requested_large_suitcases smallint check (requested_large_suitcases between 0 and 100),
  add column flight_number text;

create schema if not exists booking_private;
revoke all on schema booking_private from public, anon, authenticated;

create table booking_private.request_limits (
  bucket text not null,
  window_start timestamptz not null,
  attempts integer not null,
  primary key (bucket, window_start)
);
alter table booking_private.request_limits enable row level security;
create index on booking_private.request_limits (window_start);

create function booking_private.consume_limit(p_bucket text, p_max integer)
returns boolean language plpgsql set search_path = '' as $$
declare
  v_window timestamptz := date_trunc('hour', now());
begin
  delete from booking_private.request_limits where window_start < v_window - interval '1 day';
  insert into booking_private.request_limits as limits (bucket, window_start, attempts)
  values (p_bucket, v_window, 1)
  on conflict (bucket, window_start) do update set attempts = limits.attempts + 1
    where limits.attempts < p_max;
  return found;
end;
$$;

-- Counts vehicles in confirmed bookings and checks each point where capacity or usage can increase.
create function booking_private.parking_available(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz,
  p_spaces integer, p_exclude uuid default null
)
returns boolean language sql stable set search_path = '' as $$
  with confirmed as materialized (
    select b.parking_start_at, b.parking_end_at,
      greatest(1, (select count(*) from public.booking_vehicles v where v.booking_id = b.id)) as spaces
    from public.bookings b
    where b.status = 'confirmed' and b.parking_type = p_type
      and b.id is distinct from p_exclude
      and b.parking_start_at < p_end and b.parking_end_at > p_start
  ), boundaries as (
    select p_start as at
    union select r.effective_from from public.parking_capacity_rules r
      where r.parking_type = p_type and r.effective_from > p_start and r.effective_from < p_end
    union select r.effective_to from public.parking_capacity_rules r
      where r.parking_type = p_type and r.effective_to > p_start and r.effective_to < p_end
    union select c.parking_start_at from confirmed c where c.parking_start_at > p_start
  )
  select coalesce(bool_and(coalesce((
    select r.capacity from public.parking_capacity_rules r
    where r.parking_type = p_type and r.effective_period @> boundary.at
  ), 0) >= p_spaces + coalesce((
    select sum(c.spaces) from confirmed c
    where c.parking_start_at <= boundary.at and c.parking_end_at > boundary.at
  ), 0)), false)
  from boundaries boundary;
$$;

create function public.check_guest_parking(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer, p_rate_key text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not booking_private.consume_limit('check:' || p_rate_key, 60) then
    return jsonb_build_object('status', 'limited');
  end if;
  return jsonb_build_object('status', 'ok', 'available',
    booking_private.parking_available(p_type, p_start, p_end, p_spaces));
end;
$$;

create function public.submit_guest_booking(p_key uuid, p_data jsonb, p_rate_key text, p_phone_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_reference text;
  v_saved_digest bytea;
  v_digest bytea := sha256(convert_to(p_data::text, 'UTF8'));
  v_leg jsonb;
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
      insert into public.shuttle_jobs (
        booking_id, job_type, status, requested_pickup_at, pickup_location, destination,
        requested_passengers, requested_large_suitcases, flight_number, notes
      ) values (
        v_id, v_direction, 'draft', (v_leg->>'pickup')::timestamptz,
        case when v_direction = 'departure' then 'AmanVilla Parking' else v_leg->>'location' end,
        case when v_direction = 'return' then 'AmanVilla Parking' else v_leg->>'location' end,
        (v_leg->>'passengers')::smallint, (v_leg->>'suitcases')::smallint,
        v_leg->>'flight', v_leg->>'notes'
      );
    end if;
  end loop;

  return jsonb_build_object('status', 'ok', 'reference', v_reference);
end;
$$;

revoke all on function public.check_guest_parking(public.parking_type, timestamptz, timestamptz, integer, text),
  public.submit_guest_booking(uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.check_guest_parking(public.parking_type, timestamptz, timestamptz, integer, text),
  public.submit_guest_booking(uuid, jsonb, text, text) to service_role;

create or replace function public.confirm_booking(p_booking_id uuid)
returns public.bookings language plpgsql security definer set search_path = '' as $$
declare
  v_booking public.bookings;
  v_spaces integer;
begin
  if not public.is_admin() then raise exception 'Only admins may confirm bookings'; end if;
  select * into v_booking from public.bookings where id = p_booking_id for update;
  if not found then raise exception 'Booking not found'; end if;
  if v_booking.status = 'cancelled' then raise exception 'Cancelled bookings cannot be confirmed'; end if;
  if v_booking.parking_type is null or v_booking.parking_start_at is null or v_booking.parking_end_at is null then
    raise exception 'Booking parking interval is incomplete';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_booking.parking_type::text, 0));
  select greatest(1, count(*)) into v_spaces from public.booking_vehicles where booking_id = p_booking_id;
  if not booking_private.parking_available(v_booking.parking_type, v_booking.parking_start_at,
    v_booking.parking_end_at, v_spaces, p_booking_id) then
    raise exception 'Parking capacity unavailable for %', v_booking.parking_type;
  end if;
  update public.bookings set status = 'confirmed' where id = p_booking_id returning * into v_booking;
  return v_booking;
end;
$$;
create or replace function public.assigned_driver_jobs()
returns table (
  id uuid,
  status public.shuttle_job_status,
  scheduled_pickup_at timestamptz,
  pickup_location text,
  destination text,
  customer_name text,
  customer_phone text
)
language sql stable security definer set search_path = '' as $$
  select j.id, j.status, j.scheduled_pickup_at, j.pickup_location, j.destination,
    coalesce(p.full_name, b.guest_name), coalesce(p.phone, b.guest_phone)
  from public.shuttle_assignments a
  join public.drivers d on d.id = a.driver_id
  join public.shuttle_jobs j on j.id = a.job_id
  join public.bookings b on b.id = j.booking_id
  left join public.user_profiles p on p.id = b.customer_profile_id
  where d.profile_id = auth.uid()
    and d.is_active
    and public.current_profile_role() = 'driver'
    and j.status in ('scheduled', 'in_transit')
    and b.status <> 'cancelled'
  order by j.scheduled_pickup_at nulls last, j.id;
$$;



alter policy "customers insert own bookings" on public.bookings with check (
  public.current_profile_role() = 'customer' and customer_profile_id = auth.uid()
  and status = 'draft' and submission_key is null and guest_name is null
  and guest_phone is null and guest_email is null and terms_accepted_at is null and terms_version is null
);
alter policy "customers insert own booking vehicles" on public.booking_vehicles with check (
  public.current_profile_role() = 'customer' and parking_space_code is null and exists (
    select 1 from public.bookings b where b.id = booking_id and b.customer_profile_id = auth.uid() and b.status = 'draft'
  )
);
