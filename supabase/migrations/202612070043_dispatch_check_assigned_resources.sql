begin;

-- Dispatch saves validate the selected resources and this trip's load.
-- Unassigned commitments are reviewed separately from concrete assignments.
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
  if v_count > 100 or exists (select 1 from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid)
    where x.vehicle_id is null)
    or (select count(distinct x.driver_id) <> count(x.driver_id) or count(distinct x.vehicle_id) <> v_count
      from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid)) then
    raise exception 'Each driver and vehicle can appear only once, in a complete pair' using errcode = 'DS001';
  end if;

  perform booking_private.lock_vehicle_booking();
  select booking_id into v_booking_id from public.shuttle_jobs where id = p_job;
  select * into v_booking from public.bookings where id = v_booking_id for update;
  select * into v_job from public.shuttle_jobs where id = p_job and booking_id = v_booking.id for update;
  if not found then raise exception 'Shuttle job not found' using errcode = 'DS002'; end if;
  if v_job.updated_at is distinct from p_version then raise exception 'Job changed, reload before assigning' using errcode = 'DS003'; end if;
  if v_job.status not in ('draft', 'scheduled') or v_booking.status in ('cancelled', 'completed', 'no_show') then
    raise exception 'This shuttle job cannot be edited' using errcode = 'DS001';
  end if;

  if booking_private.dispatch_is_past(v_job, v_booking) then
    raise exception 'This trip is in the past and no longer needs dispatch' using errcode = 'DS006';
  end if;

  select pickup_at, end_at into v_start, v_end from booking_private.dispatch_interval(v_job);
  if v_start is null or v_end is null or not isfinite(v_start) or not isfinite(v_end) or v_start >= v_end then
    raise exception 'A requested pickup and managed route are required' using errcode = 'RT004';
  end if;

  -- Lock all old and new resources in a consistent order before reading availability.
  for v_resource in
    select a.driver_id from public.shuttle_assignments a where a.job_id = p_job and a.released_at is null and a.driver_id is not null
    union select x.driver_id from jsonb_to_recordset(p_pairs) x(driver_id uuid) where x.driver_id is not null
    order by 1
  loop perform booking_private.resource_lock('driver', v_resource); end loop;
  for v_resource in
    select a.vehicle_id from public.shuttle_assignments a where a.job_id = p_job and a.released_at is null and a.vehicle_id is not null
    union select x.vehicle_id from jsonb_to_recordset(p_pairs) x(vehicle_id uuid)
    order by 1
  loop perform booking_private.resource_lock('vehicle', v_resource); end loop;

  for v_pair in select * from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid) loop
    if v_pair.driver_id is not null then
      v_issue := booking_private.resource_issue('driver', v_pair.driver_id, v_start, v_end, p_job);
    if v_issue is not null then
      raise exception 'Driver scheduling conflict' using errcode = 'DS004', detail = 'driver:' || v_issue;
    end if;
    end if;
    v_issue := booking_private.resource_issue('vehicle', v_pair.vehicle_id, v_start, v_end, p_job);
    if v_issue is not null then
      raise exception 'Vehicle scheduling conflict' using errcode = 'DS004', detail = 'vehicle:' || v_issue;
    end if;
  end loop;
  if exists (select 1 from jsonb_to_recordset(p_pairs) x(vehicle_id uuid, profile_id uuid)
    where not exists (select 1 from public.shuttle_vehicle_capacity_profiles p where p.vehicle_id = x.vehicle_id and p.is_active
      and (p.id = x.profile_id or (x.profile_id is null and p.name = 'Standard')))) then
    raise exception 'Choose an active capacity profile for each vehicle' using errcode = 'DS001';
  end if;
  select coalesce(sum(p.passenger_capacity), 0), coalesce(sum(p.large_suitcase_capacity), 0),
    coalesce(sum(p.small_suitcase_capacity), 0) into v_seats, v_luggage, v_small_luggage
  from jsonb_to_recordset(p_pairs) x(vehicle_id uuid, profile_id uuid)
  join public.shuttle_vehicle_capacity_profiles p on p.vehicle_id = x.vehicle_id
    and (p.id = x.profile_id or (x.profile_id is null and p.name = 'Standard'));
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
    select 1 from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid)
    where x.driver_id is not distinct from a.driver_id and x.vehicle_id = a.vehicle_id
      and x.profile_id is not distinct from a.capacity_profile_id
  ));
  update public.shuttle_jobs set scheduled_pickup_at = v_start, expected_end_at = v_end,
    status = 'scheduled', assignment_conflict = null where id = p_job;
  insert into public.shuttle_assignments (job_id, driver_id, vehicle_id, capacity_profile_id)
  select p_job, x.driver_id, x.vehicle_id, x.profile_id from jsonb_to_recordset(p_pairs) x(driver_id uuid, vehicle_id uuid, profile_id uuid)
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

commit;
