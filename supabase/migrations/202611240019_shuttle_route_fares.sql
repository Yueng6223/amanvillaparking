-- Each directional route has its own fare. Existing routes start unpriced.
alter table public.shuttle_routes add column fare_myr numeric(12,2) check (fare_myr >= 0);
grant update (fare_myr) on public.shuttle_routes to authenticated;

create trigger shuttle_route_fares_audit after insert or update of fare_myr on public.shuttle_routes
  for each row execute function booking_private.audit_booking_change();

-- Retain stored legacy defaults for history. Current quotes never use them.
revoke execute on function public.admin_save_booking_rates(text, text, text, text) from authenticated;
create function public.admin_save_booking_rates(p_covered text, p_uncovered text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('booking-pricing', 0));
  insert into public.booking_rates (id, covered, uncovered, departure, return_shuttle)
    values (1, booking_private.parse_myr(p_covered, true), booking_private.parse_myr(p_uncovered, true), 0, 0)
  on conflict (id) do update set covered = excluded.covered, uncovered = excluded.uncovered;
end;
$$;

create function booking_private.route_booking_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure_route uuid, p_return_route uuid, p_lock boolean
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  quote jsonb := booking_private.booking_quote(p_type, p_start, p_end, p_spaces, false, false, p_lock);
  departure numeric;
  return_fare numeric;
  total numeric;
begin
  -- Saved bookings use their managed route even if staff have since disabled it.
  -- New bookings already validate active routes in their existing save routines.
  if p_lock then
    perform 1 from public.shuttle_routes where id in (p_departure_route, p_return_route) order by id for share;
  end if;
  select max(r.fare_myr) filter (where r.id = p_departure_route),
    max(r.fare_myr) filter (where r.id = p_return_route) into departure, return_fare
  from public.shuttle_routes r where r.id in (p_departure_route, p_return_route) and (p_lock or r.is_active);
  if (p_departure_route is not null and departure is null) or (p_return_route is not null and return_fare is null) then
    raise exception 'The selected shuttle route has no available fare' using errcode = 'PR005';
  end if;
  total := (quote->>'total')::numeric + coalesce(departure, 0) + coalesce(return_fare, 0);
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  return quote || jsonb_build_object('departure', departure::text, 'returning', return_fare::text,
    'departureRouteId', p_departure_route, 'returnRouteId', p_return_route, 'total', total::text);
end;
$$;

drop function public.preview_booking_quote(public.parking_type, timestamptz, timestamptz, integer, boolean, boolean, boolean, boolean);
create function public.preview_booking_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure_route uuid, p_return_route uuid, p_customer boolean, p_check_availability boolean default true
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare quote jsonb;
begin
  quote := booking_private.route_booking_quote(p_type, p_start, p_end, p_spaces, p_departure_route, p_return_route, false);
  return jsonb_build_object('quote', quote, 'available', case
    when not p_check_availability then null
    when p_customer then booking_private.customer_parking_available(p_type, p_start, p_end, p_spaces)
    else booking_private.parking_available(p_type, p_start, p_end, p_spaces) end);
end;
$$;

create or replace function public.submit_guest_booking(p_key uuid, p_data jsonb, p_rate_key text, p_phone_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  n integer := jsonb_array_length(p_data->'vehicles');
  category public.parking_type := (p_data->>'type')::public.parking_type;
  starts timestamptz := (p_data->>'start')::timestamptz;
  ends timestamptz := (p_data->>'end')::timestamptz;
  quote jsonb;
  result jsonb;
  v_id uuid;
  existing boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_key::text, 1));
  select exists(select 1 from public.bookings b where b.submission_key = p_key) into existing;
  -- Replays must still work after price or availability changes.
  if existing then
    return booking_private.submit_guest_booking(p_key, p_data - 'reviewedQuote', p_rate_key, p_phone_key);
  end if;
  result := booking_private.submit_guest_booking(p_key, p_data - 'reviewedQuote', p_rate_key, p_phone_key);
  if result->>'status' <> 'ok' then return result; end if;
  perform pg_advisory_xact_lock(hashtextextended(category::text, 0));
  if not booking_private.customer_parking_available(category, starts, ends, n) then
    raise exception 'Parking is no longer available' using errcode = 'AV001';
  end if;
  quote := booking_private.route_booking_quote(category, starts, ends, n,
    (p_data->'departure'->>'routeId')::uuid, (p_data->'return'->>'routeId')::uuid, true);
  if p_data ? 'reviewedQuote' and p_data->'reviewedQuote' is distinct from quote then
    raise exception 'The booking quote changed' using errcode = 'PR002';
  end if;
  select id into v_id from public.bookings where submission_key = p_key;
  perform booking_private.record_booking_quote(v_id, quote, null);
  return result;
end;
$$;

create or replace function public.admin_save_booking(p_id uuid, p_version timestamptz, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  category public.parking_type := (p_data->>'type')::public.parking_type;
  starts timestamptz := (p_data->>'start')::timestamptz;
  ends timestamptz := (p_data->>'end')::timestamptz;
  n integer := jsonb_array_length(p_data->'vehicles');
  departure_route uuid;
  return_route uuid;
  departure boolean;
  returning_leg boolean;
  old_booking public.bookings;
  prior public.booking_price_snapshots;
  quote jsonb;
  reprice boolean;
  v_id uuid;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_id is not null then
    select * into old_booking from public.bookings where id = p_id for update;
    select * into prior from public.booking_price_snapshots where booking_id = p_id order by revision desc limit 1;
  end if;
  if p_id is null then
    perform pg_advisory_xact_lock(hashtextextended(category::text, 0));
    if not booking_private.parking_available(category, starts, ends, n) then
      raise exception 'Parking capacity is insufficient' using errcode = 'AV001';
    end if;
  end if;
  v_id := booking_private.admin_save_booking(p_id, p_version, p_data);
  select count(*) filter (where j.job_type = 'departure') > 0, count(*) filter (where j.job_type = 'return') > 0,
    (max(j.route_id::text) filter (where j.job_type = 'departure'))::uuid,
    (max(j.route_id::text) filter (where j.job_type = 'return'))::uuid
    into departure, returning_leg, departure_route, return_route
    from public.shuttle_jobs j where j.booking_id = v_id and j.status <> 'cancelled';
  reprice := p_id is null or (prior.id is not null and (
    old_booking.parking_type is distinct from category or old_booking.parking_start_at is distinct from starts
    or old_booking.parking_end_at is distinct from ends or (prior.quote->>'spaces')::integer <> n
    or (prior.quote->>'departure' is not null) <> departure or (prior.quote->>'returning' is not null) <> returning_leg
    or (prior.quote ? 'departureRouteId' and (prior.quote->>'departureRouteId')::uuid is distinct from departure_route)
    or (prior.quote ? 'returnRouteId' and (prior.quote->>'returnRouteId')::uuid is distinct from return_route)
  ));
  if reprice then
    if (departure and departure_route is null) or (returning_leg and return_route is null) then
      raise exception 'A booked shuttle leg has no managed route' using errcode = 'PR005';
    end if;
    quote := booking_private.route_booking_quote(category, starts, ends, n, departure_route, return_route, true);
    if p_data ? 'reviewedQuote' and p_data->'reviewedQuote' is distinct from quote then
      raise exception 'The booking quote changed' using errcode = 'PR002';
    end if;
  end if;
  if quote is not null then perform booking_private.record_booking_quote(v_id, quote, prior); end if;
  return v_id;
end;
$$;

revoke all on function booking_private.route_booking_quote(public.parking_type, timestamptz, timestamptz, integer, uuid, uuid, boolean),
  public.admin_save_booking_rates(text, text),
  public.preview_booking_quote(public.parking_type, timestamptz, timestamptz, integer, uuid, uuid, boolean, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_save_booking_rates(text, text) to authenticated;
grant execute on function public.preview_booking_quote(public.parking_type, timestamptz, timestamptz, integer, uuid, uuid, boolean, boolean)
  to anon, authenticated, service_role;
