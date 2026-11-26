create table public.shuttle_vehicle_capacity_profiles (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null references public.shuttle_vehicles(id) on delete restrict,
  name text not null check (length(btrim(name)) between 1 and 80),
  passenger_capacity smallint not null check (passenger_capacity > 0),
  large_suitcase_capacity smallint not null check (large_suitcase_capacity >= 0),
  small_suitcase_capacity smallint not null check (small_suitcase_capacity >= 0),
  is_active boolean not null default true,
  unique(vehicle_id, name),
  unique(vehicle_id, id)
);
insert into public.shuttle_vehicle_capacity_profiles (
  vehicle_id, name, passenger_capacity, large_suitcase_capacity, small_suitcase_capacity
)
select id, 'Standard', passenger_capacity, large_suitcase_capacity, small_suitcase_capacity
from public.shuttle_vehicles;

alter table public.shuttle_vehicle_capacity_profiles enable row level security;
revoke all on public.shuttle_vehicle_capacity_profiles from public, anon, authenticated;
grant select on public.shuttle_vehicle_capacity_profiles to authenticated;
create policy "admins read vehicle capacity profiles" on public.shuttle_vehicle_capacity_profiles
  for select to authenticated using (public.is_admin());

alter table public.shuttle_assignments add column capacity_profile_id uuid;
alter table public.shuttle_assignments add constraint shuttle_assignment_vehicle_profile
  foreign key (vehicle_id, capacity_profile_id) references public.shuttle_vehicle_capacity_profiles(vehicle_id, id);
alter table public.shuttle_assignments add constraint shuttle_assignment_profile_requires_vehicle
  check (capacity_profile_id is null or vehicle_id is not null);

create function booking_private.lock_vehicle_booking(p_shared boolean default false)
returns void language plpgsql set search_path = '' as $$
begin
  if p_shared then
    perform pg_advisory_xact_lock_shared(hashtextextended('shuttle-pricing-fleet', 0));
  else
    perform pg_advisory_xact_lock(hashtextextended('shuttle-pricing-fleet', 0));
  end if;
end;
$$;

-- Legacy capacity fields remain the editable Standard profile.
create function booking_private.sync_standard_vehicle_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.shuttle_vehicle_capacity_profiles (
    vehicle_id, name, passenger_capacity, large_suitcase_capacity, small_suitcase_capacity
  ) values (new.id, 'Standard', new.passenger_capacity, new.large_suitcase_capacity, new.small_suitcase_capacity)
  on conflict (vehicle_id, name) do update set passenger_capacity = excluded.passenger_capacity,
    large_suitcase_capacity = excluded.large_suitcase_capacity, small_suitcase_capacity = excluded.small_suitcase_capacity;
  return new;
end;
$$;
create trigger sync_standard_vehicle_profile
after insert or update of passenger_capacity, large_suitcase_capacity, small_suitcase_capacity on public.shuttle_vehicles
for each row execute function booking_private.sync_standard_vehicle_profile();

create function public.admin_save_vehicle_capacity_profile(
  p_vehicle uuid, p_profile uuid, p_name text, p_seats integer, p_large integer, p_small integer, p_active boolean
) returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if coalesce(length(btrim(p_name)), 0) not between 1 and 80 or lower(btrim(p_name)) = 'standard'
    or coalesce(p_seats, 0) not between 1 and 32767 or coalesce(p_large, -1) not between 0 and 32767
    or coalesce(p_small, -1) not between 0 and 32767 or p_active is null then
    raise exception 'Invalid capacity profile' using errcode = 'RS001';
  end if;
  perform booking_private.lock_vehicle_booking();
  if p_profile is null then
    insert into public.shuttle_vehicle_capacity_profiles(vehicle_id, name, passenger_capacity,
      large_suitcase_capacity, small_suitcase_capacity, is_active)
    values (p_vehicle, btrim(p_name), p_seats, p_large, p_small, p_active) returning id into p_profile;
  else
    update public.shuttle_vehicle_capacity_profiles set name = btrim(p_name), passenger_capacity = p_seats,
      large_suitcase_capacity = p_large, small_suitcase_capacity = p_small, is_active = p_active
    where id = p_profile and vehicle_id = p_vehicle and name <> 'Standard';
    if not found then raise exception 'Capacity profile not found' using errcode = 'RS002'; end if;
  end if;
  return p_profile;
end;
$$;

-- Apply configured repositioning times. Legacy free-text locations have no
-- configured transfer time, so they retain the existing interval-only rule.
create function booking_private.vehicle_trip_compatible(p_first jsonb, p_second jsonb)
returns boolean language plpgsql stable set search_path = '' as $$
declare
  v_before jsonb := p_first;
  v_after jsonb := p_second;
  v_minutes integer;
begin
  if (p_first->>'start')::timestamptz > (p_second->>'start')::timestamptz then
    v_before := p_second;
    v_after := p_first;
  end if;
  if (v_before->>'end')::timestamptz > (v_after->>'start')::timestamptz then return false; end if;
  if v_before->>'destination' = v_after->>'origin' then return true; end if;
  select min(r.estimated_duration_minutes + r.buffer_minutes) into v_minutes
  from public.shuttle_routes r join public.shuttle_locations o on o.id = r.origin
    join public.shuttle_locations d on d.id = r.destination
  where r.is_active and o.name = v_before->>'destination' and d.name = v_after->>'origin';
  return (v_before->>'end')::timestamptz + make_interval(mins => coalesce(v_minutes, 0))
    <= (v_after->>'start')::timestamptz;
end;
$$;

create function booking_private.vehicle_commitment(p_job public.shuttle_jobs, p_booking public.bookings)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', p_job.id, 'start', coalesce(p_job.scheduled_pickup_at, i.pickup_at),
    'end', coalesce(p_job.expected_end_at, i.end_at), 'origin', p_job.pickup_location, 'destination', p_job.destination,
    'passengers', coalesce(p_job.requested_passengers, p_booking.passenger_count),
    'large', coalesce(p_job.requested_large_suitcases, p_booking.large_suitcase_count),
    'small', p_job.requested_small_suitcases)
  from booking_private.dispatch_interval(p_job) i;
$$;

create function booking_private.requested_vehicle_trip(p_route uuid, p_demand jsonb, p_key text, p_allow_inactive boolean)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_start timestamptz := (p_demand->>'pickup')::timestamptz;
  v_route record;
begin
  select r.*, o.name as origin_name, d.name as destination_name into v_route
  from public.shuttle_routes r join public.shuttle_locations o on o.id = r.origin
    join public.shuttle_locations d on d.id = r.destination where r.id = p_route and (p_allow_inactive or r.is_active);
  if not found or v_route.fare_myr is null then
    raise exception 'The selected shuttle route has no available fare' using errcode = 'PR005';
  end if;
  if v_start is null or not isfinite(v_start) then
    raise exception 'Enter a requested pickup time' using errcode = 'RT004';
  end if;
  return jsonb_build_object('key', p_key, 'id', p_demand->>'jobId', 'bookingId', p_demand->>'bookingId',
    'ignoreFixed', true, 'fare', v_route.fare_myr::text,
    'start', v_start, 'end', v_start + make_interval(mins => v_route.estimated_duration_minutes + v_route.buffer_minutes),
    'origin', v_route.origin_name, 'destination', v_route.destination_name,
    'passengers', booking_private.shuttle_quantity(p_demand->'passengers', 1),
    'large', booking_private.shuttle_quantity(p_demand->'suitcases', 0),
    'small', booking_private.shuttle_quantity(p_demand->'smallSuitcases', 0, 0));
end;
$$;

-- Enumerate feasible profiles by physical vehicle. Each recursion step consumes
-- one vehicle, so extended seating and standard luggage never mix.
create function booking_private.vehicle_trip_options(p_trip jsonb, p_used jsonb)
returns setof jsonb language sql stable set search_path = '' as $$
  with recursive fixed as (
    select vehicle_id, capacity_profile_id from public.shuttle_assignments
    where job_id = (p_trip->>'id')::uuid and released_at is null and vehicle_id is not null
      and not coalesce((p_trip->>'ignoreFixed')::boolean, false)
  ), eligible as (
    select row_number() over (order by v.id)::integer as seq, v.id, f.vehicle_id is not null as fixed
    from public.shuttle_vehicles v left join fixed f on f.vehicle_id = v.id
    where v.is_active
      and not exists (select 1 from public.vehicle_unavailability u
        where u.vehicle_id = v.id and u.cancelled_at is null
          and u.unavailable_start_at < (p_trip->>'end')::timestamptz
          and u.unavailable_end_at > (p_trip->>'start')::timestamptz)
      and not exists (select 1 from jsonb_array_elements(p_used) u
        where (u->>'vehicle')::uuid = v.id
          and (u->'trip'->>'start')::timestamptz < (p_trip->>'end')::timestamptz
          and (u->'trip'->>'end')::timestamptz > (p_trip->>'start')::timestamptz)
      and not exists (
        select 1 from public.shuttle_assignments a join public.shuttle_jobs j on j.id = a.job_id
        join public.bookings b on b.id = j.booking_id
        where a.vehicle_id = v.id and a.released_at is null and a.job_id is distinct from (p_trip->>'id')::uuid
          and b.status = 'confirmed' and j.status in ('draft', 'scheduled', 'in_transit')
          and b.id is distinct from (p_trip->>'bookingId')::uuid
          and a.scheduled_pickup_at < (p_trip->>'end')::timestamptz
          and a.expected_end_at > (p_trip->>'start')::timestamptz
      )
  ), choices as (
    select e.seq, e.id, p.id as profile, p.name, p.passenger_capacity::integer as seats,
      p.large_suitcase_capacity::integer as large, p.small_suitcase_capacity::integer as small, e.fixed
    from eligible e join public.shuttle_vehicle_capacity_profiles p on p.vehicle_id = e.id and p.is_active
    left join fixed f on f.vehicle_id = e.id
    where coalesce(f.capacity_profile_id = p.id, not e.fixed or p.name = 'Standard')
    union all
    select seq, id, null, null, 0, 0, 0, false from eligible where not fixed
  ), limits as (
    select (p_trip->>'passengers')::integer as seats, (p_trip->>'large')::integer as large,
      (p_trip->>'small')::integer as small, (select count(*) from fixed)::integer as fixed
  ), remaining as (
    select seq, coalesce(sum(seats) over w, 0) as seats, coalesce(sum(large) over w, 0) as large,
      coalesce(sum(small) over w, 0) as small, coalesce(sum(fixed) over w, 0) as fixed
    from (select seq, max(seats) as seats, max(large) as large, max(small) as small, max(fixed::integer) as fixed
      from choices group by seq) capacities
    window w as (order by seq rows between 1 following and unbounded following)
  ), plans as (
    select 0 as seq, 0 as seats, 0 as large, 0 as small, 0 as fixed, '[]'::jsonb as picked
    union all
    select c.seq, a.seats + c.seats, a.large + c.large, a.small + c.small, a.fixed + c.fixed::integer,
      case when c.profile is null then a.picked else a.picked || jsonb_build_object(
        'vehicle', c.id, 'profile', c.profile, 'profileName', c.name, 'seats', c.seats,
        'large', c.large, 'small', c.small, 'trip', p_trip) end
    from plans a join choices c on c.seq = a.seq + 1 join remaining r on r.seq = c.seq cross join limits l
    where (a.seats < l.seats or a.large < l.large or a.small < l.small or a.fixed < l.fixed)
      and (c.profile is null or c.fixed or a.seats < l.seats or a.large < l.large or a.small < l.small)
      and a.seats + c.seats + r.seats >= l.seats and a.large + c.large + r.large >= l.large
      and a.small + c.small + r.small >= l.small and a.fixed + c.fixed::integer + r.fixed >= l.fixed
  )
  select a.picked from plans a cross join limits l
  where a.seats >= greatest(1, l.seats) and a.large >= l.large and a.small >= l.small and a.fixed = l.fixed;
$$;

-- Repositioning concerns adjacent trips on a vehicle's itinerary. A trip between
-- two other trips can change where the vehicle is, so only check it on a full plan.
create function booking_private.vehicle_plan_positions(p_plan jsonb)
returns boolean language sql stable set search_path = '' as $$
  with planned as materialized (
    select (u->>'vehicle')::uuid as vehicle, u->'trip' as trip
    from jsonb_array_elements(p_plan) u
  ), itinerary as (
    select vehicle, trip, true as planned_trip from planned
    union all
    select a.vehicle_id, jsonb_build_object('id', j.id, 'start', a.scheduled_pickup_at,
      'end', a.expected_end_at, 'origin', j.pickup_location, 'destination', j.destination), false
    from public.shuttle_assignments a join public.shuttle_jobs j on j.id = a.job_id
      join public.bookings b on b.id = j.booking_id
    where a.released_at is null and a.scheduled_pickup_at is not null and a.expected_end_at is not null
      and b.status = 'confirmed' and j.status in ('draft', 'scheduled', 'in_transit')
      and exists (select 1 from planned p where p.vehicle = a.vehicle_id)
      and not exists (select 1 from planned p where p.trip->>'id' = j.id::text)
  ), adjacent as (
    select trip, planned_trip, lag(trip) over w as previous, lag(planned_trip) over w as previous_planned
    from itinerary window w as (partition by vehicle order by (trip->>'start')::timestamptz, trip->>'id')
  )
  select not exists (select 1 from adjacent where previous is not null and (planned_trip or previous_planned)
    and not booking_private.vehicle_trip_compatible(previous, trip));
$$;

create function booking_private.allocate_vehicle_trips(p_trips jsonb, p_index integer, p_used jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_trip jsonb := p_trips->p_index;
  v_option jsonb;
  v_result jsonb;
  v_best jsonb;
  v_cost numeric;
  v_best_cost numeric;
  v_count integer;
  v_best_count integer;
begin
  if v_trip is null then
    if booking_private.vehicle_plan_positions(p_used) then return p_used; end if;
    return null;
  end if;
  for v_option in select plan from booking_private.vehicle_trip_options(v_trip, p_used) plan
    order by jsonb_array_length(plan), plan::text
  loop
    v_result := booking_private.allocate_vehicle_trips(p_trips, p_index + 1, p_used || v_option);
    if v_result is null then continue; end if;
    select count(*), coalesce(sum((u->'trip'->>'fare')::numeric), 0) into v_count, v_cost
    from jsonb_array_elements(v_result) u where u->'trip'->>'key' is not null;
    if v_best is null or (v_count, v_cost) < (v_best_count, v_best_cost) then
      v_best := v_result;
      v_best_count := v_count;
      v_best_cost := v_cost;
    end if;
    -- Once both proposed legs have options, later choices only need to find
    -- any feasible allocation of the remaining confirmed commitments.
    if v_trip->>'key' is null then return v_best; end if;
  end loop;
  return v_best;
end;
$$;

create function booking_private.vehicle_reservation_plan(p_requested jsonb, p_exclude_booking uuid default null)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_trips jsonb;
  v_plan jsonb;
  v_horizon interval;
begin
  if jsonb_array_length(p_requested) = 0 then return '[]'::jsonb; end if;
  select make_interval(mins => coalesce(max(estimated_duration_minutes + buffer_minutes), 0))
    into v_horizon from public.shuttle_routes where is_active;
  with recursive jobs as materialized (
    select booking_private.vehicle_commitment(j, b) as trip
    from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
    where b.status = 'confirmed' and b.id is distinct from p_exclude_booking
      and j.status in ('draft', 'scheduled', 'in_transit')
  ), connected(trip) as (
    select value from jsonb_array_elements(p_requested)
    union
    select j.trip from connected c join jobs j
      on (j.trip->>'start')::timestamptz < (c.trip->>'end')::timestamptz + v_horizon
      and (j.trip->>'end')::timestamptz > (c.trip->>'start')::timestamptz - v_horizon
  )
  select jsonb_agg(trip order by (trip->>'key' is null), (trip->>'start')::timestamptz, trip->>'id')
  into v_trips from connected;
  v_plan := booking_private.allocate_vehicle_trips(v_trips, 0, '[]');
  if v_plan is null then raise exception 'No feasible shuttle vehicle allocation' using errcode = 'PR006'; end if;
  return v_plan;
end;
$$;


create function booking_private.vehicle_trip_quote(p_trip jsonb, p_plan jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('pricingMethod', 'per_required_vehicle', 'passengers', (p_trip->>'passengers')::integer,
    'largeSuitcases', (p_trip->>'large')::integer, 'smallSuitcases', (p_trip->>'small')::integer,
    'requiredVehicles', n, 'quotedVehicles', n, 'farePerVehicle', p_trip->>'fare',
    'charge', (n * (p_trip->>'fare')::numeric)::text)
  from (select count(*) as n from jsonb_array_elements(p_plan) u where u->'trip'->>'key' = p_trip->>'key') s;
$$;

create or replace function booking_private.vehicle_booking_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure_route uuid, p_return_route uuid, p_departure jsonb, p_return jsonb,
  p_lock boolean, p_allow_inactive boolean
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  quote jsonb := booking_private.booking_quote(p_type, p_start, p_end, p_spaces, false, false, p_lock);
  departure jsonb;
  returning_leg jsonb;
  requested jsonb := '[]';
  plan jsonb;
  total numeric;
begin
  if p_lock then
    perform booking_private.lock_vehicle_booking(true);
    perform 1 from public.shuttle_routes where id in (p_departure_route, p_return_route) order by id for share;
  end if;
  if p_departure_route is not null then
    requested := requested || booking_private.requested_vehicle_trip(p_departure_route,
      jsonb_build_object('pickup', p_start) || p_departure, 'departure', p_allow_inactive);
  end if;
  if p_return_route is not null then
    requested := requested || booking_private.requested_vehicle_trip(p_return_route,
      jsonb_build_object('pickup', p_end) || p_return, 'return', p_allow_inactive);
  end if;
  plan := booking_private.vehicle_reservation_plan(requested,
    coalesce(p_departure->>'bookingId', p_return->>'bookingId')::uuid);
  select booking_private.vehicle_trip_quote(t, plan) into departure
  from jsonb_array_elements(requested) t where t->>'key' = 'departure';
  select booking_private.vehicle_trip_quote(t, plan) into returning_leg
  from jsonb_array_elements(requested) t where t->>'key' = 'return';
  total := (quote->>'total')::numeric + coalesce((departure->>'charge')::numeric, 0)
    + coalesce((returning_leg->>'charge')::numeric, 0);
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  return quote || jsonb_build_object('departure', departure->>'charge', 'returning', returning_leg->>'charge',
    'departureShuttle', departure, 'returnShuttle', returning_leg,
    'departureRouteId', p_departure_route, 'returnRouteId', p_return_route, 'total', total::text);
end;
$$;

create or replace function public.preview_booking_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure_route uuid, p_return_route uuid, p_customer boolean, p_check_availability boolean default true,
  p_departure_demand jsonb default null, p_return_demand jsonb default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare quote jsonb;
begin
  quote := booking_private.vehicle_booking_quote(p_type, p_start, p_end, p_spaces, p_departure_route, p_return_route,
    p_departure_demand - array['jobId','bookingId'], p_return_demand - array['jobId','bookingId'], false, false);
  return jsonb_build_object('quote', quote, 'available', case
    when not p_check_availability then null
    when p_customer then booking_private.customer_parking_available(p_type, p_start, p_end, p_spaces)
    else booking_private.parking_available(p_type, p_start, p_end, p_spaces) end);
end;
$$;

create or replace function public.preview_shuttle_vehicle_quote(p_route uuid, p_demand jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  trip jsonb := booking_private.requested_vehicle_trip(p_route, p_demand - array['jobId','bookingId'], 'preview', false);
begin
  return booking_private.vehicle_trip_quote(trip, booking_private.vehicle_reservation_plan(jsonb_build_array(trip)));
end;
$$;

create function public.preview_shuttle_pair_quote(p_departure_route uuid, p_return_route uuid, p_departure_demand jsonb, p_return_demand jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  departure jsonb := booking_private.requested_vehicle_trip(p_departure_route,
    p_departure_demand - array['jobId','bookingId'], 'departure', false);
  returning_leg jsonb := booking_private.requested_vehicle_trip(p_return_route,
    p_return_demand - array['jobId','bookingId'], 'return', false);
  plan jsonb;
begin
  plan := booking_private.vehicle_reservation_plan(jsonb_build_array(departure, returning_leg));
  return jsonb_build_object('departure', booking_private.vehicle_trip_quote(departure, plan),
    'returning', booking_private.vehicle_trip_quote(returning_leg, plan));
end;
$$;
revoke all on function public.preview_shuttle_pair_quote(uuid, uuid, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.preview_shuttle_pair_quote(uuid, uuid, jsonb, jsonb) to anon, authenticated, service_role;

create or replace function booking_private.submit_priced_guest_booking(p_key uuid, p_data jsonb, p_rate_key text, p_phone_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  n integer := jsonb_array_length(p_data->'vehicles');
  category public.parking_type := (p_data->>'type')::public.parking_type;
  starts timestamptz := (p_data->>'start')::timestamptz;
  ends timestamptz := (p_data->>'end')::timestamptz;
  quote jsonb;
  result jsonb;
  v_id uuid;
begin
  perform booking_private.lock_vehicle_booking(true);
  perform pg_advisory_xact_lock(hashtextextended(p_key::text, 1));
  if exists (select 1 from public.bookings b where b.submission_key = p_key) then
    return booking_private.submit_guest_booking(p_key, p_data - 'reviewedQuote', p_rate_key, p_phone_key);
  end if;
  result := booking_private.submit_guest_booking(p_key, p_data - 'reviewedQuote', p_rate_key, p_phone_key);
  if result->>'status' <> 'ok' then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended(category::text, 0));
  if not booking_private.customer_parking_available(category, starts, ends, n) then
    raise exception 'Parking is no longer available' using errcode = 'AV001';
  end if;
  quote := booking_private.vehicle_booking_quote(category, starts, ends, n,
    (p_data->'departure'->>'routeId')::uuid, (p_data->'return'->>'routeId')::uuid,
    nullif(p_data->'departure', 'null'::jsonb) - array['jobId','bookingId'],
    nullif(p_data->'return', 'null'::jsonb) - array['jobId','bookingId'], true, false);
  if p_data ? 'reviewedQuote' and p_data->'reviewedQuote' is distinct from quote then
    raise exception 'The booking quote changed' using errcode = 'PR002';
  end if;
  select id into v_id from public.bookings where submission_key = p_key;
  update public.shuttle_jobs
  set requested_small_suitcases = booking_private.shuttle_quantity(
    (case job_type when 'departure' then p_data->'departure' else p_data->'return' end)->'smallSuitcases', 0, 0)
  where booking_id = v_id;
  perform booking_private.record_booking_quote(v_id, quote, null);
  return result;
end;
$$;

create or replace function booking_private.admin_vehicle_revision(p_id uuid, p_data jsonb, p_lock boolean)
returns jsonb language plpgsql set search_path = '' as $$
declare
  category public.parking_type := (p_data->>'type')::public.parking_type;
  starts timestamptz := (p_data->>'start')::timestamptz;
  ends timestamptz := (p_data->>'end')::timestamptz;
  n integer := jsonb_array_length(p_data->'vehicles');
  booking public.bookings;
  prior public.booking_price_snapshots;
  job public.shuttle_jobs;
  direction public.shuttle_job_type;
  leg jsonb;
  demand jsonb;
  route uuid;
  departure_route uuid;
  return_route uuid;
  departure jsonb;
  returning_leg jsonb;
  was_enabled boolean;
  enabled boolean;
  reprice boolean := p_id is null;
begin
  if p_id is not null then
    select * into booking from public.bookings where id = p_id;
    if not found then raise exception 'Booking not found' using errcode = 'AV003'; end if;
    select * into prior from public.booking_price_snapshots where booking_id = p_id order by revision desc limit 1;
    reprice := prior.id is not null and (booking.parking_type is distinct from category
      or booking.parking_start_at is distinct from starts or booking.parking_end_at is distinct from ends
      or (prior.quote->>'spaces')::integer is distinct from n);
  end if;
  foreach direction in array array['departure'::public.shuttle_job_type, 'return'::public.shuttle_job_type] loop
    leg := p_data->direction::text;
    select * into job from public.shuttle_jobs where booking_id = p_id and job_type = direction;
    was_enabled := job.id is not null and job.status <> 'cancelled';
    enabled := coalesce(job.status in ('in_transit','completed'), false) or coalesce((leg->>'enabled')::boolean, false);
    route := job.route_id;
    demand := null;
    if enabled then
      if job.status in ('in_transit','completed') then
        demand := jsonb_build_object('passengers', coalesce(job.requested_passengers, booking.passenger_count),
          'suitcases', coalesce(job.requested_large_suitcases, booking.large_suitcase_count), 'smallSuitcases', job.requested_small_suitcases, 'pickup', coalesce(job.scheduled_pickup_at, job.requested_pickup_at), 'jobId', job.id, 'bookingId', p_id);
      else
        demand := jsonb_build_object('passengers', booking_private.shuttle_quantity(leg->'passengers', 1),
          'suitcases', booking_private.shuttle_quantity(leg->'suitcases', 0),
          'smallSuitcases', booking_private.shuttle_quantity(leg->'smallSuitcases', 0, coalesce(job.requested_small_suitcases, 0)),
          'pickup', coalesce((leg->>'requested')::timestamptz, job.scheduled_pickup_at), 'jobId', job.id, 'bookingId', p_id);
        if route is null then
          select r.id into route from public.shuttle_routes r
            join public.shuttle_locations o on o.id = r.origin
            join public.shuttle_locations d on d.id = r.destination
            where r.is_active and o.name = leg->>'origin' and d.name = leg->>'destination';
          if route is null and (job.id is null or (leg->>'origin', leg->>'destination', (leg->>'requested')::timestamptz)
            is distinct from (job.pickup_location, job.destination, job.requested_pickup_at)) then
            raise exception 'Choose an active shuttle route' using errcode = 'RT001';
          end if;
        end if;
        if route is not null and leg->>'requested' is null then
          raise exception 'Enter a requested pickup time' using errcode = 'RT004';
        end if;
      end if;
    end if;
    reprice := reprice or enabled is distinct from was_enabled or (enabled and was_enabled and (
      (demand->>'passengers')::integer is distinct from coalesce(job.requested_passengers, booking.passenger_count)
      or (demand->>'suitcases')::integer is distinct from coalesce(job.requested_large_suitcases, booking.large_suitcase_count)
      or (demand->>'smallSuitcases')::integer is distinct from job.requested_small_suitcases
      or (job.status not in ('in_transit','completed') and job.route_id is null and ((leg->>'origin') is distinct from job.pickup_location
        or (leg->>'destination') is distinct from job.destination))));
    if direction = 'departure' then
      departure_route := case when enabled then route end;
      departure := demand;
    else
      return_route := case when enabled then route end;
      returning_leg := demand;
    end if;
  end loop;
  if not reprice then return null; end if;
  if (departure is not null and departure_route is null) or (returning_leg is not null and return_route is null) then
    raise exception 'A booked shuttle leg has no managed route' using errcode = 'PR005';
  end if;
  return booking_private.vehicle_booking_quote(category, starts, ends, n, departure_route, return_route,
    departure, returning_leg, p_lock, true);
end;
$$;

create function booking_private.booking_vehicle_trips(p_booking uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(booking_private.vehicle_commitment(j, b) || jsonb_build_object('key', j.job_type::text)
    order by j.job_type), '[]'::jsonb)
  from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
  where b.id = p_booking and j.status in ('draft','scheduled','in_transit');
$$;

create function booking_private.vehicle_confirmation_quote(p_booking uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  trips jsonb := booking_private.booking_vehicle_trips(p_booking);
  plan jsonb;
  saved jsonb;
  revised jsonb;
  trip jsonb;
  leg jsonb;
  leg_key text;
  charge_key text;
  count_required integer;
  charge numeric;
  total numeric;
begin
  if exists (select 1 from jsonb_array_elements(trips) t where t->>'start' is null or t->>'end' is null) then
    raise exception 'A shuttle trip has no operational interval' using errcode = 'RT004';
  end if;
  select s.quote into saved from public.booking_price_snapshots s
    where s.booking_id = p_booking order by s.revision desc limit 1;
  select coalesce(jsonb_agg(t || jsonb_build_object('fare', (case t->>'key' when 'departure' then saved->'departureShuttle'
    else saved->'returnShuttle' end)->>'farePerVehicle')), '[]') into trips
  from jsonb_array_elements(trips) t;
  plan := booking_private.vehicle_reservation_plan(trips, p_booking);
  if saved is null then return null; end if;
  -- Assigning extra vehicles is an operational choice. Validate the pinned
  -- allocation above, then price the minimum vehicle requirement.
  if exists (select 1 from public.shuttle_assignments a join public.shuttle_jobs j on j.id = a.job_id
    where j.booking_id = p_booking and a.released_at is null and a.vehicle_id is not null) then
    select coalesce(jsonb_agg(t || jsonb_build_object('ignoreFixed', true)), '[]') into trips from jsonb_array_elements(trips) t;
    plan := booking_private.vehicle_reservation_plan(trips, p_booking);
  end if;
  revised := saved;
  total := (saved->>'total')::numeric;
  for trip in select value from jsonb_array_elements(trips) loop
    leg_key := case trip->>'key' when 'departure' then 'departureShuttle' else 'returnShuttle' end;
    charge_key := case trip->>'key' when 'departure' then 'departure' else 'returning' end;
    leg := revised->leg_key;
    -- Legacy fixed-fare agreements retain their historical pricing method.
    if leg->>'pricingMethod' is distinct from 'per_required_vehicle' then continue; end if;
    select count(*) into count_required from jsonb_array_elements(plan) v where v->'trip'->>'key' = trip->>'key';
    if (leg->>'quotedVehicles')::integer = count_required then continue; end if;
    charge := count_required * (leg->>'farePerVehicle')::numeric;
    total := total - (leg->>'charge')::numeric + charge;
    revised := revised || jsonb_build_object(charge_key, charge::text, leg_key,
      leg || jsonb_build_object('requiredVehicles', count_required, 'quotedVehicles', count_required, 'charge', charge::text));
  end loop;
  if revised is not distinct from saved then return null; end if;
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  return revised || jsonb_build_object('total', total::text);
end;
$$;

create function booking_private.confirm_vehicle_booking(p_id uuid, p_version timestamptz, p_approved jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  booking public.bookings;
  prior public.booking_price_snapshots;
  revised jsonb;
begin
  perform booking_private.lock_vehicle_booking();
  select * into booking from public.bookings where id = p_id for update;
  if not found then raise exception 'Booking not found' using errcode = 'AV003'; end if;
  if booking.updated_at is distinct from p_version then raise exception 'Booking changed' using errcode = 'AV005'; end if;
  if booking.status not in ('draft','pending_confirmation') then raise exception 'Booking cannot be confirmed' using errcode = 'AV004'; end if;
  perform 1 from public.shuttle_jobs where booking_id = p_id order by id for update;
  revised := booking_private.vehicle_confirmation_quote(p_id);
  if revised is distinct from p_approved then
    raise exception 'Review the revised shuttle quote with the customer before confirming' using errcode = 'PR002';
  end if;
  perform public.confirm_booking(p_id);
  if revised is not null then
    select * into prior from public.booking_price_snapshots where booking_id = p_id order by revision desc limit 1;
    perform booking_private.record_booking_quote(p_id, revised, prior);
  end if;
end;
$$;

create function public.admin_preview_vehicle_confirmation(p_id uuid, p_version timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if not exists (select 1 from public.bookings where id = p_id and updated_at = p_version and status in ('draft','pending_confirmation')) then
    raise exception 'Booking changed or cannot be confirmed' using errcode = 'AV005';
  end if;
  return booking_private.vehicle_confirmation_quote(p_id);
end;
$$;

create function public.admin_confirm_with_vehicle_quote(p_id uuid, p_version timestamptz, p_approved jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform booking_private.confirm_vehicle_booking(p_id, p_version, p_approved);
end;
$$;

revoke all on function public.admin_save_vehicle_capacity_profile(uuid, uuid, text, integer, integer, integer, boolean),
  public.admin_preview_vehicle_confirmation(uuid, timestamptz),
  public.admin_confirm_with_vehicle_quote(uuid, timestamptz, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_save_vehicle_capacity_profile(uuid, uuid, text, integer, integer, integer, boolean),
  public.admin_preview_vehicle_confirmation(uuid, timestamptz),
  public.admin_confirm_with_vehicle_quote(uuid, timestamptz, jsonb) to authenticated;


create or replace function public.admin_booking_transition(
  p_id uuid, p_version timestamptz, p_operation text, p_reason text, p_reviewed_staffing boolean
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_booking public.bookings;
  v_job uuid;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform booking_private.lock_vehicle_booking();
  select * into v_booking from public.bookings where id = p_id for update;
  if not found then raise exception 'Booking not found' using errcode = 'AV003'; end if;
  if v_booking.updated_at is distinct from p_version then
    raise exception 'Booking changed. Reload before continuing.' using errcode = 'AV005';
  end if;

  if p_operation = 'confirm' and v_booking.status in ('draft', 'pending_confirmation') then
    perform booking_private.confirm_vehicle_booking(p_id, p_version, null);
  elsif (p_operation = 'cancel' and v_booking.status in ('draft', 'pending_confirmation', 'confirmed'))
    or (p_operation = 'reject' and v_booking.status in ('draft', 'pending_confirmation')) then
    if coalesce(length(btrim(p_reason)), 0) not between 1 and 500 then
      raise exception 'Provide a cancellation or rejection reason' using errcode = 'AV004';
    end if;
    if v_booking.status = 'confirmed' and v_booking.parking_type is not null then
      perform pg_advisory_xact_lock(hashtextextended(v_booking.parking_type::text, 0));
    end if;
    update public.bookings set status = 'cancelled', cancelled_at = now(), cancellation_reason = btrim(p_reason),
      rejected_at = case when p_operation = 'reject' then now() else null end where id = p_id;
    for v_job in select id from public.shuttle_jobs where booking_id = p_id order by id for update loop
      perform booking_private.close_shuttle(v_job);
    end loop;
  elsif p_operation = 'check_in' and v_booking.status = 'confirmed' and v_booking.checked_in_at is null then
    update public.bookings set checked_in_at = now() where id = p_id;
  elsif p_operation = 'check_out' and v_booking.status = 'confirmed' and v_booking.checked_in_at is not null then
    if v_booking.parking_type is not null then
      perform pg_advisory_xact_lock(hashtextextended(v_booking.parking_type::text, 0));
    end if;
    update public.bookings set status = 'completed', checked_out_at = now() where id = p_id;
  else
    raise exception 'This transition is not available for the current status' using errcode = 'AV004';
  end if;
end;
$$;

create or replace function public.admin_save_booking(p_id uuid, p_version timestamptz, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_previous_phone text;
  v_phone text := p_data->>'phone';
  v_secondary text := p_data->>'secondaryPhone';
  v_id uuid;
  v_before jsonb;
  v_after jsonb;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform booking_private.lock_vehicle_booking();
  if p_id is not null then
    select btrim(coalesce(b.guest_phone, p.phone)),
      case when p_data ? 'secondaryPhone' then v_secondary else b.secondary_phone end
      into v_previous_phone, v_secondary
    from public.bookings b left join public.user_profiles p on p.id = b.customer_profile_id
    where b.id = p_id for update of b;
    if exists (select 1 from public.bookings where id = p_id and status = 'confirmed') then
      v_before := booking_private.booking_vehicle_trips(p_id);
    end if;
  end if;

  if v_phone is null or (v_phone !~ '^\+[1-9][0-9]{1,14}$' and v_phone is distinct from v_previous_phone) or
    (v_secondary is not null and (v_secondary !~ '^\+[1-9][0-9]{1,14}$' or v_secondary = v_phone)) then
    raise exception 'Invalid booking contact numbers' using errcode = 'PH001';
  end if;

  -- Avoid a transient duplicate when the admin swaps or removes the contact numbers.
  if p_id is not null and p_data ? 'secondaryPhone' then
    update public.bookings set secondary_phone = null where id = p_id
      and updated_at = p_version and secondary_phone = v_phone
      and secondary_phone is distinct from v_secondary;
    if found then select updated_at into p_version from public.bookings where id = p_id; end if;
  end if;
  v_id := booking_private.save_priced_admin_booking(p_id, p_version, p_data);
  update public.bookings set secondary_phone = v_secondary
    where id = v_id and secondary_phone is distinct from v_secondary;
  if v_before is not null then
    v_after := booking_private.booking_vehicle_trips(v_id);
    if v_after is distinct from v_before then perform booking_private.vehicle_reservation_plan(v_after, v_id); end if;
  end if;
  return v_id;
end;
$$;

create or replace function public.admin_save_resource_block(
  p_kind text, p_resource uuid, p_id uuid, p_start timestamptz, p_end timestamptz, p_reason text, p_cancel boolean
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_cancel is null or p_kind is null or p_kind not in ('driver', 'vehicle')
    or (p_cancel and p_id is null)
    or (not p_cancel and (p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
      or p_start >= p_end or coalesce(length(btrim(p_reason)), 0) not between 1 and 500)) then
    raise exception 'Invalid unavailable period' using errcode = 'RS001';
  end if;
  if p_kind = 'vehicle' then perform booking_private.lock_vehicle_booking(); end if;
  perform booking_private.resource_lock(p_kind, p_resource);
  if p_kind = 'driver' then
    if p_id is null then
      insert into public.driver_unavailability(driver_id, unavailable_start_at, unavailable_end_at, reason)
      values (p_resource, p_start, p_end, btrim(p_reason));
    elsif p_cancel then
      update public.driver_unavailability set cancelled_at = now() where id = p_id and driver_id = p_resource and cancelled_at is null;
    else
      update public.driver_unavailability set unavailable_start_at = p_start, unavailable_end_at = p_end, reason = btrim(p_reason)
      where id = p_id and driver_id = p_resource and cancelled_at is null;
    end if;
  else
    if p_id is null then
      insert into public.vehicle_unavailability(vehicle_id, unavailable_start_at, unavailable_end_at, reason)
      values (p_resource, p_start, p_end, btrim(p_reason));
    elsif p_cancel then
      update public.vehicle_unavailability set cancelled_at = now() where id = p_id and vehicle_id = p_resource and cancelled_at is null;
    else
      update public.vehicle_unavailability set unavailable_start_at = p_start, unavailable_end_at = p_end, reason = btrim(p_reason)
      where id = p_id and vehicle_id = p_resource and cancelled_at is null;
    end if;
  end if;
  if not found then raise exception 'Unavailable period not found' using errcode = 'RS002'; end if;
end;
$$;

create or replace function booking_private.dispatch_staffing(p_job uuid, p_passengers integer, p_suitcases integer)
returns table (pair_count bigint, assignment_count bigint, seats bigint, luggage bigint, conflicts boolean, fully_staffed boolean)
language sql stable set search_path = '' as $$
  with assigned as (
    select a.driver_id is not null and v.id is not null as paired,
      profile.passenger_capacity, profile.large_suitcase_capacity, profile.small_suitcase_capacity,
      booking_private.resource_assignment_issue('driver', a.driver_id, a) is not null
        or booking_private.resource_assignment_issue('vehicle', a.vehicle_id, a) is not null
        or (v.id is not null and not coalesce(profile.is_active, false)) as conflict
    from public.shuttle_assignments a left join public.shuttle_vehicles v on v.id = a.vehicle_id
    left join public.shuttle_vehicle_capacity_profiles profile on profile.vehicle_id = v.id
      and (profile.id = a.capacity_profile_id or (a.capacity_profile_id is null and profile.name = 'Standard'))
    where a.job_id = p_job and a.released_at is null
  ), counts as (
    select count(*) filter (where paired) as pairs, count(*) as assignments,
      coalesce(sum(passenger_capacity) filter (where paired), 0) as seats,
      coalesce(sum(large_suitcase_capacity) filter (where paired), 0) as luggage,
      coalesce(sum(small_suitcase_capacity) filter (where paired), 0) as small_luggage,
      coalesce(bool_or(conflict), false) as conflicts
    from assigned
  )
  select pairs, assignments, seats, luggage, conflicts,
    assignments > 0 and pairs = assignments and not conflicts and seats >= p_passengers and luggage >= p_suitcases
      and small_luggage >= coalesce((select requested_small_suitcases from public.shuttle_jobs where id = p_job), 0)
  from counts;
$$;

create or replace function booking_private.dispatch_entry(p_job uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', j.id, 'version', j.updated_at, 'kind', j.job_type, 'status', j.status,
    'booking_id', b.id, 'reference', b.reference, 'customer', coalesce(b.guest_name, p.full_name),
    'pickup_location', j.pickup_location, 'destination', j.destination,
    'requested_pickup_at', j.requested_pickup_at, 'scheduled_pickup_at', j.scheduled_pickup_at,
    'expected_end_at', j.expected_end_at, 'flight', j.flight_number, 'notes', j.notes,
    'passengers', coalesce(j.requested_passengers, b.passenger_count),
    'suitcases', coalesce(j.requested_large_suitcases, b.large_suitcase_count),
    'small_suitcases', j.requested_small_suitcases,
    'small_luggage', coalesce((select sum(pv.small_suitcase_capacity)
      from public.shuttle_assignments a join public.shuttle_vehicles v on v.id = a.vehicle_id
      left join public.shuttle_vehicle_capacity_profiles pv on pv.vehicle_id = v.id
        and (pv.id = a.capacity_profile_id or (a.capacity_profile_id is null and pv.name = 'Standard'))
      where a.job_id = j.id and a.released_at is null and a.driver_id is not null), 0),
    'assignment_count', s.assignment_count, 'pair_count', s.pair_count,
    'seats', s.seats, 'luggage', s.luggage, 'fully_staffed', s.fully_staffed and j.assignment_conflict is null,
    'conflicts', s.conflicts or j.assignment_conflict is not null, 'assignment_conflict', j.assignment_conflict,
    'editable', j.status in ('draft', 'scheduled') and b.status not in ('cancelled', 'completed', 'no_show'),
    'pairs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'driver_id', a.driver_id, 'driver_name', d.full_name,
        'vehicle_id', a.vehicle_id, 'vehicle_name', v.name, 'plate', v.registration_number,
        'seats', pv.passenger_capacity, 'luggage', pv.large_suitcase_capacity, 'small_luggage', pv.small_suitcase_capacity,
        'capacity_profile_id', pv.id, 'profile_name', pv.name,
        'driver_issue', booking_private.resource_assignment_issue('driver', a.driver_id, a),
        'vehicle_issue', booking_private.resource_assignment_issue('vehicle', a.vehicle_id, a)
      ) order by a.created_at, a.id)
      from public.shuttle_assignments a left join public.drivers d on d.id = a.driver_id
      left join public.shuttle_vehicles v on v.id = a.vehicle_id
      left join public.shuttle_vehicle_capacity_profiles pv on pv.vehicle_id = v.id
        and (pv.id = a.capacity_profile_id or (a.capacity_profile_id is null and pv.name = 'Standard'))
      where a.job_id = j.id and a.released_at is null
    ), '[]'::jsonb)
  )
  from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
  left join public.user_profiles p on p.id = b.customer_profile_id
  cross join lateral booking_private.dispatch_staffing(j.id,
    coalesce(j.requested_passengers, b.passenger_count), coalesce(j.requested_large_suitcases, b.large_suitcase_count)) s
  where j.id = p_job;
$$;

create or replace function public.admin_dispatch_resources(
  p_start timestamptz, p_end timestamptz, p_exclude_job uuid default null,
  p_kind text default null, p_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end) or p_start >= p_end
    or (p_kind is not null and p_kind not in ('driver', 'vehicle')) then
    raise exception 'Enter a complete scheduled interval' using errcode = 'RS001';
  end if;
  return jsonb_build_object(
    'drivers', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.full_name, 'detail', d.licence_number,
        'issue', booking_private.resource_issue('driver', d.id, p_start, p_end, p_exclude_job))
        order by d.full_name, d.id)
      from public.drivers d where (p_kind is null or p_kind = 'driver') and (p_id is null or d.id = p_id)
    ), '[]'::jsonb),
    'vehicles', coalesce((
      select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'detail', v.registration_number,
        'passenger_capacity', v.passenger_capacity, 'large_suitcase_capacity', v.large_suitcase_capacity,
        'small_suitcase_capacity', v.small_suitcase_capacity,
        'profiles', coalesce((select jsonb_agg(to_jsonb(p) order by p.name, p.id)
          from public.shuttle_vehicle_capacity_profiles p where p.vehicle_id = v.id and p.is_active), '[]'::jsonb),
        'issue', booking_private.resource_issue('vehicle', v.id, p_start, p_end, p_exclude_job))
        order by v.name, v.id)
      from public.shuttle_vehicles v where (p_kind is null or p_kind = 'vehicle') and (p_id is null or v.id = p_id)
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_save_dispatch(
  p_job uuid, p_version timestamptz, p_pairs jsonb, p_override text
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_booking public.bookings;
  v_job public.shuttle_jobs;
  v_booking_id uuid;
  v_resource uuid;
  v_pair record;
  v_count integer;
  v_seats integer;
  v_luggage integer;
  v_small_luggage integer;
  v_passengers integer;
  v_suitcases integer;
  v_issue text;
  v_reason text;
  v_move boolean;
  v_start timestamptz;
  v_end timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if jsonb_typeof(p_pairs) is distinct from 'array' then
    raise exception 'Enter complete driver/vehicle pairs' using errcode = 'DS001';
  end if;
  v_count := jsonb_array_length(p_pairs);
  if v_count > 100 or exists (select 1 from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid)
    where x.vehicle_id is null)
    or (select count(distinct x.driver_id) <> count(x.driver_id) or count(distinct x.vehicle_id) <> v_count
      from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid)) then
    raise exception 'Each driver and vehicle can appear only once, in a complete pair' using errcode = 'DS001';
  end if;

  perform booking_private.lock_vehicle_booking();
  select booking_id into v_booking_id from public.shuttle_jobs where id = p_job;
  select * into v_booking from public.bookings where id = v_booking_id for update;
  select * into v_job from public.shuttle_jobs where id = p_job and booking_id = v_booking.id for update;
  if not found then raise exception 'Shuttle job not found' using errcode = 'DS002'; end if;
  if v_job.updated_at is distinct from p_version then raise exception 'Job changed, reload before assigning' using errcode = 'DS003'; end if;
  if v_job.status not in ('draft', 'scheduled') or v_booking.status in ('cancelled', 'completed', 'no_show') then
    raise exception 'This shuttle job cannot be edited' using errcode = 'DS001';
  end if;

  select pickup_at, end_at into v_start, v_end from booking_private.dispatch_interval(v_job);
  if v_start is null or v_end is null or not isfinite(v_start) or not isfinite(v_end) or v_start >= v_end then
    raise exception 'A requested pickup and managed route are required' using errcode = 'RT004';
  end if;

  -- Lock all old and new resources in a consistent order before reading availability.
  for v_resource in
    select a.driver_id from public.shuttle_assignments a where a.job_id = p_job and a.released_at is null and a.driver_id is not null
    union select x.driver_id from jsonb_to_recordset(p_pairs) x(driver_id uuid) where x.driver_id is not null
    order by 1
  loop perform booking_private.resource_lock('driver', v_resource); end loop;
  for v_resource in
    select a.vehicle_id from public.shuttle_assignments a where a.job_id = p_job and a.released_at is null and a.vehicle_id is not null
    union select x.vehicle_id from jsonb_to_recordset(p_pairs) x(vehicle_id uuid)
    order by 1
  loop perform booking_private.resource_lock('vehicle', v_resource); end loop;

  for v_pair in select * from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid) loop
    if v_pair.driver_id is not null then
      v_issue := booking_private.resource_issue('driver', v_pair.driver_id, v_start, v_end, p_job);
    if v_issue is not null then
      raise exception 'Driver scheduling conflict' using errcode = 'DS004', detail = 'driver:' || v_issue;
    end if;
    end if;
    v_issue := booking_private.resource_issue('vehicle', v_pair.vehicle_id, v_start, v_end, p_job);
    if v_issue is not null then
      raise exception 'Vehicle scheduling conflict' using errcode = 'DS004', detail = 'vehicle:' || v_issue;
    end if;
  end loop;
  if exists (select 1 from jsonb_to_recordset(p_pairs) x(vehicle_id uuid, profile_id uuid)
    where not exists (select 1 from public.shuttle_vehicle_capacity_profiles p where p.vehicle_id = x.vehicle_id and p.is_active
      and (p.id = x.profile_id or (x.profile_id is null and p.name = 'Standard')))) then
    raise exception 'Choose an active capacity profile for each vehicle' using errcode = 'DS001';
  end if;
  select coalesce(sum(p.passenger_capacity), 0), coalesce(sum(p.large_suitcase_capacity), 0),
    coalesce(sum(p.small_suitcase_capacity), 0) into v_seats, v_luggage, v_small_luggage
  from jsonb_to_recordset(p_pairs) x(vehicle_id uuid, profile_id uuid)
  join public.shuttle_vehicle_capacity_profiles p on p.vehicle_id = x.vehicle_id
    and (p.id = x.profile_id or (x.profile_id is null and p.name = 'Standard'));
  v_passengers := coalesce(v_job.requested_passengers, v_booking.passenger_count);
  v_suitcases := coalesce(v_job.requested_large_suitcases, v_booking.large_suitcase_count);
  if v_count > 0 and (v_seats < v_passengers or v_luggage < v_suitcases
    or v_small_luggage < v_job.requested_small_suitcases) then
    v_reason := nullif(btrim(p_override), '');
    if coalesce(length(v_reason), 0) not between 1 and 500 then
      raise exception 'Capacity warning requires an override reason' using errcode = 'DS005';
    end if;
  end if;

  v_move := v_job.scheduled_pickup_at is distinct from v_start or v_job.expected_end_at is distinct from v_end;
  update public.shuttle_assignments a set released_at = now()
  where a.job_id = p_job and a.released_at is null and (v_move or not exists (
    select 1 from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid)
    where x.driver_id is not distinct from a.driver_id and x.vehicle_id = a.vehicle_id
      and x.profile_id is not distinct from a.capacity_profile_id
  ));
  update public.shuttle_jobs set scheduled_pickup_at = v_start, expected_end_at = v_end,
    status = 'scheduled', assignment_conflict = null where id = p_job;
  insert into public.shuttle_assignments (job_id, driver_id, vehicle_id, capacity_profile_id)
  select p_job, x.driver_id, x.vehicle_id, x.profile_id from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid)
  where not exists (select 1 from public.shuttle_assignments a where a.job_id = p_job and a.released_at is null
    and a.driver_id = x.driver_id and a.vehicle_id = x.vehicle_id);

  if v_booking.status = 'confirmed' or v_count > 0 then
    perform booking_private.vehicle_reservation_plan(booking_private.booking_vehicle_trips(v_booking.id), v_booking.id);
  end if;

  if v_reason is not null then
    insert into public.audit_logs (actor_profile_id, booking_id, table_name, record_id, action, new_data)
    values (auth.uid(), v_booking.id, 'shuttle_jobs', p_job::text, 'update', jsonb_build_object(
      'capacity_override_reason', v_reason, 'assigned_passenger_capacity', v_seats,
      'assigned_suitcase_capacity', v_luggage, 'assigned_small_suitcase_capacity', v_small_luggage,
      'requested_small_suitcases', v_job.requested_small_suitcases, 'requested_passengers', v_passengers, 'requested_large_suitcases', v_suitcases
    ));
  end if;
end;
$$;

create function booking_private.dispatch_vehicle_load(p_plan jsonb, p_job uuid)
returns jsonb language sql stable set search_path = '' as $$
  with options as (
    select u, sum((u->>'seats')::int) over (order by u->>'vehicle') as seats,
      sum((u->>'large')::int) over (order by u->>'vehicle') as large,
      sum((u->>'small')::int) over (order by u->>'vehicle') as small
    from jsonb_array_elements(p_plan) u where u->'trip'->>'id' = p_job::text
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', v.id, 'name', v.name, 'profile', o.u->>'profileName', 'profileId', o.u->>'profile',
    'passengers', least((o.u->>'seats')::int, greatest(0, (o.u->'trip'->>'passengers')::int - o.seats + (o.u->>'seats')::int)),
    'large', least((o.u->>'large')::int, greatest(0, (o.u->'trip'->>'large')::int - o.large + (o.u->>'large')::int)),
    'small', least((o.u->>'small')::int, greatest(0, (o.u->'trip'->>'small')::int - o.small + (o.u->>'small')::int))
  ) order by v.name, v.id), '[]')
  from options o join public.shuttle_vehicles v on v.id = (o.u->>'vehicle')::uuid;
$$;

create or replace function public.admin_dispatch_job(p_job uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_start timestamptz;
  v_end timestamptz;
  v_booking uuid;
  v_plan jsonb;
  v_warning text;
  v_quoted integer;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  select i.pickup_at, i.end_at into v_start, v_end
  from public.shuttle_jobs j cross join lateral booking_private.dispatch_interval(j) i where j.id = p_job;
  select j.booking_id into v_booking from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
  where j.id = p_job and b.status = 'confirmed' and j.status in ('draft','scheduled','in_transit');
  if v_booking is not null then
    select (case j.job_type when 'departure' then s.quote->'departureShuttle' else s.quote->'returnShuttle' end
      ->>'quotedVehicles')::integer into v_quoted
    from public.booking_price_snapshots s join public.shuttle_jobs j on j.booking_id = s.booking_id
    where j.id = p_job order by s.revision desc limit 1;
    begin
      v_plan := booking_private.vehicle_reservation_plan(booking_private.booking_vehicle_trips(v_booking), v_booking);
    exception when sqlstate 'PR006' then
      v_warning := 'Confirmed shuttle commitments need vehicle capacity review.';
    end;
  end if;
  return booking_private.dispatch_entry(p_job) || jsonb_build_object(
    'dispatch_start', v_start, 'dispatch_end', v_end,
    'vehicle_warning', v_warning, 'vehicle_plan', booking_private.dispatch_vehicle_load(v_plan, p_job), 'quoted_vehicle_count', v_quoted,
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

create function public.admin_vehicle_commitment_alerts(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_start timestamptz := p_from::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_end timestamptz := (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_result jsonb := '[]';
  v record;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_to - p_from not between 0 and 13 then
    raise exception 'Choose a valid operations page' using errcode = 'DS001';
  end if;
  for v in
    select distinct on (b.id) b.id as booking_id, b.reference, j.id as job_id
    from public.bookings b join public.shuttle_jobs j on j.booking_id = b.id
    cross join lateral booking_private.dispatch_interval(j) i
    where b.status = 'confirmed' and j.status in ('draft','scheduled','in_transit')
      and coalesce(j.scheduled_pickup_at, i.pickup_at) < v_end
      and coalesce(j.expected_end_at, i.end_at) > v_start
    order by b.id, coalesce(j.scheduled_pickup_at, i.pickup_at), j.id
  loop
    begin
      perform booking_private.vehicle_reservation_plan(booking_private.booking_vehicle_trips(v.booking_id), v.booking_id);
    exception when sqlstate 'PR006' then
      v_result := v_result || jsonb_build_object('job_id', v.job_id, 'reference', v.reference);
      if jsonb_array_length(v_result) = 8 then exit; end if;
    end;
  end loop;
  return v_result;
end;
$$;
revoke all on function public.admin_vehicle_commitment_alerts(date, date) from public, anon, authenticated, service_role;
grant execute on function public.admin_vehicle_commitment_alerts(date, date) to authenticated;

revoke all on function booking_private.lock_vehicle_booking(boolean),
  booking_private.sync_standard_vehicle_profile(), booking_private.vehicle_trip_compatible(jsonb, jsonb),
  booking_private.vehicle_commitment(public.shuttle_jobs, public.bookings),
  booking_private.requested_vehicle_trip(uuid, jsonb, text, boolean), booking_private.vehicle_trip_options(jsonb, jsonb),
  booking_private.vehicle_plan_positions(jsonb),
  booking_private.allocate_vehicle_trips(jsonb, integer, jsonb), booking_private.vehicle_reservation_plan(jsonb, uuid),
  booking_private.vehicle_trip_quote(jsonb, jsonb), booking_private.booking_vehicle_trips(uuid),
  booking_private.vehicle_confirmation_quote(uuid), booking_private.confirm_vehicle_booking(uuid, timestamptz, jsonb),
  booking_private.dispatch_vehicle_load(jsonb, uuid)
  from public, anon, authenticated, service_role;

create function booking_private.lock_shuttle_route_configuration()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform booking_private.lock_vehicle_booking();
  return null;
end;
$$;
create trigger lock_shuttle_route_configuration
  before insert or update or delete on public.shuttle_routes
  for each statement execute function booking_private.lock_shuttle_route_configuration();
create trigger lock_shuttle_location_configuration
  before insert or update or delete on public.shuttle_locations
  for each statement execute function booking_private.lock_shuttle_route_configuration();
revoke all on function booking_private.lock_shuttle_route_configuration() from public, anon, authenticated, service_role;

drop function booking_private.shuttle_vehicle_quote(uuid, jsonb, boolean);
drop function booking_private.required_shuttle_vehicles(integer, integer, integer);
