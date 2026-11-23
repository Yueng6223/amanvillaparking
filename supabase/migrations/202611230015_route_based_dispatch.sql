-- Existing jobs and assignments keep their stored intervals. No data backfill is needed.
create function booking_private.dispatch_interval(p_job public.shuttle_jobs)
returns table (pickup_at timestamptz, end_at timestamptz)
language sql stable set search_path = '' as $$
  select
    case when p_job.route_id is not null then p_job.requested_pickup_at else p_job.scheduled_pickup_at end,
    case when p_job.route_id is not null then p_job.requested_pickup_at
      + make_interval(mins => p_job.route_duration_minutes + p_job.route_buffer_minutes)
      else p_job.expected_end_at end;
$$;

create or replace function booking_private.guard_shuttle_route_snapshot()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.route_id is null then return new; end if;
  if (old.route_id, old.route_duration_minutes, old.route_buffer_minutes, old.pickup_location, old.destination)
    is distinct from (new.route_id, new.route_duration_minutes, new.route_buffer_minutes, new.pickup_location, new.destination) then
    raise exception 'Managed shuttle route cannot be changed on this job' using errcode = 'RT002';
  end if;
  if (new.scheduled_pickup_at, new.expected_end_at) is distinct from (old.scheduled_pickup_at, old.expected_end_at)
    and new.scheduled_pickup_at is not null and new.expected_end_at <
      new.scheduled_pickup_at + make_interval(mins => new.route_duration_minutes + new.route_buffer_minutes) then
    raise exception 'Scheduled interval is shorter than the route and buffer' using errcode = 'RT003';
  end if;
  return new;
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

drop function public.admin_save_dispatch(uuid, timestamptz, timestamptz, timestamptz, jsonb, text);


create function public.admin_save_dispatch(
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
      'assigned_suitcase_capacity', v_luggage, 'requested_passengers', v_passengers, 'requested_large_suitcases', v_suitcases
    ));
  end if;
end;
$$;

create or replace function public.admin_dispatch_job(p_job uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_start timestamptz;
  v_end timestamptz;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  select i.pickup_at, i.end_at into v_start, v_end
  from public.shuttle_jobs j cross join lateral booking_private.dispatch_interval(j) i where j.id = p_job;
  return booking_private.dispatch_entry(p_job) || jsonb_build_object(
    'dispatch_start', v_start, 'dispatch_end', v_end,
    'issues', coalesce((
    select jsonb_agg(to_jsonb(report) order by created_at desc, id)
    from (
      select i.id, i.kind, i.description, i.created_at, d.full_name as driver
      from public.shuttle_issues i join public.shuttle_assignments a on a.id = i.assignment_id
      left join public.drivers d on d.id = a.driver_id where a.job_id = p_job
      order by i.created_at desc, i.id limit 30
    ) report
  ), '[]'::jsonb));
end;
$$;

revoke all on function public.admin_save_dispatch(uuid, timestamptz, jsonb, text) from public, anon, authenticated;
grant execute on function public.admin_save_dispatch(uuid, timestamptz, jsonb, text) to authenticated;
