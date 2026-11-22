-- Dispatch saves complete driver/vehicle pairs. Existing unpaired rows remain
-- readable so an administrator can replace them without losing history.
drop policy "admins manage assignments" on public.shuttle_assignments;
create policy "admins read assignments" on public.shuttle_assignments for select to authenticated using (public.is_admin());
revoke execute on function public.assign_shuttle_resource(uuid, uuid, uuid) from authenticated;

create function booking_private.dispatch_staffing(p_job uuid, p_passengers integer, p_suitcases integer)
returns table (pair_count bigint, assignment_count bigint, seats bigint, luggage bigint, conflicts boolean, fully_staffed boolean)
language sql stable set search_path = '' as $$
  with assigned as (
    select a.driver_id is not null and v.id is not null as paired,
      v.passenger_capacity, v.large_suitcase_capacity,
      booking_private.resource_assignment_issue('driver', a.driver_id, a) is not null
        or booking_private.resource_assignment_issue('vehicle', a.vehicle_id, a) is not null as conflict
    from public.shuttle_assignments a left join public.shuttle_vehicles v on v.id = a.vehicle_id
    where a.job_id = p_job and a.released_at is null
  ), counts as (
    select count(*) filter (where paired) as pairs, count(*) as assignments,
      coalesce(sum(passenger_capacity) filter (where paired), 0) as seats,
      coalesce(sum(large_suitcase_capacity) filter (where paired), 0) as luggage,
      coalesce(bool_or(conflict), false) as conflicts
    from assigned
  )
  select pairs, assignments, seats, luggage, conflicts,
    assignments > 0 and pairs = assignments and not conflicts and seats >= p_passengers and luggage >= p_suitcases
  from counts;
$$;

create or replace function booking_private.job_staffing(p_job uuid, p_passengers integer, p_suitcases integer)
returns text language sql stable set search_path = '' as $$
  select case when assignment_count = 0 then 'unassigned' when fully_staffed then 'full' else 'partial' end
  from booking_private.dispatch_staffing(p_job, greatest(1, p_passengers), greatest(0, p_suitcases));
$$;

create function public.admin_save_dispatch(
  p_job uuid, p_version timestamptz, p_start timestamptz, p_end timestamptz, p_pairs jsonb, p_override text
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
  v_passengers integer;
  v_suitcases integer;
  v_issue text;
  v_reason text;
  v_move boolean;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end) or p_start >= p_end
    or jsonb_typeof(p_pairs) is distinct from 'array' then
    raise exception 'Enter complete scheduled times and driver/vehicle pairs' using errcode = 'DS001';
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
    v_issue := booking_private.resource_issue('driver', v_pair.driver_id, p_start, p_end, p_job);
    if v_issue is not null then
      raise exception 'Driver scheduling conflict' using errcode = 'DS004', detail = 'driver:' || v_issue;
    end if;
    v_issue := booking_private.resource_issue('vehicle', v_pair.vehicle_id, p_start, p_end, p_job);
    if v_issue is not null then
      raise exception 'Vehicle scheduling conflict' using errcode = 'DS004', detail = 'vehicle:' || v_issue;
    end if;
  end loop;
  select coalesce(sum(v.passenger_capacity), 0), coalesce(sum(v.large_suitcase_capacity), 0) into v_seats, v_luggage
  from jsonb_to_recordset(p_pairs) x(vehicle_id uuid) join public.shuttle_vehicles v on v.id = x.vehicle_id;
  v_passengers := coalesce(v_job.requested_passengers, v_booking.passenger_count);
  v_suitcases := coalesce(v_job.requested_large_suitcases, v_booking.large_suitcase_count);
  if v_count > 0 and (v_seats < v_passengers or v_luggage < v_suitcases) then
    v_reason := nullif(btrim(p_override), '');
    if coalesce(length(v_reason), 0) not between 1 and 500 then
      raise exception 'Capacity warning requires an override reason' using errcode = 'DS005';
    end if;
  end if;

  v_move := v_job.scheduled_pickup_at is distinct from p_start or v_job.expected_end_at is distinct from p_end;
  update public.shuttle_assignments a set released_at = now()
  where a.job_id = p_job and a.released_at is null and (v_move or not exists (
    select 1 from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid)
    where x.driver_id = a.driver_id and x.vehicle_id = a.vehicle_id
  ));
  update public.shuttle_jobs set scheduled_pickup_at = p_start, expected_end_at = p_end,
    status = 'scheduled', assignment_conflict = null where id = p_job;
  insert into public.shuttle_assignments (job_id, driver_id, vehicle_id)
  select p_job, x.driver_id, x.vehicle_id from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid)
  where not exists (select 1 from public.shuttle_assignments a where a.job_id = p_job and a.released_at is null
    and a.driver_id = x.driver_id and a.vehicle_id = x.vehicle_id);

  if v_reason is not null then
    insert into public.audit_logs (actor_profile_id, booking_id, table_name, record_id, action, new_data)
    values (auth.uid(), v_booking.id, 'shuttle_jobs', p_job::text, 'update', jsonb_build_object(
      'capacity_override_reason', v_reason, 'assigned_passenger_capacity', v_seats,
      'assigned_suitcase_capacity', v_luggage, 'requested_passengers', v_passengers, 'requested_large_suitcases', v_suitcases
    ));
  end if;
end;
$$;

drop policy "admins manage shuttle jobs" on public.shuttle_jobs;
create policy "admins read shuttle jobs" on public.shuttle_jobs for select to authenticated using (public.is_admin());

create function booking_private.dispatch_entry(p_job uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', j.id, 'version', j.updated_at, 'kind', j.job_type, 'status', j.status,
    'booking_id', b.id, 'reference', b.reference, 'customer', coalesce(b.guest_name, p.full_name),
    'pickup_location', j.pickup_location, 'destination', j.destination,
    'requested_pickup_at', j.requested_pickup_at, 'scheduled_pickup_at', j.scheduled_pickup_at,
    'expected_end_at', j.expected_end_at, 'flight', j.flight_number, 'notes', j.notes,
    'passengers', coalesce(j.requested_passengers, b.passenger_count),
    'suitcases', coalesce(j.requested_large_suitcases, b.large_suitcase_count),
    'assignment_count', s.assignment_count, 'pair_count', s.pair_count,
    'seats', s.seats, 'luggage', s.luggage, 'fully_staffed', s.fully_staffed and j.assignment_conflict is null,
    'conflicts', s.conflicts or j.assignment_conflict is not null, 'assignment_conflict', j.assignment_conflict,
    'editable', j.status in ('draft', 'scheduled') and b.status not in ('cancelled', 'completed', 'no_show'),
    'pairs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'driver_id', a.driver_id, 'driver_name', d.full_name,
        'vehicle_id', a.vehicle_id, 'vehicle_name', v.name, 'plate', v.registration_number,
        'seats', v.passenger_capacity, 'luggage', v.large_suitcase_capacity,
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

create function public.admin_dispatch_job(p_job uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return booking_private.dispatch_entry(p_job);
end;
$$;

create function public.admin_dispatch_board(p_from date, p_to date, p_filter text, p_page integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_start timestamptz; v_end timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_from > p_to
    or (p_filter is not null and p_filter not in ('assigned', 'unassigned', 'partial', 'full', 'conflicts')) then
    raise exception 'Invalid dispatch filters' using errcode = 'DS001';
  end if;
  v_start := p_from::timestamp at time zone 'Asia/Kuala_Lumpur';
  v_end := (p_to + 1)::timestamp at time zone 'Asia/Kuala_Lumpur';
  return (
    with candidates as (
      select j.id, j.assignment_conflict,
        coalesce(j.scheduled_pickup_at, j.requested_pickup_at,
          case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) as sort_at,
        coalesce(j.requested_passengers, b.passenger_count) as passengers,
        coalesce(j.requested_large_suitcases, b.large_suitcase_count) as suitcases
      from public.shuttle_jobs j join public.bookings b on b.id = j.booking_id
      where (j.scheduled_pickup_at < v_end and j.expected_end_at > v_start)
        or (j.scheduled_pickup_at is null and
          coalesce(j.requested_pickup_at, case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) >= v_start
          and coalesce(j.requested_pickup_at, case when j.job_type = 'departure' then b.parking_start_at else b.parking_end_at end, j.created_at) < v_end)
    ), matching as (
      select c.id, c.sort_at from candidates c
      where p_filter is null or exists (
        select 1 from booking_private.dispatch_staffing(c.id, c.passengers, c.suitcases) s
        where case p_filter
          when 'assigned' then s.assignment_count > 0
          when 'unassigned' then s.assignment_count = 0
          when 'partial' then s.assignment_count > 0 and (not s.fully_staffed or c.assignment_conflict is not null)
          when 'full' then s.fully_staffed and c.assignment_conflict is null
          when 'conflicts' then s.conflicts or c.assignment_conflict is not null
          else false end
      )
    ), page as (
      select * from matching order by sort_at, id limit 40
      offset ((greatest(1, least(1000000, coalesce(p_page, 1))) - 1) * 40)
    )
    select jsonb_build_object('total', (select count(*) from matching),
      'jobs', coalesce((select jsonb_agg(booking_private.dispatch_entry(page.id) order by sort_at, id) from page), '[]'::jsonb))
  );
end;
$$;

revoke all on function public.admin_save_dispatch(uuid, timestamptz, timestamptz, timestamptz, jsonb, text),
  public.admin_dispatch_job(uuid), public.admin_dispatch_board(date, date, text, integer) from public, anon, authenticated;
grant execute on function public.admin_save_dispatch(uuid, timestamptz, timestamptz, timestamptz, jsonb, text),
  public.admin_dispatch_job(uuid), public.admin_dispatch_board(date, date, text, integer) to authenticated;
