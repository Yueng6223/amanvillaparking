alter table public.drivers alter column profile_id drop not null;
alter table public.drivers add column full_name text, add column phone text;
update public.drivers d set full_name = p.full_name, phone = p.phone
from public.user_profiles p where p.id = d.profile_id;
alter table public.drivers alter column full_name set not null;

alter table public.shuttle_vehicles add column name text, add column vehicle_type text not null default 'Unspecified';
update public.shuttle_vehicles set name = concat_ws(' ', make, model);
alter table public.shuttle_vehicles alter column name set not null,
  alter column make drop not null, alter column model drop not null;

alter table public.driver_unavailability add column cancelled_at timestamptz;
alter table public.driver_unavailability drop constraint driver_unavailability_no_overlap,
  add constraint driver_unavailability_no_overlap exclude using gist (
    driver_id with =, tstzrange(unavailable_start_at, unavailable_end_at, '[)') with &&
  ) where (cancelled_at is null);

create table public.vehicle_unavailability (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null references public.shuttle_vehicles(id) on delete restrict,
  unavailable_start_at timestamptz not null,
  unavailable_end_at timestamptz not null,
  reason text not null,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (unavailable_start_at < unavailable_end_at),
  exclude using gist (vehicle_id with =, tstzrange(unavailable_start_at, unavailable_end_at, '[)') with &&)
    where (cancelled_at is null)
);
create index vehicle_unavailability_vehicle_idx on public.vehicle_unavailability(vehicle_id, unavailable_start_at);
create trigger vehicle_unavailability_updated_at before update on public.vehicle_unavailability
  for each row execute function public.set_updated_at();
alter table public.vehicle_unavailability enable row level security;
grant select on public.vehicle_unavailability to authenticated;
create policy "admins read vehicle unavailability" on public.vehicle_unavailability for select to authenticated using (public.is_admin());

drop policy "admins manage drivers" on public.drivers;
drop policy "admins manage vehicles" on public.shuttle_vehicles;
drop policy "admins manage working hours" on public.driver_working_hours;
drop policy "admins manage unavailability" on public.driver_unavailability;
create policy "admins read drivers" on public.drivers for select to authenticated using (public.is_admin());
create policy "admins read vehicles" on public.shuttle_vehicles for select to authenticated using (public.is_admin());
create policy "admins read working hours" on public.driver_working_hours for select to authenticated using (public.is_admin());
create policy "admins read driver unavailability" on public.driver_unavailability for select to authenticated using (public.is_admin());

create function booking_private.resource_lock(p_kind text, p_id uuid)
returns void language sql set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended(p_kind || ':' || p_id::text, 0));
$$;

create function booking_private.driver_working(p_driver uuid, p_start timestamptz, p_end timestamptz)
returns boolean language sql stable set search_path = '' as $$
  with days as (
    select (p_start at time zone 'Asia/Kuala_Lumpur')::date + day_offset as day
    from generate_series(-1, (p_end at time zone 'Asia/Kuala_Lumpur')::date
      - (p_start at time zone 'Asia/Kuala_Lumpur')::date) day_offset
  ), shifts as (
    select tstzrange(
      (d.day + w.start_time) at time zone 'Asia/Kuala_Lumpur',
      (d.day + w.end_time + case when w.end_time < w.start_time then interval '1 day' else interval '0' end)
        at time zone 'Asia/Kuala_Lumpur', '[)') as hours
    from days d join public.driver_working_hours w on w.day_of_week = extract(dow from d.day)
    where w.driver_id = p_driver and w.is_active
      and (w.effective_from is null or w.effective_from <= d.day)
      and (w.effective_to is null or w.effective_to >= d.day)
  )
  select coalesce(range_agg(hours) @> tstzrange(p_start, p_end, '[)'), false) from shifts;
$$;

create function booking_private.resource_issue(
  p_kind text, p_id uuid, p_start timestamptz, p_end timestamptz, p_exclude_job uuid
)
returns text language plpgsql stable set search_path = '' as $$
begin
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end) or p_start >= p_end then
    return 'invalid_interval';
  end if;
  if p_kind = 'driver' then
    if not exists (select 1 from public.drivers d left join public.user_profiles p on p.id = d.profile_id
      where d.id = p_id and d.is_active and (d.profile_id is null or (p.is_active and p.role = 'driver'))) then return 'inactive'; end if;
    if exists (select 1 from public.driver_unavailability u where u.driver_id = p_id and u.cancelled_at is null
      and u.unavailable_start_at < p_end and u.unavailable_end_at > p_start) then return 'unavailable'; end if;
    if not booking_private.driver_working(p_id, p_start, p_end) then return 'working_hours'; end if;
    if exists (select 1 from public.shuttle_assignments a where a.driver_id = p_id and a.released_at is null
      and a.job_id is distinct from p_exclude_job and a.job_period && tstzrange(p_start, p_end, '[)')) then return 'assigned'; end if;
  elsif p_kind = 'vehicle' then
    if not exists (select 1 from public.shuttle_vehicles v where v.id = p_id and v.is_active) then return 'inactive'; end if;
    if exists (select 1 from public.vehicle_unavailability u where u.vehicle_id = p_id and u.cancelled_at is null
      and u.unavailable_start_at < p_end and u.unavailable_end_at > p_start) then return 'unavailable'; end if;
    if exists (select 1 from public.shuttle_assignments a where a.vehicle_id = p_id and a.released_at is null
      and a.job_id is distinct from p_exclude_job and a.job_period && tstzrange(p_start, p_end, '[)')) then return 'assigned'; end if;
  else
    return 'inactive';
  end if;
  return null;
end;
$$;

create or replace function public.validate_assignment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_job public.shuttle_jobs;
  v_issue text;
begin
  if new.released_at is not null then return new; end if;
  select * into v_job from public.shuttle_jobs where id = new.job_id for share;
  if v_job.status in ('cancelled', 'completed') then raise exception 'Cannot assign a closed shuttle job'; end if;
  if v_job.scheduled_pickup_at is null or v_job.expected_end_at is null then raise exception 'Assignment requires a valid shuttle job schedule'; end if;
  new.scheduled_pickup_at := v_job.scheduled_pickup_at;
  new.expected_end_at := v_job.expected_end_at;

  -- Resource edits take the same locks. Exclusion constraints remain the final overlap guard.
  if new.driver_id is not null then perform booking_private.resource_lock('driver', new.driver_id); end if;
  if new.vehicle_id is not null then perform booking_private.resource_lock('vehicle', new.vehicle_id); end if;
  if new.driver_id is not null then
    v_issue := booking_private.resource_issue('driver', new.driver_id, new.scheduled_pickup_at, new.expected_end_at, new.job_id);
    if v_issue is not null then raise exception 'Driver assignment conflict: %', v_issue; end if;
  end if;
  if new.vehicle_id is not null then
    v_issue := booking_private.resource_issue('vehicle', new.vehicle_id, new.scheduled_pickup_at, new.expected_end_at, new.job_id);
    if v_issue is not null then raise exception 'Vehicle assignment conflict: %', v_issue; end if;
  end if;
  return new;
end;
$$;

create or replace function public.assign_shuttle_resource(
  p_job_id uuid, p_driver_id uuid default null, p_vehicle_id uuid default null
)
returns public.shuttle_assignments language plpgsql security invoker set search_path = '' as $$
declare v_assignment public.shuttle_assignments;
begin
  if not public.is_admin() then raise exception 'Only admins may assign shuttle resources' using errcode = '42501'; end if;
  if p_driver_id is null and p_vehicle_id is null then raise exception 'A driver or vehicle is required'; end if;
  perform 1 from public.shuttle_jobs where id = p_job_id for update;
  if not found then raise exception 'Shuttle job not found'; end if;
  insert into public.shuttle_assignments(job_id, driver_id, vehicle_id)
  values (p_job_id, p_driver_id, p_vehicle_id) returning * into v_assignment;
  return v_assignment;
end;
$$;

create function booking_private.resource_assignment_issue(p_kind text, p_id uuid, p_assignment public.shuttle_assignments)
returns text language sql stable set search_path = '' as $$
  select case when p_id is not null and p_assignment.released_at is null and p_assignment.expected_end_at > now()
    then booking_private.resource_issue(p_kind, p_id, p_assignment.scheduled_pickup_at,
      p_assignment.expected_end_at, p_assignment.job_id) end;
$$;

create or replace function booking_private.job_staffing(p_job uuid, p_passengers integer, p_suitcases integer)
returns text language sql stable set search_path = '' as $$
  with resources as (
    select a.driver_id, v.id as vehicle_id, v.passenger_capacity, v.large_suitcase_capacity,
      booking_private.resource_assignment_issue('driver', a.driver_id, a) as driver_issue,
      booking_private.resource_assignment_issue('vehicle', a.vehicle_id, a) as vehicle_issue
    from public.shuttle_assignments a left join public.shuttle_vehicles v on v.id = a.vehicle_id
    where a.job_id = p_job and a.released_at is null
  )
  select case when count(*) = 0 then 'unassigned'
    when bool_or(driver_issue is not null or vehicle_issue is not null)
      or count(driver_id) < greatest(1, count(vehicle_id))
      or coalesce(sum(passenger_capacity), 0) < greatest(1, p_passengers)
      or coalesce(sum(large_suitcase_capacity), 0) < greatest(0, p_suitcases) then 'partial'
    else 'full' end
  from resources;
$$;

-- Preserve compatibility with existing seeds and the original invite provisioning RPC.
create function booking_private.fill_resource_display_fields()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'drivers' and to_jsonb(new)->>'full_name' is null then
    select p.full_name, p.phone into new.full_name, new.phone from public.user_profiles p where p.id = new.profile_id;
  elsif tg_table_name = 'shuttle_vehicles' and to_jsonb(new)->>'name' is null then
    new.name := nullif(concat_ws(' ', new.make, new.model), '');
  end if;
  return new;
end;
$$;
create trigger populate_driver_name before insert on public.drivers
  for each row execute function booking_private.fill_resource_display_fields();
create trigger populate_vehicle_name before insert on public.shuttle_vehicles
  for each row execute function booking_private.fill_resource_display_fields();

create or replace function public.provision_invited_driver(
  p_user_id uuid, p_email text, p_full_name text, p_licence_number text
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Only active admins may provision drivers' using errcode = '42501'; end if;
  insert into public.user_profiles (id, email, full_name, role)
  values (p_user_id, lower(btrim(p_email)), btrim(p_full_name), 'driver');
  insert into public.drivers (profile_id, licence_number, full_name)
  values (p_user_id, upper(btrim(p_licence_number)), btrim(p_full_name));
end;
$$;

create function public.admin_save_driver(p_id uuid, p_name text, p_phone text, p_licence text, p_active boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_driver public.drivers;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if coalesce(length(btrim(p_name)), 0) not between 2 and 120
    or coalesce(length(btrim(p_licence)), 0) not between 1 and 60
    or (nullif(btrim(p_phone), '') is not null and (p_phone !~ '^[+0-9() .-]{6,30}$'
      or length(regexp_replace(p_phone, '[^0-9]', '', 'g')) < 6))
    or p_active is null then raise exception 'Invalid driver details' using errcode = 'RS001'; end if;
  if p_id is null then
    insert into public.drivers (full_name, phone, licence_number, is_active)
    values (btrim(p_name), nullif(btrim(p_phone), ''), upper(btrim(p_licence)), p_active)
    returning id into p_id;
  else
    perform booking_private.resource_lock('driver', p_id);
    update public.drivers set full_name = btrim(p_name), phone = nullif(btrim(p_phone), ''),
      licence_number = upper(btrim(p_licence)), is_active = p_active where id = p_id returning * into v_driver;
    if not found then raise exception 'Driver not found' using errcode = 'RS002'; end if;
    update public.user_profiles set full_name = v_driver.full_name, phone = v_driver.phone, is_active = p_active
    where id = v_driver.profile_id and role = 'driver';
  end if;
  return p_id;
end;
$$;

create function public.admin_link_driver_invite(p_driver uuid, p_user_id uuid, p_email text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_driver public.drivers;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  perform booking_private.resource_lock('driver', p_driver);
  select * into v_driver from public.drivers where id = p_driver;
  if not found then raise exception 'Driver not found' using errcode = 'RS002'; end if;
  if not v_driver.is_active or v_driver.profile_id is not null
    or not exists (select 1 from auth.users u where u.id = p_user_id and lower(u.email) = lower(btrim(p_email))) then
    raise exception 'Driver invitation cannot be linked' using errcode = 'RS001';
  end if;

  insert into public.user_profiles (id, email, full_name, phone, role)
  values (p_user_id, lower(btrim(p_email)), v_driver.full_name, v_driver.phone, 'driver');
  update public.drivers set profile_id = p_user_id where id = p_driver;
end;
$$;

create function public.admin_save_shuttle_vehicle(
  p_id uuid, p_name text, p_plate text, p_type text, p_passengers integer, p_suitcases integer, p_active boolean
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_plate text := upper(regexp_replace(btrim(p_plate), '[[:space:]-]', '', 'g'));
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if coalesce(length(btrim(p_name)), 0) not between 1 and 120
    or coalesce(length(btrim(p_type)), 0) not between 1 and 80
    or coalesce(v_plate, '') !~ '^[A-Z0-9]{2,20}$'
    or v_plate !~ '[A-Z]' or v_plate !~ '[0-9]'
    or coalesce(p_passengers, 0) not between 1 and 32767
    or coalesce(p_suitcases, -1) not between 0 and 32767 or p_active is null then
    raise exception 'Invalid vehicle details' using errcode = 'RS001';
  end if;
  if p_id is null then
    insert into public.shuttle_vehicles (name, registration_number, vehicle_type, passenger_capacity, large_suitcase_capacity, is_active)
    values (btrim(p_name), v_plate, btrim(p_type), p_passengers, p_suitcases, p_active) returning id into p_id;
  else
    perform booking_private.resource_lock('vehicle', p_id);
    update public.shuttle_vehicles set name = btrim(p_name), registration_number = v_plate, vehicle_type = btrim(p_type),
      passenger_capacity = p_passengers, large_suitcase_capacity = p_suitcases, is_active = p_active where id = p_id;
    if not found then raise exception 'Vehicle not found' using errcode = 'RS002'; end if;
  end if;
  return p_id;
end;
$$;

create function public.admin_save_driver_shift(
  p_driver uuid, p_id uuid, p_day integer, p_start time, p_end time, p_from date, p_to date, p_active boolean
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if coalesce(p_day, -1) not between 0 and 6 or p_start is null or p_end is null or p_start = p_end or p_start = time '24:00'
    or p_from > p_to or p_active is null then raise exception 'Invalid working hours' using errcode = 'RS001'; end if;
  perform booking_private.resource_lock('driver', p_driver);
  if not exists (select 1 from public.drivers where id = p_driver) then raise exception 'Driver not found' using errcode = 'RS002'; end if;
  if p_id is null then
    insert into public.driver_working_hours (driver_id, day_of_week, start_time, end_time, effective_from, effective_to, is_active)
    values (p_driver, p_day, p_start, p_end, p_from, p_to, p_active);
  else
    update public.driver_working_hours set day_of_week = p_day, start_time = p_start, end_time = p_end,
      effective_from = p_from, effective_to = p_to, is_active = p_active where id = p_id and driver_id = p_driver;
    if not found then raise exception 'Shift not found' using errcode = 'RS002'; end if;
  end if;
end;
$$;

create function public.admin_save_resource_block(
  p_kind text, p_resource uuid, p_id uuid, p_start timestamptz, p_end timestamptz, p_reason text, p_cancel boolean
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_cancel is null or p_kind is null or p_kind not in ('driver', 'vehicle')
    or (p_cancel and p_id is null)
    or (not p_cancel and (p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
      or p_start >= p_end or coalesce(length(btrim(p_reason)), 0) not between 1 and 500)) then
    raise exception 'Invalid unavailable period' using errcode = 'RS001';
  end if;
  perform booking_private.resource_lock(p_kind, p_resource);
  if p_kind = 'driver' then
    if p_id is null then
      insert into public.driver_unavailability(driver_id, unavailable_start_at, unavailable_end_at, reason)
      values (p_resource, p_start, p_end, btrim(p_reason));
    elsif p_cancel then
      update public.driver_unavailability set cancelled_at = now() where id = p_id and driver_id = p_resource and cancelled_at is null;
    else
      update public.driver_unavailability set unavailable_start_at = p_start, unavailable_end_at = p_end, reason = btrim(p_reason)
      where id = p_id and driver_id = p_resource and cancelled_at is null;
    end if;
  else
    if p_id is null then
      insert into public.vehicle_unavailability(vehicle_id, unavailable_start_at, unavailable_end_at, reason)
      values (p_resource, p_start, p_end, btrim(p_reason));
    elsif p_cancel then
      update public.vehicle_unavailability set cancelled_at = now() where id = p_id and vehicle_id = p_resource and cancelled_at is null;
    else
      update public.vehicle_unavailability set unavailable_start_at = p_start, unavailable_end_at = p_end, reason = btrim(p_reason)
      where id = p_id and vehicle_id = p_resource and cancelled_at is null;
    end if;
  end if;
  if not found then raise exception 'Unavailable period not found' using errcode = 'RS002'; end if;
end;
$$;

create function public.admin_dispatch_resources(
  p_start timestamptz, p_end timestamptz, p_exclude_job uuid default null,
  p_kind text default null, p_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end) or p_start >= p_end
    or (p_kind is not null and p_kind not in ('driver', 'vehicle')) then
    raise exception 'Enter a complete scheduled interval' using errcode = 'RS001';
  end if;
  return jsonb_build_object(
    'drivers', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.full_name, 'detail', d.licence_number,
        'issue', booking_private.resource_issue('driver', d.id, p_start, p_end, p_exclude_job))
        order by d.full_name, d.id)
      from public.drivers d where (p_kind is null or p_kind = 'driver') and (p_id is null or d.id = p_id)
    ), '[]'::jsonb),
    'vehicles', coalesce((
      select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'detail', v.registration_number,
        'passenger_capacity', v.passenger_capacity, 'large_suitcase_capacity', v.large_suitcase_capacity,
        'issue', booking_private.resource_issue('vehicle', v.id, p_start, p_end, p_exclude_job))
        order by v.name, v.id)
      from public.shuttle_vehicles v where (p_kind is null or p_kind = 'vehicle') and (p_id is null or v.id = p_id)
    ), '[]'::jsonb)
  );
end;
$$;

create function public.admin_resource_detail(p_kind text, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_resource jsonb; v_shifts jsonb; v_blocks jsonb;
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  if p_kind = 'driver' then
    select to_jsonb(d) || jsonb_build_object('email', p.email) into v_resource
    from public.drivers d left join public.user_profiles p on p.id = d.profile_id where d.id = p_id;
    select jsonb_agg(to_jsonb(w) order by w.day_of_week, w.start_time, w.id) into v_shifts
    from public.driver_working_hours w where w.driver_id = p_id;
    select jsonb_agg(to_jsonb(u) order by u.unavailable_start_at desc, u.id) into v_blocks
    from public.driver_unavailability u where u.driver_id = p_id;
  elsif p_kind = 'vehicle' then
    select to_jsonb(v) into v_resource from public.shuttle_vehicles v where v.id = p_id;
    select jsonb_agg(to_jsonb(u) order by u.unavailable_start_at desc, u.id) into v_blocks
    from public.vehicle_unavailability u where u.vehicle_id = p_id;
  else
    raise exception 'Invalid resource type' using errcode = 'RS001';
  end if;
  if v_resource is null then return null; end if;

  return (
    with jobs as (
      select a.id, j.id as job_id, j.status, j.pickup_location, j.destination, b.id as booking_id, b.reference,
        a.scheduled_pickup_at, a.expected_end_at, a.released_at,
        a.released_at is null and a.expected_end_at > now() and j.status not in ('completed', 'cancelled')
          and b.status <> 'cancelled' as upcoming,
        booking_private.resource_assignment_issue(p_kind, p_id, a) as issue
      from public.shuttle_assignments a join public.shuttle_jobs j on j.id = a.job_id
      join public.bookings b on b.id = j.booking_id
      where (p_kind = 'driver' and a.driver_id = p_id) or (p_kind = 'vehicle' and a.vehicle_id = p_id)
    ), history as (
      select * from jobs where upcoming is not true order by scheduled_pickup_at desc nulls last, id limit 100
    )
    select jsonb_build_object('resource', v_resource, 'shifts', coalesce(v_shifts, '[]'::jsonb),
      'blocks', coalesce(v_blocks, '[]'::jsonb),
      'upcoming', coalesce((select jsonb_agg(to_jsonb(jobs) order by scheduled_pickup_at, id) from jobs where upcoming), '[]'::jsonb),
      'history', coalesce((select jsonb_agg(to_jsonb(history) order by scheduled_pickup_at desc nulls last, id) from history), '[]'::jsonb))
  );
end;
$$;

revoke all on function public.admin_save_driver(uuid, text, text, text, boolean),
  public.admin_link_driver_invite(uuid, uuid, text),
  public.admin_save_shuttle_vehicle(uuid, text, text, text, integer, integer, boolean),
  public.admin_save_driver_shift(uuid, uuid, integer, time, time, date, date, boolean),
  public.admin_save_resource_block(text, uuid, uuid, timestamptz, timestamptz, text, boolean),
  public.admin_dispatch_resources(timestamptz, timestamptz, uuid, text, uuid),
  public.admin_resource_detail(text, uuid) from public, anon, authenticated;
grant execute on function public.admin_save_driver(uuid, text, text, text, boolean),
  public.admin_link_driver_invite(uuid, uuid, text),
  public.admin_save_shuttle_vehicle(uuid, text, text, text, integer, integer, boolean),
  public.admin_save_driver_shift(uuid, uuid, integer, time, time, date, date, boolean),
  public.admin_save_resource_block(text, uuid, uuid, timestamptz, timestamptz, text, boolean),
  public.admin_dispatch_resources(timestamptz, timestamptz, uuid, text, uuid),
  public.admin_resource_detail(text, uuid) to authenticated;
create or replace function public.assigned_driver_jobs()
returns table (
  id uuid,
  status public.shuttle_job_status,
  scheduled_pickup_at timestamptz,
  pickup_location text,
  destination text,
  customer_name text,
  customer_phone text
)
language sql stable security definer set search_path = '' as $$
  select j.id, j.status, j.scheduled_pickup_at, j.pickup_location, j.destination,
    coalesce(b.guest_name, p.full_name), coalesce(b.guest_phone, p.phone)
  from public.shuttle_assignments a
  join public.drivers d on d.id = a.driver_id
  join public.shuttle_jobs j on j.id = a.job_id
  join public.bookings b on b.id = j.booking_id
  left join public.user_profiles p on p.id = b.customer_profile_id
  where d.profile_id = auth.uid()
    and d.is_active and a.released_at is null
    and public.current_profile_role() = 'driver'
    and j.status in ('scheduled', 'in_transit')
    and b.status <> 'cancelled'
    and booking_private.resource_assignment_issue('driver', d.id, a) is null
  order by j.scheduled_pickup_at nulls last, j.id;
$$;






create or replace function public.admin_booking_detail(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admin access required' using errcode = '42501'; end if;
  return (
    select jsonb_build_object(
      'booking', (to_jsonb(b) - array['submission_key', 'submission_digest']) || jsonb_build_object(
        'customer_name', coalesce(b.guest_name, p.full_name),
        'customer_phone', coalesce(b.guest_phone, p.phone),
        'customer_email', case when b.guest_name is not null then b.guest_email else p.email end
      ),
      'staffing', booking_private.booking_staffing(b),
      'paymentStatus', booking_private.payment_status(b.id),
      'vehicles', coalesce((select jsonb_agg(to_jsonb(v) order by v.created_at, v.id)
        from public.booking_vehicles v where v.booking_id = b.id), '[]'::jsonb),
      'jobs', coalesce((select jsonb_agg(to_jsonb(j) || jsonb_build_object(
        'staffing', booking_private.job_staffing(j.id, coalesce(j.requested_passengers, b.passenger_count),
          coalesce(j.requested_large_suitcases, b.large_suitcase_count)),
        'assignments', coalesce((
          select jsonb_agg(to_jsonb(a) || jsonb_build_object(
            'driver_name', d.full_name, 'vehicle_plate', vehicle.registration_number,
            'driver_issue', booking_private.resource_assignment_issue('driver', a.driver_id, a),
            'vehicle_issue', booking_private.resource_assignment_issue('vehicle', a.vehicle_id, a)
          ) order by a.released_at nulls first, a.created_at, a.id)
          from public.shuttle_assignments a
          left join public.drivers d on d.id = a.driver_id
          left join public.shuttle_vehicles vehicle on vehicle.id = a.vehicle_id
          where a.job_id = j.id
        ), '[]'::jsonb)
      ) order by j.job_type) from public.shuttle_jobs j where j.booking_id = b.id), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(jsonb_build_object(
        'id', payment.id, 'amount', payment.amount, 'method', payment.method, 'status', payment.verification_status,
        'currency', payment.currency, 'created_at', payment.created_at
      ) order by payment.created_at desc) from public.payments payment where payment.booking_id = b.id), '[]'::jsonb),
      'history', coalesce((
        select jsonb_agg(to_jsonb(history) order by history.created_at desc, history.id)
        from (
          select log.id, log.table_name, log.action, log.created_at, log.old_data, log.new_data, actor.full_name as actor
          from public.audit_logs log left join public.user_profiles actor on actor.id = log.actor_profile_id
          where log.booking_id = b.id or (log.booking_id is null and log.table_name = 'bookings' and log.record_id = b.id::text)
          order by log.created_at desc, log.id limit 100
        ) history
      ), '[]'::jsonb)
    )
    from public.bookings b left join public.user_profiles p on p.id = b.customer_profile_id
    where b.id = p_id
  );
end;
$$;
