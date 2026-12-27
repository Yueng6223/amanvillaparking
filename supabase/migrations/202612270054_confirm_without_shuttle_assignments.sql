begin;

-- Keep the discount-selection wrapper from migration 053. Price the counts
-- entered by staff without requiring a fleet plan or creating assignments.
create or replace function booking_private.confirmation_before_discount_choice(p_booking uuid, p_counts jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  booking public.bookings;
  saved jsonb;
  quote jsonb;
  trips jsonb := booking_private.booking_vehicle_trips(p_booking);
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
  -- Accept the old acknowledgement field during the app rollout.
  if p_counts->'reviewShortfall' = 'true'::jsonb then p_counts := p_counts - 'reviewShortfall'; end if;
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

  if saved is null then return null; end if;
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  quote := quote || jsonb_build_object('total', total::text);
  return case when quote is distinct from saved then quote else null end;
end;
$$;

commit;
