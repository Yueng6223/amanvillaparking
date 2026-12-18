begin;
set local lock_timeout = '5s';

-- A smaller customer fare does not reduce the number of seats reserved.
-- Keep the full load and all scheduling constraints. Relax only the upper
-- bound on vehicle count, and only for an explicitly reviewed exception.
create function booking_private.review_vehicle_plan(p_trips jsonb, p_id uuid, p_review boolean)
returns jsonb language plpgsql stable set search_path = '' as $$
begin
  return booking_private.vehicle_reservation_plan(p_trips,p_id);
exception when sqlstate 'PR006' then
  if p_review is not true then raise; end if;
  return booking_private.vehicle_reservation_plan(
    (select jsonb_agg(t - 'maxVehicles' order by i) from jsonb_array_elements(p_trips) with ordinality a(t,i)),p_id);
end;
$$;

create function booking_private.reviewed_vehicle_fare(p_quote jsonb, p_plan jsonb, p_trips jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  trip jsonb;
  direction text;
  required_count integer;
  billed integer;
  shortfall jsonb := '{}';
begin
  for trip in select value from jsonb_array_elements(p_trips) loop
    direction := trip->>'key';
    billed := (trip->>'minVehicles')::integer;
    select count(*) into required_count from jsonb_array_elements(p_plan) item
      where item->'trip'->>'key'=direction;
    if required_count > billed then
      if p_quote#>>array[direction || 'Shuttle','quotedVehicles'] is null then
        raise exception 'Cannot override a fixed fare' using errcode='PR006';
      end if;
      p_quote := jsonb_set(p_quote,array[direction || 'Shuttle','requiredVehicles'],to_jsonb(required_count));
      shortfall := shortfall || jsonb_build_object(direction, required_count);
    end if;
  end loop;
  return case when shortfall='{}' then p_quote - 'capacityReview'
    else p_quote || jsonb_build_object('capacityReview',shortfall) end;
end;
$$;
revoke all on function booking_private.review_vehicle_plan(jsonb,uuid,boolean),
  booking_private.reviewed_vehicle_fare(jsonb,jsonb,jsonb) from public,anon,authenticated,service_role;

-- Retain the original confirmation and historical fare rules from 0039.
create or replace function booking_private.confirmation_with_vehicle_counts(p_booking uuid, p_counts jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  review_shortfall boolean := p_counts->'reviewShortfall' = 'true'::jsonb;
  plan jsonb;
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
  if review_shortfall then p_counts := p_counts - 'reviewShortfall'; end if;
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

  plan := booking_private.review_vehicle_plan(requested,p_booking,review_shortfall and saved is not null);
  if saved is null then return null; end if;
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  quote := quote || jsonb_build_object('total', total::text);
  quote := booking_private.reviewed_vehicle_fare(quote,plan,requested);
  return case when quote is distinct from saved or quote ? 'capacityReview' then quote else null end;
end;
$$;

-- Both preview and save call this function. The existing admin save holds the
-- fleet and booking locks, compares reviewedQuote, and records the revision.
alter function booking_private.admin_vehicle_revision(uuid,jsonb,boolean)
  rename to revision_before_vehicle_edits;
create function booking_private.admin_vehicle_revision(p_id uuid, p_data jsonb, p_lock boolean)
returns jsonb language plpgsql set search_path = '' as $$
declare
  b public.bookings;
  j public.shuttle_jobs;
  saved jsonb;
  quote jsonb;
  leg jsonb;
  trip jsonb;
  trips jsonb := '[]';
  plan jsonb;
  line jsonb;
  direction text;
  charge_key text;
  line_key text;
  route_key text;
  route uuid;
  qty integer;
  total numeric;
  changed boolean := false;
begin
  if not (coalesce(p_data->'departure' ? 'vehicleCount',false)
       or coalesce(p_data->'return' ? 'vehicleCount',false)) then
    return booking_private.revision_before_vehicle_edits(p_id,p_data,p_lock);
  end if;
  select * into b from public.bookings where id=p_id;
  if not found or b.status <> 'confirmed' or b.legacy_booking_id is not null then
    raise exception 'Counts require a confirmed booking' using errcode='AV004';
  end if;
  select s.quote into saved from public.booking_price_snapshots s
    where s.booking_id=p_id order by revision desc limit 1;
  if p_lock then perform booking_private.lock_vehicle_booking(true); end if;

  -- Shuttle edits alone must not switch an existing parking rate or discount.
  if saved is null or (b.parking_type,b.parking_start_at,b.parking_end_at,(saved->>'spaces')::integer)
    is distinct from ((p_data->>'type')::public.parking_type,(p_data->>'start')::timestamptz,
      (p_data->>'end')::timestamptz,jsonb_array_length(p_data->'vehicles')) then
    quote := booking_private.parking_request_quote((p_data->>'type')::public.parking_type,
      (p_data->>'start')::timestamptz,(p_data->>'end')::timestamptz,jsonb_array_length(p_data->'vehicles'),p_lock);
    changed := true;
  else
    quote := saved;
  end if;
  total := (quote->>'total')::numeric - coalesce((quote->>'departure')::numeric,0)
    - coalesce((quote->>'returning')::numeric,0);

  foreach direction in array array['departure','return'] loop
    leg := p_data->direction;
    charge_key := case when direction='departure' then 'departure' else 'returning' end;
    line_key := direction || 'Shuttle';
    route_key := direction || 'RouteId';
    select * into j from public.shuttle_jobs where booking_id=p_id and job_type=direction::public.shuttle_job_type;
    if j.status in ('completed','in_transit') or booking_private.dispatch_is_past(j,b)
      or j.legacy_review_state in ('historical','unverified') then
      if leg ? 'vehicleCount' then raise exception 'Protected trip' using errcode='AV004'; end if;
      quote := quote || jsonb_build_object(charge_key,saved->charge_key,line_key,saved->line_key,route_key,saved->route_key);
      total := total + coalesce((saved->>charge_key)::numeric,0);
      continue;
    end if;
    if not coalesce((leg->>'enabled')::boolean,false) then
      if leg ? 'vehicleCount' then raise exception 'Inactive trip' using errcode='VC001'; end if;
      if j.id is not null and j.status <> 'cancelled' then changed := true; end if;
      quote := quote || jsonb_build_object(charge_key,null,line_key,null,route_key,null);
      continue;
    end if;
    if j.updated_at is distinct from (leg->>'version')::timestamptz then
      raise exception 'Shuttle changed' using errcode='AV005';
    end if;
    if jsonb_typeof(leg->'vehicleCount') is distinct from 'number'
      or (leg->>'vehicleCount') !~ '^([1-9][0-9]?|100)$' then
      raise exception 'Invalid vehicle count' using errcode='VC001';
    end if;
    qty := (leg->>'vehicleCount')::integer;
    if qty is distinct from j.confirmed_vehicle_count and qty < (select count(*) from public.shuttle_assignments
      where job_id=j.id and vehicle_id is not null and released_at is null) then
      raise exception 'Review assigned vehicles in Dispatch' using errcode='VC002';
    end if;
    route := j.route_id;
    if route is null then
      select r.id into route from public.shuttle_routes r
        join public.shuttle_locations o on o.id=r.origin join public.shuttle_locations d on d.id=r.destination
        where r.is_active and o.name=leg->>'origin' and d.name=leg->>'destination';
      if route is null then raise exception 'Invalid shuttle route' using errcode='RT001'; end if;
    end if;
    if p_lock then perform 1 from public.shuttle_routes where id=route for share; end if;
    trip := booking_private.requested_vehicle_trip(route,
      leg || jsonb_build_object('jobId',j.id,'bookingId',p_id,'pickup',leg->>'requested'),direction,true)
      || jsonb_build_object('minVehicles',qty,'maxVehicles',qty,'ignoreFixed',false);
    if j.route_id=route and j.status <> 'cancelled' and saved->line_key->>'farePerVehicle' is not null then
      trip := trip || jsonb_build_object('fare',saved->line_key->>'farePerVehicle');
    end if;
    trips := trips || trip;
    changed := changed or j.id is null or j.status='cancelled' or route is distinct from j.route_id
      or qty is distinct from j.confirmed_vehicle_count
      or (trip->>'passengers')::integer is distinct from coalesce(j.requested_passengers,b.passenger_count)
      or (trip->>'large')::integer is distinct from coalesce(j.requested_large_suitcases,b.large_suitcase_count)
      or (trip->>'small')::integer is distinct from j.requested_small_suitcases;
    quote := quote || jsonb_build_object(route_key,route);
  end loop;
  if not changed then return null; end if;

  -- Check both legs together with exactly the selected counts, never silently
  -- add a vehicle to the fare to make a load fit.
  plan := booking_private.review_vehicle_plan(trips,p_id,p_data->'reviewShortfall'='true'::jsonb);
  for trip in select value from jsonb_array_elements(trips) loop
    direction := trip->>'key';
    charge_key := case when direction='departure' then 'departure' else 'returning' end;
    qty := (trip->>'minVehicles')::integer;
    line := booking_private.vehicle_trip_quote(trip,plan) || jsonb_build_object(
      'quotedVehicles',qty,'charge',(qty * (trip->>'fare')::numeric)::text);
    quote := quote || jsonb_build_object(charge_key,line->>'charge',direction || 'Shuttle',line);
    total := total + (line->>'charge')::numeric;
  end loop;
  if total >= 10000000000 then raise exception 'Booking total too large' using errcode='PR004'; end if;
  return booking_private.reviewed_vehicle_fare(quote || jsonb_build_object('total',total::text),plan,trips);
end;
$$;

-- Keep the job version, transfer preference and assignment checks in the
-- existing writer. A failed quote comparison rolls this update back too.
create or replace function booking_private.save_booking_shuttle(p_booking uuid, p_direction public.shuttle_job_type, p_leg jsonb)
returns void language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.shuttle_jobs where booking_id=p_booking and job_type=p_direction
    and legacy_review_state in ('unverified','historical')) then return; end if;
  perform booking_private.save_reviewed_booking_shuttle(p_booking,p_direction,p_leg);
  if p_leg ? 'vehicleCount' then
    update public.shuttle_jobs set confirmed_vehicle_count=(p_leg->>'vehicleCount')::smallint
      where booking_id=p_booking and job_type=p_direction and status in ('draft','scheduled')
        and confirmed_vehicle_count is distinct from (p_leg->>'vehicleCount')::smallint;
  end if;
end;
$$;
revoke all on function booking_private.admin_vehicle_revision(uuid,jsonb,boolean),
  booking_private.revision_before_vehicle_edits(uuid,jsonb,boolean)
  from public,anon,authenticated,service_role;
commit;
