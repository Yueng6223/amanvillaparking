-- Accept optional flight numbers on either public booking shuttle leg.
create or replace function public.submit_guest_booking(p_key uuid, p_data jsonb, p_rate_key text, p_phone_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_reference text;
  v_saved_digest bytea;
  v_digest bytea := sha256(convert_to(p_data::text, 'UTF8'));
  v_leg jsonb;
  v_route record;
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
      select r.id, r.estimated_duration_minutes, r.buffer_minutes, o.name as origin,
        d.name as destination into v_route
      from public.shuttle_routes r
      join public.shuttle_locations o on o.id = r.origin
      join public.shuttle_locations d on d.id = r.destination
      where r.id = (v_leg->>'routeId')::uuid and r.is_active
      for share of r;
      if not found then
        raise exception 'Select a valid active shuttle route' using errcode = 'RT001';
      end if;
      if nullif(v_leg->>'flight', '') is not null
        and (v_leg->>'flight') !~ '^[A-Z0-9]{2,3}[0-9]{1,4}[A-Z]?$' then
        raise exception 'Enter a valid flight number' using errcode = '22023';
      end if;
      insert into public.shuttle_jobs (
        booking_id, job_type, status, requested_pickup_at, pickup_location, destination,
        requested_passengers, requested_large_suitcases, flight_number, notes,
        route_id, route_duration_minutes, route_buffer_minutes
      ) values (
        v_id, v_direction, 'draft', (v_leg->>'pickup')::timestamptz,
        v_route.origin, v_route.destination,
        (v_leg->>'passengers')::smallint, (v_leg->>'suitcases')::smallint,
        nullif(v_leg->>'flight', ''), v_leg->>'notes', v_route.id, v_route.estimated_duration_minutes, v_route.buffer_minutes
      );
    end if;
  end loop;

  return jsonb_build_object('status', 'ok', 'reference', v_reference);
end;
$$;
