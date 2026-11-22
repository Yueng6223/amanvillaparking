-- Retire the legacy reader so drivers only receive the portal projection.
revoke execute on function public.assigned_driver_jobs() from authenticated;

create function booking_private.portal_trip_overdue(
  a public.shuttle_assignments, j public.shuttle_jobs, p_day_start timestamptz
)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(a.released_at is null and a.expected_end_at <= p_day_start
    and j.status = 'in_transit' and a.driver_progress in ('on_the_way','arrived','passenger_picked_up'), false);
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

create or replace function booking_private.lock_driver_assignment(p_assignment uuid)
returns public.shuttle_assignments language plpgsql set search_path = '' as $$
declare
  v_driver uuid := booking_private.portal_driver();
  v_booking public.bookings;
  v_job public.shuttle_jobs;
  v_assignment public.shuttle_assignments;
  v_booking_id uuid;
  v_job_id uuid;
  v_today date := (statement_timestamp() at time zone 'Asia/Kuala_Lumpur')::date;
begin
  if v_driver is null then raise exception 'Active driver access required' using errcode = '42501'; end if;
  select j.booking_id, j.id into v_booking_id, v_job_id
  from public.shuttle_assignments a join public.shuttle_jobs j on j.id = a.job_id
  where a.id = p_assignment and a.driver_id = v_driver;
  if not found then raise exception 'Assignment not available' using errcode = '42501'; end if;
  select * into v_booking from public.bookings where id = v_booking_id for update;
  select * into v_job from public.shuttle_jobs where id = v_job_id for update;
  select * into v_assignment from public.shuttle_assignments where id = p_assignment and driver_id = v_driver for update;
  if not found then raise exception 'Assignment changed' using errcode = 'DP001'; end if;
  if v_assignment.released_at is not null or v_job.status = 'cancelled' or v_booking.status = 'cancelled' then
    raise exception 'Assignment changed' using errcode = 'DP001';
  end if;
  if v_assignment.scheduled_pickup_at is null or v_assignment.expected_end_at is null
    or v_assignment.scheduled_pickup_at >= ((v_today + 7)::timestamp at time zone 'Asia/Kuala_Lumpur')
    or (v_assignment.expected_end_at <= (v_today::timestamp at time zone 'Asia/Kuala_Lumpur')
      and not booking_private.portal_trip_overdue(v_assignment, v_job, v_today::timestamp at time zone 'Asia/Kuala_Lumpur')) then
    raise exception 'Assignment outside the driver schedule window' using errcode = 'DP001';
  end if;

  perform booking_private.resource_lock('driver', v_driver);
  if v_assignment.vehicle_id is not null then perform booking_private.resource_lock('vehicle', v_assignment.vehicle_id); end if;
  if booking_private.portal_driver() is distinct from v_driver then
    raise exception 'Active driver access required' using errcode = '42501';
  end if;
  if booking_private.portal_assignment_state(v_assignment, v_job, v_booking) = 'unavailable' then
    raise exception 'Assignment unavailable' using errcode = 'DP001';
  end if;
  return v_assignment;
end;
$$;
