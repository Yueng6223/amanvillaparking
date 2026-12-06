begin;

alter table public.shuttle_jobs add column confirmed_vehicle_count smallint
  check (confirmed_vehicle_count between 1 and 100);

create or replace function booking_private.vehicle_commitment(p_job public.shuttle_jobs, p_booking public.bookings)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', p_job.id, 'start', coalesce(p_job.scheduled_pickup_at, i.pickup_at),
    'end', coalesce(p_job.expected_end_at, i.end_at), 'origin', p_job.pickup_location, 'destination', p_job.destination,
    'passengers', coalesce(p_job.requested_passengers, p_booking.passenger_count),
    'large', coalesce(p_job.requested_large_suitcases, p_booking.large_suitcase_count),
    'small', p_job.requested_small_suitcases, 'minVehicles', p_job.confirmed_vehicle_count)
  from booking_private.dispatch_interval(p_job) i;
$$;

create or replace function booking_private.requested_vehicle_trip(p_route uuid, p_demand jsonb, p_key text, p_allow_inactive boolean)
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
    'minVehicles', (select j.confirmed_vehicle_count from public.shuttle_jobs j where j.id = (p_demand->>'jobId')::uuid),
    'ignoreFixed', true, 'fare', v_route.fare_myr::text,
    'start', v_start, 'end', v_start + make_interval(mins => v_route.estimated_duration_minutes + v_route.buffer_minutes),
    'origin', v_route.origin_name, 'destination', v_route.destination_name,
    'passengers', booking_private.shuttle_quantity(p_demand->'passengers', 1),
    'large', booking_private.shuttle_quantity(p_demand->'suitcases', 0),
    'small', booking_private.shuttle_quantity(p_demand->'smallSuitcases', 0, 0));
end;
$$;

create or replace function booking_private.vehicle_trip_options(p_trip jsonb, p_used jsonb)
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
      (p_trip->>'small')::integer as small, (select count(*) from fixed)::integer as fixed,
      coalesce((p_trip->>'minVehicles')::integer, 0) as min_vehicles,
      coalesce((p_trip->>'maxVehicles')::integer, 2147483647) as max_vehicles
  ), remaining as (
    select seq, coalesce(sum(seats) over w, 0) as seats, coalesce(sum(large) over w, 0) as large,
      coalesce(sum(small) over w, 0) as small, coalesce(sum(fixed) over w, 0) as fixed, count(*) over w as vehicles
    from (select seq, max(seats) as seats, max(large) as large, max(small) as small, max(fixed::integer) as fixed
      from choices group by seq) capacities
    window w as (order by seq rows between 1 following and unbounded following)
  ), plans as (
    select 0 as seq, 0 as seats, 0 as large, 0 as small, 0 as fixed, 0 as vehicles, '[]'::jsonb as picked
    union all
    select c.seq, a.seats + c.seats, a.large + c.large, a.small + c.small, a.fixed + c.fixed::integer,
      a.vehicles + (c.profile is not null)::integer,
      case when c.profile is null then a.picked else a.picked || jsonb_build_object(
        'vehicle', c.id, 'profile', c.profile, 'profileName', c.name, 'seats', c.seats,
        'large', c.large, 'small', c.small, 'trip', p_trip) end
    from plans a join choices c on c.seq = a.seq + 1 join remaining r on r.seq = c.seq cross join limits l
    where (a.seats < l.seats or a.large < l.large or a.small < l.small or a.fixed < l.fixed or a.vehicles < l.min_vehicles)
      and (c.profile is null or c.fixed or a.seats < l.seats or a.large < l.large or a.small < l.small or a.vehicles < l.min_vehicles)
      and a.vehicles + (c.profile is not null)::integer between l.min_vehicles - r.vehicles and l.max_vehicles
      and a.seats + c.seats + r.seats >= l.seats and a.large + c.large + r.large >= l.large
      and a.small + c.small + r.small >= l.small and a.fixed + c.fixed::integer + r.fixed >= l.fixed
  )
  select a.picked from plans a cross join limits l
  where a.seats >= greatest(1, l.seats) and a.large >= l.large and a.small >= l.small and a.fixed = l.fixed
    and a.vehicles between l.min_vehicles and l.max_vehicles;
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
    assignments > 0 and pairs = assignments
      and pairs >= coalesce((select confirmed_vehicle_count from public.shuttle_jobs where id = p_job), 0) and not conflicts and seats >= p_passengers and luggage >= p_suitcases
      and small_luggage >= coalesce((select requested_small_suitcases from public.shuttle_jobs where id = p_job), 0)
  from counts;
$$;

create or replace function booking_private.dispatch_entry(p_job uuid)
returns jsonb language sql stable set search_path = '' as $$
  select base.entry || jsonb_build_object('transfer_preference', j.transfer_preference, 'past', state.past,
    'confirmed_vehicle_count', j.confirmed_vehicle_count,
    'editable', (base.entry->>'editable')::boolean and not state.past)
  from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
  cross join lateral (select booking_private.dispatch_entry_before_transfer(j.id) as entry offset 0) base
  cross join lateral (select booking_private.dispatch_is_past(j, b) as past) state
  where j.id = p_job;
$$;

-- Review uses exactly the submitted counts and the same fleet planner as confirmation.
create function booking_private.confirmation_with_vehicle_counts(p_booking uuid, p_counts jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  booking public.bookings;
  saved jsonb;
  quote jsonb;
  trips jsonb := booking_private.booking_vehicle_trips(p_booking);
  requested jsonb := '[]';
  trip jsonb;
  leg jsonb;
  saved_leg jsonb;
  leg_key text;
  charge_key text;
  route_key text;
  shuttle_key text;
  fare numeric;
  total numeric;
  quantity integer;
begin
  if jsonb_typeof(p_counts) is distinct from 'object' then
    raise exception 'Enter a vehicle count for each shuttle' using errcode = 'VC001';
  end if;
  if exists (select 1 from jsonb_object_keys(p_counts) k
    where not exists (select 1 from jsonb_array_elements(trips) t where t->>'key' = k)) then
    raise exception 'The shuttle list changed. Reload the booking.' using errcode = 'VC001';
  end if;
  if jsonb_array_length(trips) = 0 then return booking_private.vehicle_confirmation_quote(p_booking); end if;

  select * into strict booking from public.bookings where id = p_booking;
  select s.quote into saved from public.booking_price_snapshots s
    where s.booking_id = p_booking order by s.revision desc limit 1;
  if saved is not null then
    quote := booking_private.parking_request_quote(booking.parking_type, booking.parking_start_at,
      booking.parking_end_at, (saved->>'spaces')::integer, false);
    total := (quote->>'total')::numeric;
    for leg_key in select j.job_type::text from public.shuttle_jobs j
      where j.booking_id = p_booking and (j.status = 'completed' or booking_private.dispatch_is_past(j, booking))
    loop
      charge_key := case leg_key when 'departure' then 'departure' else 'returning' end;
      route_key := case leg_key when 'departure' then 'departureRouteId' else 'returnRouteId' end;
      shuttle_key := case leg_key when 'departure' then 'departureShuttle' else 'returnShuttle' end;
      if saved->>charge_key is not null then
        quote := quote || jsonb_build_object(charge_key, saved->charge_key, route_key, saved->route_key, shuttle_key, saved->shuttle_key);
        total := total + (saved->>charge_key)::numeric;
      end if;
    end loop;
  end if;

  for trip in select value from jsonb_array_elements(trips) loop
    leg_key := trip->>'key';
    if jsonb_typeof(p_counts->leg_key) is distinct from 'number' or (p_counts->>leg_key) !~ '^([1-9][0-9]?|100)$' then
      raise exception 'Enter a vehicle count between 1 and 100 for each shuttle' using errcode = 'VC001';
    end if;
    if trip->>'start' is null or trip->>'end' is null then
      raise exception 'A shuttle trip has no operational interval' using errcode = 'RT004';
    end if;
    quantity := (p_counts->>leg_key)::integer;
    requested := requested || (trip || jsonb_build_object('minVehicles', quantity, 'maxVehicles', quantity));
    if saved is null then continue; end if;

    saved_leg := case leg_key when 'departure' then saved->'departureShuttle' else saved->'returnShuttle' end;
    if saved_leg->>'farePerVehicle' is not null then
      fare := (saved_leg->>'farePerVehicle')::numeric;
    else
      select r.fare_myr into fare from public.shuttle_jobs j join public.shuttle_routes r on r.id = j.route_id
        where j.id = (trip->>'id')::uuid;
    end if;
    -- Older fixed-charge snapshots keep their historical fare.
    if saved_leg->>'pricingMethod' is null and (saved->>(case leg_key when 'departure' then 'departure' else 'returning' end)) is not null then
      fare := (saved->>(case leg_key when 'departure' then 'departure' else 'returning' end))::numeric;
      leg := null;
    else
      if fare is null then raise exception 'A requested shuttle route needs a fare' using errcode = 'PR005'; end if;
      leg := jsonb_build_object('pricingMethod','per_required_vehicle','requiredVehicles',quantity,'quotedVehicles',quantity,
        'farePerVehicle', fare::text, 'charge', (fare * quantity)::text,
        'passengers', (trip->>'passengers')::integer, 'largeSuitcases', (trip->>'large')::integer,
        'smallSuitcases', (trip->>'small')::integer);
      fare := fare * quantity;
    end if;
    if leg_key = 'departure' then
      quote := quote || jsonb_build_object('departure', fare::text, 'departureShuttle', leg,
        'departureRouteId', (select route_id from public.shuttle_jobs where id = (trip->>'id')::uuid));
    else
      quote := quote || jsonb_build_object('returning', fare::text, 'returnShuttle', leg,
        'returnRouteId', (select route_id from public.shuttle_jobs where id = (trip->>'id')::uuid));
    end if;
    total := total + fare;
  end loop;

  perform booking_private.vehicle_reservation_plan(requested, p_booking);
  if saved is null then return null; end if;
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  quote := quote || jsonb_build_object('total', total::text);
  return case when quote is distinct from saved then quote else null end;
end;
$$;

create or replace function booking_private.confirm_vehicle_booking(p_id uuid, p_version timestamptz, p_approved jsonb, p_vehicle_counts jsonb)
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
  perform pg_advisory_xact_lock_shared(hashtextextended('booking-pricing', 0));
  revised := booking_private.confirmation_with_vehicle_counts(p_id, p_vehicle_counts);
  if revised is distinct from p_approved then
    raise exception 'Review the revised booking quote with the customer before confirming' using errcode = 'PR002';
  end if;
  perform public.confirm_booking(p_id);
  update public.shuttle_jobs j set confirmed_vehicle_count = (p_vehicle_counts->>j.job_type::text)::smallint
    where j.booking_id = p_id and p_vehicle_counts ? j.job_type::text;
  if revised is not null then
    select * into prior from public.booking_price_snapshots where booking_id = p_id order by revision desc limit 1;
    perform booking_private.record_booking_quote(p_id, revised, prior);
  end if;
end;
$$;

create or replace function public.admin_preview_vehicle_confirmation(p_id uuid, p_version timestamptz, p_vehicle_counts jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if not exists (select 1 from public.bookings where id = p_id and updated_at = p_version and status in ('draft','pending_confirmation')) then
    raise exception 'Booking changed or cannot be confirmed' using errcode = 'AV005';
  end if;
  return booking_private.confirmation_with_vehicle_counts(p_id, p_vehicle_counts);
end;
$$;

create or replace function public.admin_confirm_with_vehicle_quote(p_id uuid, p_version timestamptz, p_approved jsonb, p_vehicle_counts jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform booking_private.confirm_vehicle_booking(p_id, p_version, p_approved, p_vehicle_counts);
end;
$$;

-- The existing transition and older RPC calls can still confirm parking-only bookings.
create or replace function booking_private.confirm_vehicle_booking(p_id uuid, p_version timestamptz, p_approved jsonb)
returns void language sql set search_path = '' as $$
  select booking_private.confirm_vehicle_booking(p_id, p_version, p_approved, '{}'::jsonb);
$$;

create or replace function public.admin_preview_vehicle_confirmation(p_id uuid, p_version timestamptz)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.admin_preview_vehicle_confirmation(p_id, p_version, '{}'::jsonb);
$$;

revoke all on function booking_private.confirmation_with_vehicle_counts(uuid, jsonb),
  booking_private.confirm_vehicle_booking(uuid, timestamptz, jsonb, jsonb),
  public.admin_preview_vehicle_confirmation(uuid, timestamptz, jsonb),
  public.admin_confirm_with_vehicle_quote(uuid, timestamptz, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.admin_preview_vehicle_confirmation(uuid, timestamptz, jsonb),
  public.admin_confirm_with_vehicle_quote(uuid, timestamptz, jsonb, jsonb) to authenticated;

commit;
