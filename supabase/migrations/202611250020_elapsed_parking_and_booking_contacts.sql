-- Contact numbers belong to the booking. Existing primary numbers and quotes stay as recorded.
alter table public.bookings add column secondary_phone text;
alter table public.bookings add constraint bookings_secondary_phone_check check (
  secondary_phone is null or (
    secondary_phone ~ '^\+[1-9][0-9]{1,14}$' and secondary_phone is distinct from guest_phone
  )
);

-- New quotes use elapsed time; parking capacity continues to use actual timestamps.
create or replace function booking_private.booking_quote(
  p_type public.parking_type, p_start timestamptz, p_end timestamptz, p_spaces integer,
  p_departure boolean, p_return boolean, p_lock boolean
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  rates public.booking_rates;
  tier public.long_stay_discounts;
  days integer;
  daily numeric;
  parking numeric;
  discount numeric;
  departure numeric;
  v_returning numeric;
  total numeric;
begin
  if p_type is null or p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
    or p_end <= p_start or coalesce(p_spaces, 0) not between 1 and 100 then
    raise exception 'Invalid quote dates or vehicles' using errcode = '22023';
  end if;
  days := ceil(extract(epoch from (p_end - p_start)) / 86400)::integer;
  if p_lock then perform pg_advisory_xact_lock_shared(hashtextextended('booking-pricing', 0)); end if;
  select * into rates from public.booking_rates where id = 1;
  if not found then raise exception 'Configure booking rates first' using errcode = 'PR001'; end if;
  select * into tier from public.long_stay_discounts d
    where d.active and days >= d.min_days and (d.max_days is null or days <= d.max_days)
    order by d.percentage desc, d.min_days desc, d.id limit 1;
  daily := case when p_type = 'covered' then rates.covered else rates.uncovered end;
  parking := daily * days * p_spaces;
  discount := round(parking * coalesce(tier.percentage, 0) / 100, 2);
  departure := case when p_departure then rates.departure else 0 end;
  v_returning := case when p_return then rates.return_shuttle else 0 end;
  total := parking - discount + departure + v_returning;
  if total >= 10000000000 then raise exception 'Booking total exceeds supported amount' using errcode = 'PR004'; end if;
  return jsonb_build_object('currency', 'MYR', 'billingMethod', 'rounded_24_hour', 'type', p_type, 'days', days, 'spaces', p_spaces,
    'daily', daily::text, 'parking', parking::text, 'discountId', tier.id,
    'minDays', tier.min_days, 'maxDays', tier.max_days, 'percentage', coalesce(tier.percentage, 0)::text,
    'discount', discount::text, 'departure', case when p_departure then departure::text end,
    'returning', case when p_return then v_returning::text end, 'total', total::text);
end;
$$;

-- Keep the existing pricing, capacity, and idempotency entry points behind these wrappers.
alter function public.submit_guest_booking(uuid, jsonb, text, text) rename to submit_priced_guest_booking;
alter function public.submit_priced_guest_booking(uuid, jsonb, text, text) set schema booking_private;
revoke all on function booking_private.submit_priced_guest_booking(uuid, jsonb, text, text)
  from public, anon, authenticated, service_role;

create function public.submit_guest_booking(p_key uuid, p_data jsonb, p_rate_key text, p_phone_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_phone text := p_data->>'phone';
  v_secondary text := p_data->>'secondaryPhone';
  v_result jsonb;
  v_existing boolean;
begin
  if v_phone is null or v_phone !~ '^\+[1-9][0-9]{1,14}$' or
    (v_secondary is not null and (v_secondary !~ '^\+[1-9][0-9]{1,14}$' or v_secondary = v_phone)) then
    raise exception 'Invalid booking contact numbers' using errcode = 'PH001';
  end if;

  -- Omit the optional field when empty so old submissions can still be replayed.
  perform pg_advisory_xact_lock(hashtextextended(p_key::text, 1));
  select exists(select 1 from public.bookings where submission_key = p_key) into v_existing;
  v_result := booking_private.submit_priced_guest_booking(p_key,
    case when v_secondary is null then p_data - 'secondaryPhone' else p_data end, p_rate_key, p_phone_key);
  if not v_existing and v_result->>'status' = 'ok' and v_secondary is not null then
    update public.bookings set secondary_phone = v_secondary
    where submission_key = p_key and secondary_phone is distinct from v_secondary;
  end if;
  return v_result;
end;
$$;

alter function public.admin_save_booking(uuid, timestamptz, jsonb) rename to save_priced_admin_booking;
alter function public.save_priced_admin_booking(uuid, timestamptz, jsonb) set schema booking_private;
revoke all on function booking_private.save_priced_admin_booking(uuid, timestamptz, jsonb)
  from public, anon, authenticated, service_role;

create function public.admin_save_booking(p_id uuid, p_version timestamptz, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_previous_phone text;
  v_phone text := p_data->>'phone';
  v_secondary text := p_data->>'secondaryPhone';
  v_id uuid;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_id is not null then
    select btrim(coalesce(b.guest_phone, p.phone)),
      case when p_data ? 'secondaryPhone' then v_secondary else b.secondary_phone end
      into v_previous_phone, v_secondary
    from public.bookings b left join public.user_profiles p on p.id = b.customer_profile_id
    where b.id = p_id for update of b;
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
  return v_id;
end;
$$;

revoke all on function public.submit_guest_booking(uuid, jsonb, text, text),
  public.admin_save_booking(uuid, timestamptz, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.submit_guest_booking(uuid, jsonb, text, text) to service_role;
grant execute on function public.admin_save_booking(uuid, timestamptz, jsonb) to authenticated;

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
