create or replace function public.current_profile_role()
returns public.user_role language sql stable security definer set search_path = public as $$
  select role from public.user_profiles where id = auth.uid();
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.current_profile_role() = 'admin', false);
$$;

create or replace function public.confirm_booking(p_booking_id uuid)
returns public.bookings
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_booking public.bookings;
  v_used integer;
  v_capacity integer;
  v_boundary timestamptz;
begin
  if not public.is_admin() then raise exception 'Only admins may confirm bookings'; end if;

  select * into v_booking from public.bookings where id = p_booking_id for update;
  if not found then raise exception 'Booking not found'; end if;
  if v_booking.status = 'cancelled' then raise exception 'Cancelled bookings cannot be confirmed'; end if;
  if v_booking.parking_type is null or v_booking.parking_start_at is null or v_booking.parking_end_at is null then
    raise exception 'Booking parking interval is incomplete';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_booking.parking_type::text, 0));

  for v_boundary in
    select p from (values (v_booking.parking_start_at)) b(p)
    union
    select effective_from from public.parking_capacity_rules
    where parking_type = v_booking.parking_type
      and effective_from > v_booking.parking_start_at
      and effective_from < v_booking.parking_end_at
  loop
    select r.capacity into v_capacity
    from public.parking_capacity_rules r
    where r.parking_type = v_booking.parking_type
      and r.effective_from <= v_boundary
      and (r.effective_to is null or r.effective_to > v_boundary)
    order by r.effective_from desc limit 1;

    if v_capacity is null then raise exception 'No parking capacity rule covers this interval'; end if;

    select count(*) into v_used
    from public.bookings b
    where b.status = 'confirmed'
      and b.id <> v_booking.id
      and b.parking_type = v_booking.parking_type
      and b.parking_start_at <= v_boundary
      and b.parking_end_at > v_boundary;

    if v_used >= v_capacity then raise exception 'Parking capacity exceeded for %', v_booking.parking_type; end if;
  end loop;

  update public.bookings set status = 'confirmed', updated_at = now()
  where id = p_booking_id returning * into v_booking;
  return v_booking;
end;
$$;

create or replace function public.assign_shuttle_resource(
  p_job_id uuid,
  p_driver_id uuid default null,
  p_vehicle_id uuid default null
)
returns public.shuttle_assignments
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_job public.shuttle_jobs;
  v_assignment public.shuttle_assignments;
  v_period tstzrange;
  v_pickup timestamptz;
  v_end timestamptz;
begin
  if not public.is_admin() then raise exception 'Only admins may assign shuttle resources'; end if;
  if p_driver_id is null and p_vehicle_id is null then raise exception 'A driver or vehicle is required'; end if;

  select * into v_job from public.shuttle_jobs where id = p_job_id for update;
  if not found then raise exception 'Shuttle job not found'; end if;
  v_pickup := v_job.scheduled_pickup_at;
  v_end := v_job.expected_end_at;
  if v_pickup is null or v_end is null or v_pickup >= v_end then raise exception 'Shuttle job has no valid schedule'; end if;
  v_period := tstzrange(v_pickup, v_end, '[)');

  perform pg_advisory_xact_lock(hashtextextended('job:' || p_job_id::text, 0));

  if p_driver_id is not null then
    if exists (select 1 from public.drivers d where d.id = p_driver_id and d.is_active) is false then
      raise exception 'Driver is inactive or does not exist';
    end if;
    if exists (
      select 1 from public.driver_unavailability u
      where u.driver_id = p_driver_id and u.unavailable_start_at < v_end and u.unavailable_end_at > v_pickup
    ) then raise exception 'Driver is unavailable during this trip'; end if;
  end if;

  if p_vehicle_id is not null then
    if exists (select 1 from public.shuttle_vehicles v where v.id = p_vehicle_id and v.is_active) is false then
      raise exception 'Vehicle is inactive or does not exist';
    end if;
  end if;

  insert into public.shuttle_assignments(job_id, driver_id, vehicle_id, scheduled_pickup_at, expected_end_at)
  values (p_job_id, p_driver_id, p_vehicle_id, v_pickup, v_end)
  returning * into v_assignment;
  return v_assignment;
end;
$$;

alter table public.user_profiles enable row level security;
alter table public.bookings enable row level security;
alter table public.booking_vehicles enable row level security;
alter table public.shuttle_jobs enable row level security;
alter table public.drivers enable row level security;
alter table public.shuttle_vehicles enable row level security;
alter table public.shuttle_assignments enable row level security;
alter table public.driver_working_hours enable row level security;
alter table public.driver_unavailability enable row level security;
alter table public.payments enable row level security;
alter table public.parking_capacity_rules enable row level security;
alter table public.audit_logs enable row level security;

create policy "admins manage profiles" on public.user_profiles for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "users read own profile" on public.user_profiles for select to authenticated using (id = auth.uid());

create policy "admins manage bookings" on public.bookings for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "customers read own bookings" on public.bookings for select to authenticated using (customer_profile_id = auth.uid());
create policy "customers insert own bookings" on public.bookings for insert to authenticated with check (customer_profile_id = auth.uid());

create policy "admins manage booking vehicles" on public.booking_vehicles for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "customers read own booking vehicles" on public.booking_vehicles for select to authenticated using (exists (select 1 from public.bookings b where b.id = booking_id and b.customer_profile_id = auth.uid()));
create policy "customers insert own booking vehicles" on public.booking_vehicles for insert to authenticated with check (exists (select 1 from public.bookings b where b.id = booking_id and b.customer_profile_id = auth.uid()));

create policy "admins manage shuttle jobs" on public.shuttle_jobs for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "customers read own shuttle jobs" on public.shuttle_jobs for select to authenticated using (exists (select 1 from public.bookings b where b.id = booking_id and b.customer_profile_id = auth.uid()));

create policy "admins manage drivers" on public.drivers for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "drivers read own record" on public.drivers for select to authenticated using (profile_id = auth.uid());

create policy "admins manage vehicles" on public.shuttle_vehicles for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "admins manage assignments" on public.shuttle_assignments for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "drivers read own assignments" on public.shuttle_assignments for select to authenticated using (exists (select 1 from public.drivers d where d.id = driver_id and d.profile_id = auth.uid()));

create policy "admins manage working hours" on public.driver_working_hours for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "drivers read own working hours" on public.driver_working_hours for select to authenticated using (exists (select 1 from public.drivers d where d.id = driver_id and d.profile_id = auth.uid()));

create policy "admins manage unavailability" on public.driver_unavailability for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "drivers read own unavailability" on public.driver_unavailability for select to authenticated using (exists (select 1 from public.drivers d where d.id = driver_id and d.profile_id = auth.uid()));

create policy "admins manage payments" on public.payments for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "customers read own payments" on public.payments for select to authenticated using (exists (select 1 from public.bookings b where b.id = booking_id and b.customer_profile_id = auth.uid()));

create policy "admins manage capacity" on public.parking_capacity_rules for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admins read audit logs" on public.audit_logs for select to authenticated using (public.is_admin());