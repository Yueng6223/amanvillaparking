alter table public.shuttle_routes add column airport_transfer_options boolean not null default false;
update public.shuttle_routes r set airport_transfer_options = true
from public.shuttle_locations o, public.shuttle_locations d
where r.origin = o.id and r.destination = d.id and o.is_airport <> d.is_airport;
grant update (airport_transfer_options) on public.shuttle_routes to authenticated;

create function booking_private.guard_airport_transfer_route()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.airport_transfer_options and not exists (select 1 from public.shuttle_locations o, public.shuttle_locations d
    where o.id = new.origin and d.id = new.destination and o.is_airport <> d.is_airport) then
    raise exception 'Airport transfer options require exactly one airport endpoint' using errcode = 'TR002';
  end if;
  return new;
end;
$$;
create trigger guard_airport_transfer_route before insert or update of airport_transfer_options,origin,destination on public.shuttle_routes
  for each row execute function booking_private.guard_airport_transfer_route();
revoke all on function booking_private.guard_airport_transfer_route() from public, anon, authenticated, service_role;

alter table public.shuttle_jobs add column transfer_preference text;
alter table public.shuttle_jobs add constraint shuttle_job_transfer_preference_check check (
  transfer_preference is null or transfer_preference = 'together'
  or (job_type = 'departure' and transfer_preference = 'airport_dropoff_first')
  or (job_type = 'return' and transfer_preference = 'car_collection_first')
);

create function booking_private.validate_shuttle_transfer(
  p_route uuid, p_direction public.shuttle_job_type, p_preference text
)
returns void language plpgsql stable set search_path = '' as $$
declare
  v_recommended text := case p_direction when 'departure' then 'airport_dropoff_first' else 'car_collection_first' end;
  v_applicable boolean;
begin
  select r.airport_transfer_options and case p_direction when 'departure' then d.is_airport and not o.is_airport
    else o.is_airport and not d.is_airport end into v_applicable
  from public.shuttle_routes r join public.shuttle_locations o on o.id = r.origin
  join public.shuttle_locations d on d.id = r.destination where r.id = p_route;
  if p_preference is null then
    if v_applicable then
      raise exception 'Choose a transfer arrangement for this airport shuttle' using errcode = 'TR001';
    end if;
  elsif p_preference <> 'together' and (p_preference <> v_recommended or not coalesce(v_applicable, false)) then
    raise exception 'Transfer arrangement does not apply to this shuttle route' using errcode = 'TR001';
  end if;
end;
$$;

-- Wrap the existing pricing and submission RPC. The original idempotency digest
-- includes the new transfer field when supplied, and remains unchanged on old replays.
alter function booking_private.submit_priced_guest_booking(uuid, jsonb, text, text) rename to submit_vehicle_priced_guest_booking;
create function booking_private.submit_priced_guest_booking(p_key uuid, p_data jsonb, p_rate_key text, p_phone_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_existing boolean;
  v_result jsonb;
  v_job record;
  v_preference text;
begin
  select exists(select 1 from public.bookings where submission_key = p_key) into v_existing;
  v_result := booking_private.submit_vehicle_priced_guest_booking(p_key, p_data, p_rate_key, p_phone_key);
  if not v_existing and v_result->>'status' = 'ok' then
    for v_job in select j.id, j.job_type, j.route_id from public.shuttle_jobs j
      join public.bookings b on b.id = j.booking_id where b.submission_key = p_key
    loop
      v_preference := p_data->v_job.job_type::text->>'transferPreference';
      perform booking_private.validate_shuttle_transfer(v_job.route_id, v_job.job_type, v_preference);
      if v_preference is not null then
        update public.shuttle_jobs set transfer_preference = v_preference where id = v_job.id;
      end if;
    end loop;
  end if;
  return v_result;
end;
$$;

alter function booking_private.save_booking_shuttle(uuid, public.shuttle_job_type, jsonb) rename to save_booking_shuttle_before_transfer;
create function booking_private.save_booking_shuttle(p_booking uuid, p_direction public.shuttle_job_type, p_leg jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  v_old public.shuttle_jobs;
  v_job public.shuttle_jobs;
  v_preference text;
begin
  select * into v_old from public.shuttle_jobs where booking_id = p_booking and job_type = p_direction for update;
  perform booking_private.save_booking_shuttle_before_transfer(p_booking, p_direction, p_leg);
  if v_old.status in ('in_transit','completed') or not coalesce((p_leg->>'enabled')::boolean, false) then return; end if;
  select * into v_job from public.shuttle_jobs where booking_id = p_booking and job_type = p_direction;
  v_preference := case when p_leg ? 'transferPreference' then p_leg->>'transferPreference' else v_old.transfer_preference end;
  -- Existing records (including inactive routes) retain their recorded arrangement.
  if v_old.id is not null and v_old.status <> 'cancelled'
    and v_old.route_id is not distinct from v_job.route_id
    and v_preference is not distinct from v_old.transfer_preference then return; end if;
  perform booking_private.validate_shuttle_transfer(v_job.route_id, p_direction, v_preference);
  update public.shuttle_jobs set transfer_preference = v_preference
    where id = v_job.id and transfer_preference is distinct from v_preference;
end;
$$;

alter function booking_private.dispatch_entry(uuid) rename to dispatch_entry_before_transfer;
create function booking_private.dispatch_entry(p_job uuid)
returns jsonb language sql stable set search_path = '' as $$
  select booking_private.dispatch_entry_before_transfer(p_job)
    || jsonb_build_object('transfer_preference', j.transfer_preference)
  from public.shuttle_jobs j where j.id = p_job;
$$;

revoke all on function booking_private.validate_shuttle_transfer(uuid, public.shuttle_job_type, text),
  booking_private.submit_priced_guest_booking(uuid, jsonb, text, text),
  booking_private.save_booking_shuttle(uuid, public.shuttle_job_type, jsonb),
  booking_private.save_booking_shuttle_before_transfer(uuid, public.shuttle_job_type, jsonb),
  booking_private.dispatch_entry(uuid), booking_private.dispatch_entry_before_transfer(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.driver_portal_schedule()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date;
  v_start timestamptz := v_today::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_end timestamptz := (v_today + 7)::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_driver uuid := booking_private.portal_driver();
begin
  if v_driver is null then raise exception 'Active driver access required' using errcode = '42501'; end if;
  return (
    with visible as (
      select distinct on (a.job_id) a.id as assignment_id, a.job_id as id, state.value as state,
        case when state.value = 'completed' then 'completed' else a.driver_progress end as progress,
        a.scheduled_pickup_at, a.expected_end_at,
        case when state.value in ('active','completed') then j.job_type end as direction,
        booking_private.portal_trip_overdue(a, j, v_start) as overdue,
        case when state.value in ('active','completed') then j.pickup_location end as pickup_location,
        case when state.value in ('active','completed') then j.destination end as destination,
        case when state.value in ('active','completed') then coalesce(b.guest_name, p.full_name) end as customer_name,
        case when state.value = 'active' then coalesce(b.guest_phone, p.phone) end as customer_phone,
        case when state.value = 'active' then b.secondary_phone end as customer_secondary_phone,
        case when state.value in ('active','completed') then coalesce(j.requested_passengers, b.passenger_count) end as passengers,
        case when state.value in ('active','completed') then coalesce(j.requested_large_suitcases, b.large_suitcase_count) end as suitcases,
        case when state.value in ('active','completed') then j.requested_small_suitcases end as small_suitcases,
        case when state.value in ('active','completed') then j.transfer_preference end as transfer_preference,
        case when state.value in ('active','completed') then (
          select (s.quote #>> array[case j.job_type when 'departure' then 'departureShuttle' else 'returnShuttle' end, 'requiredVehicles'])::integer
          from public.booking_price_snapshots s where s.booking_id = b.id order by s.revision desc limit 1
        ) end as quoted_vehicle_count,
        case when state.value in ('active','completed') then j.flight_number end as flight,
        case when state.value in ('active','completed') then v.name end as vehicle_name,
        case when state.value in ('active','completed') then v.registration_number end as vehicle_plate,
        case when state.value in ('active','completed') then coalesce((
          select jsonb_agg(d.full_name order by d.full_name, d.id)
          from public.shuttle_assignments other join public.drivers d on d.id = other.driver_id
          where other.job_id = a.job_id and other.released_at is null and other.driver_id <> v_driver
        ), '[]'::jsonb) else '[]'::jsonb end as other_drivers
      from public.shuttle_assignments a join public.shuttle_jobs j on j.id = a.job_id
      join public.bookings b on b.id = j.booking_id
      left join public.user_profiles p on p.id = b.customer_profile_id
      left join public.shuttle_vehicles v on v.id = a.vehicle_id
      cross join lateral (select booking_private.portal_assignment_state(a, j, b) as value) state
      where a.driver_id = v_driver and ((a.scheduled_pickup_at < v_end and a.expected_end_at > v_start)
        or (b.status not in ('cancelled', 'completed', 'no_show') and booking_private.portal_trip_overdue(a, j, v_start)))
        and (a.released_at is null or not exists (
          select 1 from public.shuttle_assignments current_assignment
          where current_assignment.job_id = a.job_id and current_assignment.driver_id = v_driver
            and current_assignment.released_at is null
            and current_assignment.scheduled_pickup_at < v_end and current_assignment.expected_end_at > v_start
        ))
      order by a.job_id, a.released_at desc nulls first, a.updated_at desc, a.id
    )
    select jsonb_build_object('today', v_today, 'jobs', coalesce((
      select jsonb_agg(to_jsonb(visible) order by scheduled_pickup_at, assignment_id) from visible
    ), '[]'::jsonb))
  );
end;
$$;
