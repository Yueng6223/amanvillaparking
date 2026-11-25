-- Existing configurations support zero small suitcases until a capacity is recorded.
alter table public.shuttle_vehicles add column small_suitcase_capacity smallint not null default 0 check (small_suitcase_capacity >= 0);
alter table public.shuttle_jobs add column requested_small_suitcases smallint not null default 0 check (requested_small_suitcases between 0 and 100);

create function booking_private.shuttle_quantity(p_value jsonb, p_min integer, p_default integer default null)
returns integer language plpgsql immutable set search_path = '' as $$
begin
  if p_value is null and p_default is not null then return p_default; end if;
  if jsonb_typeof(p_value) is distinct from 'number' or p_value::text !~ '^[0-9]{1,3}$'
    or (p_value::text)::integer not between p_min and 100 then
    raise exception 'Invalid shuttle passenger or luggage count' using errcode = 'PR007';
  end if;
  return (p_value::text)::integer;
end;
$$;

-- Each encoded state stores the cheapest way to reach its capped seat/large/small totals.
-- Descending state order makes each actual vehicle usable at most once.
create function booking_private.required_shuttle_vehicles(p_seats integer, p_large integer, p_small integer)
returns integer language plpgsql stable set search_path = '' as $$
declare
  v_size integer := (p_seats + 1) * (p_large + 1) * (p_small + 1);
  v_large_stride integer := p_small + 1;
  v_seat_stride integer := (p_large + 1) * (p_small + 1);
  v_cost integer[];
  v_states integer[] := array[1];
  v_new integer[];
  v_id integer;
  v_next integer;
  v_count integer;
  v_best integer := p_seats + p_large + p_small + 1;
  v record;
begin
  if exists (select 1 from public.shuttle_vehicles where is_active and passenger_capacity >= p_seats
    and large_suitcase_capacity >= p_large and small_suitcase_capacity >= p_small) then return 1; end if;
  if not exists (select 1 from public.shuttle_vehicles where is_active and passenger_capacity > 0
    having sum(passenger_capacity) >= p_seats and sum(large_suitcase_capacity) >= p_large
      and sum(small_suitcase_capacity) >= p_small) then return null; end if;

  -- An optimal solution uses at most the total demand (each chosen vehicle must contribute).
  v_cost := array_fill(0, array[v_size]);
  for v in select passenger_capacity, large_suitcase_capacity, small_suitcase_capacity
    from public.shuttle_vehicles where is_active and passenger_capacity > 0
    order by least(passenger_capacity, p_seats) + least(large_suitcase_capacity, p_large)
      + least(small_suitcase_capacity, p_small) desc, id
  loop
    v_new := '{}';
    foreach v_id in array v_states loop
      v_count := v_cost[v_id] + 1;
      if v_count >= v_best then continue; end if;
      v_next := 1
        + least(p_seats, (v_id - 1) / v_seat_stride + v.passenger_capacity) * v_seat_stride
        + least(p_large, ((v_id - 1) % v_seat_stride) / v_large_stride + v.large_suitcase_capacity) * v_large_stride
        + least(p_small, (v_id - 1) % v_large_stride + v.small_suitcase_capacity);
      if v_next = v_size then
        v_best := v_count;
      elsif v_next > v_id and (v_cost[v_next] = 0 or v_count < v_cost[v_next]) then
        if v_cost[v_next] = 0 then v_new := array_append(v_new, v_next); end if;
        v_cost[v_next] := v_count;
      end if;
    end loop;
    if v_best = 2 then return 2; end if;
    if cardinality(v_new) > 0 then
      select array_agg(n order by n desc) into v_states from unnest(v_states || v_new) n;
    end if;
  end loop;
  return case when v_best <= p_seats + p_large + p_small then v_best end;
end;
$$;

create function booking_private.shuttle_vehicle_quote(p_route uuid, p_demand jsonb, p_allow_inactive boolean)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  passengers integer := booking_private.shuttle_quantity(p_demand->'passengers', 1);
  large_count integer := booking_private.shuttle_quantity(p_demand->'suitcases', 0);
  small_count integer := booking_private.shuttle_quantity(p_demand->'smallSuitcases', 0, 0);
  fare numeric;
  vehicles integer;
begin
  select fare_myr into fare from public.shuttle_routes where id = p_route and (p_allow_inactive or is_active);
  if fare is null then raise exception 'The selected shuttle route has no available fare' using errcode = 'PR005'; end if;
  vehicles := booking_private.required_shuttle_vehicles(passengers, large_count, small_count);
  if vehicles is null then
    raise exception 'Configured shuttle fleet cannot accommodate this trip' using errcode = 'PR006';
  end if;
  return jsonb_build_object('pricingMethod', 'per_required_vehicle', 'passengers', passengers,
    'largeSuitcases', large_count, 'smallSuitcases', small_count,
    'requiredVehicles', vehicles, 'quotedVehicles', vehicles, 'farePerVehicle', fare::text, 'charge', (vehicles * fare)::text);
end;
$$;

create function booking_private.vehicle_booking_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure_route uuid, p_return_route uuid, p_departure jsonb, p_return jsonb,
  p_lock boolean, p_allow_inactive boolean
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  quote jsonb := booking_private.booking_quote(p_type, p_start, p_end, p_spaces, false, false, p_lock);
  departure jsonb;
  returning_leg jsonb;
  total numeric;
begin
  if p_departure_route is not null or p_return_route is not null then
    if p_lock then
      perform 1 from public.shuttle_routes where id in (p_departure_route, p_return_route) order by id for share;
      -- Serialize fleet configuration writes with a submitted quote, including additions.
      perform pg_advisory_xact_lock_shared(hashtextextended('shuttle-pricing-fleet', 0));
    end if;
    if p_departure_route is not null then
      departure := booking_private.shuttle_vehicle_quote(p_departure_route, p_departure, p_allow_inactive);
    end if;
    if p_return_route is not null then
      returning_leg := booking_private.shuttle_vehicle_quote(p_return_route, p_return, p_allow_inactive);
    end if;
  end if;
  total := (quote->>'total')::numeric + coalesce((departure->>'charge')::numeric, 0)
    + coalesce((returning_leg->>'charge')::numeric, 0);
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  return quote || jsonb_build_object('departure', departure->>'charge', 'returning', returning_leg->>'charge',
    'departureShuttle', departure, 'returnShuttle', returning_leg,
    'departureRouteId', p_departure_route, 'returnRouteId', p_return_route, 'total', total::text);
end;
$$;

drop function public.preview_booking_quote(public.parking_type, timestamptz, timestamptz, integer, uuid, uuid, boolean, boolean);
create function public.preview_booking_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure_route uuid, p_return_route uuid, p_customer boolean, p_check_availability boolean default true,
  p_departure_demand jsonb default null, p_return_demand jsonb default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare quote jsonb;
begin
  quote := booking_private.vehicle_booking_quote(p_type, p_start, p_end, p_spaces, p_departure_route, p_return_route,
    p_departure_demand, p_return_demand, false, false);
  return jsonb_build_object('quote', quote, 'available', case
    when not p_check_availability then null
    when p_customer then booking_private.customer_parking_available(p_type, p_start, p_end, p_spaces)
    else booking_private.parking_available(p_type, p_start, p_end, p_spaces) end);
end;
$$;

create function public.preview_shuttle_vehicle_quote(p_route uuid, p_demand jsonb)
returns jsonb language sql stable security definer set search_path = '' as $$
  select booking_private.shuttle_vehicle_quote(p_route, p_demand, false);
$$;

revoke all on function booking_private.shuttle_quantity(jsonb, integer, integer),
  booking_private.required_shuttle_vehicles(integer, integer, integer),
  booking_private.shuttle_vehicle_quote(uuid, jsonb, boolean),
  booking_private.vehicle_booking_quote(public.parking_type, timestamptz, timestamptz, integer, uuid, uuid, jsonb, jsonb, boolean, boolean),
  public.preview_shuttle_vehicle_quote(uuid, jsonb),
  public.preview_booking_quote(public.parking_type, timestamptz, timestamptz, integer, uuid, uuid, boolean, boolean, jsonb, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.preview_shuttle_vehicle_quote(uuid, jsonb),
  public.preview_booking_quote(public.parking_type, timestamptz, timestamptz, integer, uuid, uuid, boolean, boolean, jsonb, jsonb)
  to anon, authenticated, service_role;

-- Migration 020 keeps contact validation and idempotent replays in the public wrapper.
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
    p_data->'departure', p_data->'return', true, false);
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

-- Use the same read-only revision calculation for admin review and the transactional save.
create function booking_private.admin_vehicle_revision(p_id uuid, p_data jsonb, p_lock boolean)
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
          'suitcases', coalesce(job.requested_large_suitcases, booking.large_suitcase_count), 'smallSuitcases', job.requested_small_suitcases);
      else
        demand := jsonb_build_object('passengers', booking_private.shuttle_quantity(leg->'passengers', 1),
          'suitcases', booking_private.shuttle_quantity(leg->'suitcases', 0),
          'smallSuitcases', booking_private.shuttle_quantity(leg->'smallSuitcases', 0, coalesce(job.requested_small_suitcases, 0)));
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

create function public.preview_admin_booking_revision(p_id uuid, p_version timestamptz, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if not exists (select 1 from public.bookings where id = p_id and updated_at = p_version) then
    raise exception 'Booking changed. Reload it and try again.' using errcode = 'AV005';
  end if;
  return booking_private.admin_vehicle_revision(p_id, p_data, false);
end;
$$;

create or replace function booking_private.save_priced_admin_booking(p_id uuid, p_version timestamptz, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  prior public.booking_price_snapshots;
  quote jsonb;
  v_id uuid;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_id is not null then
    perform 1 from public.bookings where id = p_id and updated_at = p_version for update;
    if not found then raise exception 'Booking changed. Reload it and try again.' using errcode = 'AV005'; end if;
    select * into prior from public.booking_price_snapshots where booking_id = p_id order by revision desc limit 1;
  else
    perform pg_advisory_xact_lock(hashtextextended((p_data->>'type'), 0));
    if not booking_private.parking_available((p_data->>'type')::public.parking_type,
      (p_data->>'start')::timestamptz, (p_data->>'end')::timestamptz, jsonb_array_length(p_data->'vehicles')) then
      raise exception 'Parking capacity is insufficient' using errcode = 'AV001';
    end if;
  end if;
  quote := booking_private.admin_vehicle_revision(p_id, p_data, true);
  v_id := booking_private.admin_save_booking(p_id, p_version, p_data);
  if quote is not null and (p_id is not null or p_data ? 'reviewedQuote')
    and p_data->'reviewedQuote' is distinct from quote then
    raise exception 'The booking quote changed or requires approval' using errcode = 'PR002';
  end if;
  if quote is not null then perform booking_private.record_booking_quote(v_id, quote, prior); end if;
  return v_id;
end;
$$;

-- An explicitly adjusted amount remains authoritative, even on older bookings without a snapshot.
create or replace function booking_private.record_booking_quote(p_id uuid, p_quote jsonb, p_previous public.booking_price_snapshots)
returns void language plpgsql set search_path = '' as $$
begin
  insert into public.booking_price_snapshots (booking_id, revision, quote)
    values (p_id, coalesce(p_previous.revision, 0) + 1, p_quote);
  update public.bookings b set total_amount_myr = (p_quote->>'total')::numeric, payment_total_reason = 'Automatic booking quote'
  where b.id = p_id and ((p_previous.id is null and b.total_amount_myr is null) or
    (b.payment_total_reason = 'Automatic booking quote' and b.total_amount_myr = (p_previous.quote->>'total')::numeric));
end;
$$;

revoke all on function booking_private.admin_vehicle_revision(uuid, jsonb, boolean),
  public.preview_admin_booking_revision(uuid, timestamptz, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.preview_admin_booking_revision(uuid, timestamptz, jsonb) to authenticated;

-- Extend resource management and dispatch using the existing validation and scheduling locks.
drop function public.admin_save_shuttle_vehicle(uuid, text, text, text, integer, integer, boolean);

create or replace function public.admin_save_shuttle_vehicle(
  p_id uuid, p_name text, p_plate text, p_type text, p_passengers integer, p_suitcases integer, p_active boolean, p_small_suitcases integer default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_plate text := upper(regexp_replace(btrim(p_plate), '[[:space:]-]', '', 'g'));
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if coalesce(length(btrim(p_name)), 0) not between 1 and 120
    or coalesce(length(btrim(p_type)), 0) not between 1 and 80
    or coalesce(v_plate, '') !~ '^[A-Z0-9]{2,20}$'
    or v_plate !~ '[A-Z]' or v_plate !~ '[0-9]'
    or coalesce(p_passengers, 0) not between 1 and 32767
    or coalesce(p_suitcases, -1) not between 0 and 32767 or p_active is null or coalesce(p_small_suitcases, 0) not between 0 and 32767 then
    raise exception 'Invalid vehicle details' using errcode = 'RS001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shuttle-pricing-fleet', 0));
  if p_id is null then
    insert into public.shuttle_vehicles (name, registration_number, vehicle_type, passenger_capacity, large_suitcase_capacity, small_suitcase_capacity, is_active)
    values (btrim(p_name), v_plate, btrim(p_type), p_passengers, p_suitcases, coalesce(p_small_suitcases, 0), p_active) returning id into p_id;
  else
    perform booking_private.resource_lock('vehicle', p_id);
    update public.shuttle_vehicles set name = btrim(p_name), registration_number = v_plate, vehicle_type = btrim(p_type),
      passenger_capacity = p_passengers, large_suitcase_capacity = p_suitcases,
      small_suitcase_capacity = coalesce(p_small_suitcases, small_suitcase_capacity), is_active = p_active where id = p_id;
    if not found then raise exception 'Vehicle not found' using errcode = 'RS002'; end if;
  end if;
  return p_id;
end;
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
        'issue', booking_private.resource_issue('vehicle', v.id, p_start, p_end, p_exclude_job))
        order by v.name, v.id)
      from public.shuttle_vehicles v where (p_kind is null or p_kind = 'vehicle') and (p_id is null or v.id = p_id)
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function booking_private.save_booking_shuttle(p_booking uuid, p_direction public.shuttle_job_type, p_leg jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  v_job public.shuttle_jobs;
  v_route public.shuttle_routes;
  v_pickup timestamptz;
  v_origin text := p_leg->>'origin';
  v_destination text := p_leg->>'destination';
  v_existing_pair boolean;
  v_keep_schedule boolean;
  v_assigned boolean;
begin
  select * into v_job from public.shuttle_jobs where booking_id = p_booking and job_type = p_direction for update;
  if v_job.status in ('in_transit', 'completed') then return; end if;
  if v_job.updated_at is distinct from (p_leg->>'version')::timestamptz then
    raise exception 'Shuttle details were changed. Reload this booking.' using errcode = 'AV005';
  end if;
  if not coalesce((p_leg->>'enabled')::boolean, false) then
    if v_job.id is not null then perform booking_private.close_shuttle(v_job.id); end if;
    return;
  end if;

  v_pickup := (p_leg->>'requested')::timestamptz;
  v_existing_pair := v_job.id is not null and v_job.pickup_location = v_origin and v_job.destination = v_destination;
  if v_job.route_id is not null then
    if not coalesce(v_existing_pair, false) then
      raise exception 'Managed shuttle route cannot be changed on this job' using errcode = 'RT002';
    end if;
    v_route.id := v_job.route_id;
    v_route.estimated_duration_minutes := v_job.route_duration_minutes;
    v_route.buffer_minutes := v_job.route_buffer_minutes;
  elsif not coalesce(v_existing_pair, false)
    or v_pickup is distinct from v_job.requested_pickup_at
    or (v_pickup is not null and v_job.scheduled_pickup_at is null) then
    select r.* into v_route
    from public.shuttle_routes r
    join public.shuttle_locations o on o.id = r.origin
    join public.shuttle_locations d on d.id = r.destination
    where o.name = v_origin and d.name = v_destination and r.is_active
    for share of r;
    if not found and (not coalesce(v_existing_pair, false) or v_pickup is distinct from v_job.requested_pickup_at) then
      raise exception 'Choose an active shuttle route' using errcode = 'RT001';
    end if;
  end if;

  if (v_route.id is not null and v_pickup is null) or (v_pickup is not null and not isfinite(v_pickup)) then
    raise exception 'Enter a requested pickup time' using errcode = 'RT004';
  end if;

  if v_job.id is null then
    insert into public.shuttle_jobs (booking_id, job_type, status, pickup_location, destination)
    values (p_booking, p_direction, 'draft', v_origin, v_destination)
    returning * into v_job;
  end if;
  select exists (select 1 from public.shuttle_assignments where job_id = v_job.id and released_at is null)
    into v_assigned;
  v_keep_schedule := v_job.status <> 'cancelled' and (v_assigned
    or (v_pickup is not distinct from v_job.requested_pickup_at and coalesce(v_existing_pair, false)));

  update public.shuttle_jobs set
    status = case when v_keep_schedule and v_job.scheduled_pickup_at is not null
      then 'scheduled'::public.shuttle_job_status else 'draft'::public.shuttle_job_status end,
    scheduled_pickup_at = case when v_keep_schedule then v_job.scheduled_pickup_at end,
    expected_end_at = case when v_keep_schedule then v_job.expected_end_at end,
    requested_pickup_at = v_pickup, pickup_location = v_origin, destination = v_destination,
    route_id = v_route.id, route_duration_minutes = v_route.estimated_duration_minutes,
    route_buffer_minutes = v_route.buffer_minutes,
    requested_passengers = (p_leg->>'passengers')::smallint,
    requested_large_suitcases = (p_leg->>'suitcases')::smallint,
    requested_small_suitcases = booking_private.shuttle_quantity(p_leg->'smallSuitcases', 0, v_job.requested_small_suitcases),
    flight_number = p_leg->>'flight', notes = p_leg->>'notes', cancelled_at = null,
    assignment_conflict = case
      when v_assigned and (v_pickup is distinct from v_job.requested_pickup_at or not coalesce(v_existing_pair, false))
        then 'Shuttle request changed. Review assignments in dispatch. The previous schedule was kept.'
      when v_assigned and exists (select 1 from public.bookings b where b.id = p_booking
        and (v_job.scheduled_pickup_at < b.parking_start_at or v_job.scheduled_pickup_at > b.parking_end_at))
        then 'Assigned pickup falls outside the updated parking dates.'
      when v_assigned then v_job.assignment_conflict
      else null end
  where id = v_job.id;
end;
$$;

create or replace function booking_private.dispatch_staffing(p_job uuid, p_passengers integer, p_suitcases integer)
returns table (pair_count bigint, assignment_count bigint, seats bigint, luggage bigint, conflicts boolean, fully_staffed boolean)
language sql stable set search_path = '' as $$
  with assigned as (
    select a.driver_id is not null and v.id is not null as paired,
      v.passenger_capacity, v.large_suitcase_capacity, v.small_suitcase_capacity,
      booking_private.resource_assignment_issue('driver', a.driver_id, a) is not null
        or booking_private.resource_assignment_issue('vehicle', a.vehicle_id, a) is not null as conflict
    from public.shuttle_assignments a left join public.shuttle_vehicles v on v.id = a.vehicle_id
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
    'small_luggage', coalesce((select sum(v.small_suitcase_capacity)
      from public.shuttle_assignments a join public.shuttle_vehicles v on v.id = a.vehicle_id
      where a.job_id = j.id and a.released_at is null and a.driver_id is not null), 0),
    'assignment_count', s.assignment_count, 'pair_count', s.pair_count,
    'seats', s.seats, 'luggage', s.luggage, 'fully_staffed', s.fully_staffed and j.assignment_conflict is null,
    'conflicts', s.conflicts or j.assignment_conflict is not null, 'assignment_conflict', j.assignment_conflict,
    'editable', j.status in ('draft', 'scheduled') and b.status not in ('cancelled', 'completed', 'no_show'),
    'pairs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'driver_id', a.driver_id, 'driver_name', d.full_name,
        'vehicle_id', a.vehicle_id, 'vehicle_name', v.name, 'plate', v.registration_number,
        'seats', v.passenger_capacity, 'luggage', v.large_suitcase_capacity, 'small_luggage', v.small_suitcase_capacity,
        'driver_issue', booking_private.resource_assignment_issue('driver', a.driver_id, a),
        'vehicle_issue', booking_private.resource_assignment_issue('vehicle', a.vehicle_id, a)
      ) order by a.created_at, a.id)
      from public.shuttle_assignments a left join public.drivers d on d.id = a.driver_id
      left join public.shuttle_vehicles v on v.id = a.vehicle_id
      where a.job_id = j.id and a.released_at is null
    ), '[]'::jsonb)
  )
  from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
  left join public.user_profiles p on p.id = b.customer_profile_id
  cross join lateral booking_private.dispatch_staffing(j.id,
    coalesce(j.requested_passengers, b.passenger_count), coalesce(j.requested_large_suitcases, b.large_suitcase_count)) s
  where j.id = p_job;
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
  if v_count > 100 or exists (select 1 from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid)
    where x.driver_id is null or x.vehicle_id is null)
    or (select count(distinct x.driver_id) <> v_count or count(distinct x.vehicle_id) <> v_count
      from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid)) then
    raise exception 'Each driver and vehicle can appear only once, in a complete pair' using errcode = 'DS001';
  end if;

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
    union select x.driver_id from jsonb_to_recordset(p_pairs) x(driver_id uuid)
    order by 1
  loop perform booking_private.resource_lock('driver', v_resource); end loop;
  for v_resource in
    select a.vehicle_id from public.shuttle_assignments a where a.job_id = p_job and a.released_at is null and a.vehicle_id is not null
    union select x.vehicle_id from jsonb_to_recordset(p_pairs) x(vehicle_id uuid)
    order by 1
  loop perform booking_private.resource_lock('vehicle', v_resource); end loop;

  for v_pair in select * from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid) loop
    v_issue := booking_private.resource_issue('driver', v_pair.driver_id, v_start, v_end, p_job);
    if v_issue is not null then
      raise exception 'Driver scheduling conflict' using errcode = 'DS004', detail = 'driver:' || v_issue;
    end if;
    v_issue := booking_private.resource_issue('vehicle', v_pair.vehicle_id, v_start, v_end, p_job);
    if v_issue is not null then
      raise exception 'Vehicle scheduling conflict' using errcode = 'DS004', detail = 'vehicle:' || v_issue;
    end if;
  end loop;
  select coalesce(sum(v.passenger_capacity), 0), coalesce(sum(v.large_suitcase_capacity), 0),
    coalesce(sum(v.small_suitcase_capacity), 0) into v_seats, v_luggage, v_small_luggage
  from jsonb_to_recordset(p_pairs) x(vehicle_id uuid) join public.shuttle_vehicles v on v.id = x.vehicle_id;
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
    select 1 from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid)
    where x.driver_id = a.driver_id and x.vehicle_id = a.vehicle_id
  ));
  update public.shuttle_jobs set scheduled_pickup_at = v_start, expected_end_at = v_end,
    status = 'scheduled', assignment_conflict = null where id = p_job;
  insert into public.shuttle_assignments (job_id, driver_id, vehicle_id)
  select p_job, x.driver_id, x.vehicle_id from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid)
  where not exists (select 1 from public.shuttle_assignments a where a.job_id = p_job and a.released_at is null
    and a.driver_id = x.driver_id and a.vehicle_id = x.vehicle_id);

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
        booking_private.portal_trip_overdue(a, j, v_start) as overdue,
        case when state.value in ('active','completed') then j.pickup_location end as pickup_location,
        case when state.value in ('active','completed') then j.destination end as destination,
        case when state.value in ('active','completed') then coalesce(b.guest_name, p.full_name) end as customer_name,
        case when state.value = 'active' then coalesce(b.guest_phone, p.phone) end as customer_phone,
        case when state.value = 'active' then b.secondary_phone end as customer_secondary_phone,
        case when state.value in ('active','completed') then coalesce(j.requested_passengers, b.passenger_count) end as passengers,
        case when state.value in ('active','completed') then coalesce(j.requested_large_suitcases, b.large_suitcase_count) end as suitcases,
        case when state.value in ('active','completed') then j.requested_small_suitcases end as small_suitcases,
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

revoke all on function public.admin_save_shuttle_vehicle(uuid, text, text, text, integer, integer, boolean, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_save_shuttle_vehicle(uuid, text, text, text, integer, integer, boolean, integer) to authenticated;
