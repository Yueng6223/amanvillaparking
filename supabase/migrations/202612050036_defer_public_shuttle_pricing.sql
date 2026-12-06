begin;

-- Public booking review and submission price parking without running fleet allocation.
create function booking_private.parking_request_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer, p_lock boolean
)
returns jsonb language sql set search_path = '' as $$
  select booking_private.booking_quote(p_type, p_start, p_end, p_spaces, false, false, p_lock)
    || '{"departureShuttle":null,"returnShuttle":null,"departureRouteId":null,"returnRouteId":null}'::jsonb;
$$;

create or replace function public.preview_booking_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure_route uuid, p_return_route uuid, p_customer boolean, p_check_availability boolean default true,
  p_departure_demand jsonb default null, p_return_demand jsonb default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare quote jsonb;
begin
  if p_departure_route is null and p_return_route is null then
    quote := booking_private.parking_request_quote(p_type, p_start, p_end, p_spaces, false);
  else
    quote := booking_private.vehicle_booking_quote(p_type, p_start, p_end, p_spaces, p_departure_route, p_return_route,
      p_departure_demand - array['jobId','bookingId'], p_return_demand - array['jobId','bookingId'], false, false);
  end if;
  return jsonb_build_object('quote', quote, 'available', case
    when not p_check_availability then null
    when p_customer then booking_private.customer_parking_available(p_type, p_start, p_end, p_spaces)
    else booking_private.parking_available(p_type, p_start, p_end, p_spaces) end);
end;
$$;

create or replace function booking_private.submit_vehicle_priced_guest_booking(p_key uuid, p_data jsonb, p_rate_key text, p_phone_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  n integer := jsonb_array_length(p_data->'vehicles');
  category public.parking_type := (p_data->>'type')::public.parking_type;
  starts timestamptz := (p_data->>'start')::timestamptz;
  ends timestamptz := (p_data->>'end')::timestamptz;
  quote jsonb;
  result jsonb;
  v_id uuid;
  leg jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_key::text, 1));
  if exists (select 1 from public.bookings b where b.submission_key = p_key) then
    return booking_private.submit_guest_booking(p_key, p_data - 'reviewedQuote', p_rate_key, p_phone_key);
  end if;
  for leg in select value from jsonb_each(p_data) where key in ('departure','return') and jsonb_typeof(value) = 'object' loop
    perform booking_private.shuttle_quantity(leg->'passengers', 1);
    perform booking_private.shuttle_quantity(leg->'suitcases', 0);
  end loop;
  result := booking_private.submit_guest_booking(p_key, p_data - 'reviewedQuote', p_rate_key, p_phone_key);
  if result->>'status' <> 'ok' then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended(category::text, 0));
  if not booking_private.customer_parking_available(category, starts, ends, n) then
    raise exception 'Parking is no longer available' using errcode = 'AV001';
  end if;
  quote := booking_private.parking_request_quote(category, starts, ends, n, true);
  if p_data->'departure'->>'routeId' is not null or p_data->'return'->>'routeId' is not null then
    quote := quote || '{"shuttlePricingPending":true}'::jsonb;
  end if;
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

-- Quote actual shuttle capacity and the current route fare only when staff review confirmation.
create function booking_private.price_deferred_shuttles(p_booking uuid, p_saved jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  booking public.bookings;
  trips jsonb;
  plan jsonb;
  trip jsonb;
  leg jsonb;
  quote jsonb;
  total numeric;
begin
  select * into strict booking from public.bookings where id = p_booking;
  quote := booking_private.parking_request_quote(booking.parking_type, booking.parking_start_at,
    booking.parking_end_at, (p_saved->>'spaces')::integer, false);
  total := (quote->>'total')::numeric;
  select coalesce(jsonb_agg(t || jsonb_build_object('routeId', r.id, 'fare', r.fare_myr::text)), '[]') into trips
  from jsonb_array_elements(booking_private.booking_vehicle_trips(p_booking)) t
  join public.shuttle_jobs j on j.id = (t->>'id')::uuid
  left join public.shuttle_routes r on r.id = j.route_id;
  if exists (select 1 from jsonb_array_elements(trips) t where t->>'fare' is null) then
    raise exception 'A requested shuttle route needs a fare before confirmation' using errcode = 'PR005';
  end if;
  if exists (select 1 from jsonb_array_elements(trips) t where t->>'start' is null or t->>'end' is null) then
    raise exception 'A shuttle trip has no operational interval' using errcode = 'RT004';
  end if;
  plan := booking_private.vehicle_reservation_plan(trips, p_booking);
  -- Validate pinned assignments first, then charge for the minimum feasible staffing.
  if exists (select 1 from public.shuttle_assignments a join public.shuttle_jobs j on j.id = a.job_id
    where j.booking_id = p_booking and a.released_at is null and a.vehicle_id is not null) then
    select coalesce(jsonb_agg(t || '{"ignoreFixed":true}'::jsonb), '[]') into trips from jsonb_array_elements(trips) t;
    plan := booking_private.vehicle_reservation_plan(trips, p_booking);
  end if;
  for trip in select value from jsonb_array_elements(trips) loop
    leg := booking_private.vehicle_trip_quote(trip, plan);
    if trip->>'key' = 'departure' then
      quote := quote || jsonb_build_object('departure', leg->>'charge', 'departureShuttle', leg,
        'departureRouteId', trip->>'routeId');
    else
      quote := quote || jsonb_build_object('returning', leg->>'charge', 'returnShuttle', leg,
        'returnRouteId', trip->>'routeId');
    end if;
    total := total + (leg->>'charge')::numeric;
  end loop;
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  return quote || jsonb_build_object('total', total::text);
end;
$$;

-- Editing a pending request retains deferred shuttle pricing. Parking changes still
-- use the normal revised-quote approval flow.
create or replace function booking_private.admin_vehicle_revision(p_id uuid, p_data jsonb, p_lock boolean)
returns jsonb language plpgsql set search_path = '' as $$
declare
  booking public.bookings;
  saved jsonb;
  spaces integer;
begin
  select * into booking from public.bookings where id = p_id;
  if booking.legacy_booking_id is not null then return null; end if;
  if booking.status in ('draft','pending_confirmation') then
    select quote into saved from public.booking_price_snapshots where booking_id = p_id order by revision desc limit 1;
    if saved->>'shuttlePricingPending' = 'true' then
      spaces := jsonb_array_length(p_data->'vehicles');
      if (booking.parking_type, booking.parking_start_at, booking.parking_end_at, (saved->>'spaces')::integer)
        is not distinct from ((p_data->>'type')::public.parking_type, (p_data->>'start')::timestamptz,
          (p_data->>'end')::timestamptz, spaces) then return null; end if;
      return booking_private.parking_request_quote((p_data->>'type')::public.parking_type,
        (p_data->>'start')::timestamptz, (p_data->>'end')::timestamptz, spaces, p_lock)
        || '{"shuttlePricingPending":true}'::jsonb;
    end if;
  end if;
  return booking_private.regular_vehicle_revision(p_id, p_data, p_lock);
end;
$$;

create or replace function booking_private.vehicle_confirmation_quote(p_booking uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  saved jsonb;
  parking_quote jsonb;
  shuttle_quote jsonb;
  revised jsonb;
  booking public.bookings;
  total numeric;
begin
  select s.quote into saved from public.booking_price_snapshots s
    where s.booking_id = p_booking order by s.revision desc limit 1;
  if saved->>'shuttlePricingPending' = 'true' then
    return booking_private.price_deferred_shuttles(p_booking, saved);
  end if;
  shuttle_quote := booking_private.shuttle_confirmation_quote(p_booking);
  if saved is null then return shuttle_quote; end if;
  select * into booking from public.bookings where id = p_booking;
  if booking.status not in ('draft', 'pending_confirmation') then return shuttle_quote; end if;
  parking_quote := booking_private.booking_quote(booking.parking_type, booking.parking_start_at,
    booking.parking_end_at, (saved->>'spaces')::integer, false, false, false) - array['departure', 'returning', 'total'];
  if (saved->'pricingVersion' = parking_quote->'pricingVersion' and saved - array[
      'departure', 'returning', 'total', 'departureRouteId', 'returnRouteId', 'departureShuttle', 'returnShuttle'] = parking_quote)
    or (saved->'pricingVersion' is null
      and (saved->>'parking')::numeric = (parking_quote->>'parking')::numeric
      and (saved->>'discount')::numeric = (parking_quote->>'discount')::numeric) then
    return shuttle_quote;
  end if;
  revised := coalesce(shuttle_quote, saved);
  total := (revised->>'total')::numeric - (saved->>'parking')::numeric + (saved->>'discount')::numeric
    + (parking_quote->>'parkingCharge')::numeric;
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  return revised || parking_quote || jsonb_build_object('total', total::text);
end;
$$;

revoke all on function booking_private.parking_request_quote(public.parking_type, timestamptz, timestamptz, integer, boolean),
  booking_private.price_deferred_shuttles(uuid, jsonb) from public, anon, authenticated, service_role;

commit;
