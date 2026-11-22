-- Database roles come from active profiles, never from editable Auth metadata.
create or replace function public.current_profile_role()
returns public.user_role language sql stable security definer set search_path = '' as $$
  select p.role from public.user_profiles p where p.id = auth.uid() and p.is_active;
$$;

revoke execute on function public.current_profile_role(), public.is_admin() from public, anon;
grant execute on function public.current_profile_role(), public.is_admin() to authenticated;

-- Guard customer policies explicitly so a driver cannot inherit customer access
-- through a booking that happens to reference the driver's profile.
alter policy "customers read own bookings" on public.bookings
  using (public.current_profile_role() = 'customer' and customer_profile_id = auth.uid());
alter policy "customers insert own bookings" on public.bookings
  with check (public.current_profile_role() = 'customer' and customer_profile_id = auth.uid());
alter policy "customers read own booking vehicles" on public.booking_vehicles
  using (public.current_profile_role() = 'customer' and exists (
    select 1 from public.bookings b where b.id = booking_id and b.customer_profile_id = auth.uid()
  ));
alter policy "customers insert own booking vehicles" on public.booking_vehicles
  with check (public.current_profile_role() = 'customer' and exists (
    select 1 from public.bookings b where b.id = booking_id and b.customer_profile_id = auth.uid()
  ));
alter policy "customers read own shuttle jobs" on public.shuttle_jobs
  using (public.current_profile_role() = 'customer' and exists (
    select 1 from public.bookings b where b.id = booking_id and b.customer_profile_id = auth.uid()
  ));
alter policy "customers read own payments" on public.payments
  using (public.current_profile_role() = 'customer' and exists (
    select 1 from public.bookings b where b.id = booking_id and b.customer_profile_id = auth.uid()
  ));

drop policy "drivers read own record" on public.drivers;
drop policy "drivers read own assignments" on public.shuttle_assignments;
drop policy "drivers read own working hours" on public.driver_working_hours;
drop policy "drivers read own unavailability" on public.driver_unavailability;

-- Expose only dispatch fields and the contact needed for the pickup. The
-- function takes no caller-supplied IDs and rechecks role and assignment in SQL.
create function public.assigned_driver_jobs()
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
    p.full_name, p.phone
  from public.shuttle_assignments a
  join public.drivers d on d.id = a.driver_id
  join public.shuttle_jobs j on j.id = a.job_id
  join public.bookings b on b.id = j.booking_id
  join public.user_profiles p on p.id = b.customer_profile_id
  where d.profile_id = auth.uid()
    and d.is_active
    and public.current_profile_role() = 'driver'
    and j.status in ('scheduled', 'in_transit')
    and b.status <> 'cancelled'
  order by j.scheduled_pickup_at nulls last, j.id;
$$;

revoke all on function public.assigned_driver_jobs() from public, anon, authenticated;
grant execute on function public.assigned_driver_jobs() to authenticated;

-- Staff profile and dispatch roster entry either both commit or both fail.
create function public.provision_invited_driver(
  p_user_id uuid, p_email text, p_full_name text, p_licence_number text
)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Only active admins may provision drivers' using errcode = '42501';
  end if;

  insert into public.user_profiles (id, email, full_name, role)
  values (p_user_id, lower(btrim(p_email)), btrim(p_full_name), 'driver');
  insert into public.drivers (profile_id, licence_number)
  values (p_user_id, upper(btrim(p_licence_number)));
end;
$$;

revoke all on function public.provision_invited_driver(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.provision_invited_driver(uuid, text, text, text) to authenticated;

revoke execute on function public.confirm_booking(uuid), public.assign_shuttle_resource(uuid, uuid, uuid)
  from public, anon;
grant execute on function public.confirm_booking(uuid), public.assign_shuttle_resource(uuid, uuid, uuid)
  to authenticated;

grant select, insert, update, delete on public.user_profiles, public.bookings,
  public.booking_vehicles, public.shuttle_jobs, public.drivers, public.shuttle_vehicles,
  public.shuttle_assignments, public.driver_working_hours, public.driver_unavailability,
  public.payments, public.parking_capacity_rules, public.audit_logs to authenticated;

grant usage on sequence public.booking_reference_seq to authenticated;
