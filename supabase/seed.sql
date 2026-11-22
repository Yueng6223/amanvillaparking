-- Development seed only. Run after migrations.
-- This seed never creates or changes Auth users.

create temporary table amanvilla_seed_users (
  email text primary key,
  role public.user_role not null,
  full_name text not null,
  phone text
) on commit drop;

insert into amanvilla_seed_users (email, role, full_name, phone) values
  ('chingyueng.chong@gmail.com', 'admin', 'AmanVilla Admin', '+60 12-000 0001'),
  ('nur@amanvilla.example', 'customer', 'Nur Fictional', '+60 12-000 0002'),
  ('ahmad@amanvilla.example', 'driver', 'Ahmad Fictional', '+60 12-000 0003'),
  ('daniel@amanvilla.example', 'customer', 'Daniel Fictional', '+60 12-000 0004'),
  ('nurul@amanvilla.example', 'driver', 'Nurul Fictional', '+60 12-000 0005');

-- Stop before any seed writes if an expected Auth user is missing or duplicated.
do $$
declare
  v_missing text;
begin
  select string_agg(seed.email, ', ' order by seed.email)
  into v_missing
  from amanvilla_seed_users seed
  where (
    select count(*)
    from auth.users auth_user
    where lower(auth_user.email) = lower(seed.email)
  ) <> 1;

  if v_missing is not null then
    raise exception 'Missing or duplicate Auth user(s) required by seed: %', v_missing;
  end if;
end;
$$;

insert into public.user_profiles (id, role, full_name, email, phone, is_active)
select auth_user.id,
       seed.role,
       seed.full_name,
       lower(auth_user.email),
       seed.phone,
       true
from amanvilla_seed_users seed
join auth.users auth_user
  on lower(auth_user.email) = lower(seed.email)
on conflict (id) do update set
  role = excluded.role,
  full_name = excluded.full_name,
  email = excluded.email,
  phone = excluded.phone,
  is_active = true,
  updated_at = now();

insert into public.drivers (id, profile_id, licence_number, licence_expiry, is_active)
select '20000000-0000-4000-8000-000000000001'::uuid, auth_user.id, 'DUMMY-A001', '2028-12-31'::date, true
from auth.users auth_user
where lower(auth_user.email) = 'ahmad@amanvilla.example'
union all
select '20000000-0000-4000-8000-000000000002'::uuid, auth_user.id, 'DUMMY-A002', '2028-12-31'::date, true
from auth.users auth_user
where lower(auth_user.email) = 'nurul@amanvilla.example'
on conflict (id) do update set
  profile_id = excluded.profile_id,
  licence_number = excluded.licence_number,
  licence_expiry = excluded.licence_expiry,
  is_active = true,
  updated_at = now();

insert into public.shuttle_vehicles (id, registration_number, make, model, passenger_capacity, large_suitcase_capacity, is_active)
values
  ('30000000-0000-4000-8000-000000000001'::uuid, 'DUMMY-3012', 'Toyota', 'HiAce', 12, 8, true),
  ('30000000-0000-4000-8000-000000000002'::uuid, 'DUMMY-5508', 'Hyundai', 'Staria', 11, 7, true)
on conflict (id) do update set
  registration_number = excluded.registration_number,
  make = excluded.make,
  model = excluded.model,
  passenger_capacity = excluded.passenger_capacity,
  large_suitcase_capacity = excluded.large_suitcase_capacity,
  is_active = true,
  updated_at = now();

insert into public.driver_working_hours (driver_id, day_of_week, start_time, end_time, is_active)
select public_drivers.id, days.day_of_week, time '06:00', time '23:00', true
from public.drivers public_drivers
join auth.users auth_user on auth_user.id = public_drivers.profile_id
join generate_series(0, 6) as days(day_of_week) on true
where lower(auth_user.email) in ('ahmad@amanvilla.example', 'nurul@amanvilla.example')
  and not exists (
    select 1
    from public.driver_working_hours existing
    where existing.driver_id = public_drivers.id
      and existing.day_of_week = days.day_of_week
      and existing.start_time = time '06:00'
      and existing.end_time = time '23:00'
      and existing.effective_from is null
      and existing.effective_to is null
  );


insert into public.bookings (
  id, customer_profile_id, status, parking_type, parking_start_at,
  parking_end_at, passenger_count, large_suitcase_count
)
select '40000000-0000-4000-8000-000000000001'::uuid, nur.id,
       'confirmed'::public.booking_status, 'covered'::public.parking_type,
       '2026-11-24 01:30:00+00'::timestamptz, '2026-11-27 01:30:00+00'::timestamptz, 2, 3
from auth.users nur
where lower(nur.email) = 'nur@amanvilla.example'
union all
select '40000000-0000-4000-8000-000000000002'::uuid, daniel.id,
       'draft'::public.booking_status, 'uncovered'::public.parking_type,
       '2026-11-24 03:00:00+00'::timestamptz, '2026-11-25 03:00:00+00'::timestamptz, 1, 1
from auth.users daniel
where lower(daniel.email) = 'daniel@amanvilla.example'
on conflict (id) do update set
  customer_profile_id = excluded.customer_profile_id,
  status = excluded.status,
  parking_type = excluded.parking_type,
  parking_start_at = excluded.parking_start_at,
  parking_end_at = excluded.parking_end_at,
  passenger_count = excluded.passenger_count,
  large_suitcase_count = excluded.large_suitcase_count,
  updated_at = now();

insert into public.booking_vehicles (booking_id, registration_number, make, model, parking_space_code)
select v.booking_id, v.registration_number, v.make, v.model, v.parking_space_code
from (values
  ('40000000-0000-4000-8000-000000000001'::uuid, 'DUMMY-VLT2184', 'Honda', 'City', 'A101'),
  ('40000000-0000-4000-8000-000000000002'::uuid, 'DUMMY-WXY8841', 'Toyota', 'Vios', null)
) as v(booking_id, registration_number, make, model, parking_space_code)
where not exists (
  select 1 from public.booking_vehicles existing
  where existing.booking_id = v.booking_id
);

insert into public.shuttle_jobs (
  id, booking_id, job_type, status, scheduled_pickup_at,
  expected_end_at, pickup_location, destination
)
values
  ('50000000-0000-4000-8000-000000000001'::uuid, '40000000-0000-4000-8000-000000000001'::uuid, 'departure'::public.shuttle_job_type, 'scheduled'::public.shuttle_job_status,
   '2026-11-24 01:30:00+00'::timestamptz, '2026-11-24 02:30:00+00'::timestamptz, 'AmanVilla Lobby', 'KLIA Terminal 1'),
  ('50000000-0000-4000-8000-000000000002'::uuid, '40000000-0000-4000-8000-000000000001'::uuid, 'return'::public.shuttle_job_type, 'draft'::public.shuttle_job_status,
   null, null, 'KLIA Terminal 1', 'AmanVilla Lobby')
on conflict (id) do update set
  booking_id = excluded.booking_id,
  job_type = excluded.job_type,
  status = excluded.status,
  scheduled_pickup_at = excluded.scheduled_pickup_at,
  expected_end_at = excluded.expected_end_at,
  pickup_location = excluded.pickup_location,
  destination = excluded.destination,
  updated_at = now();

insert into public.payments (
  id, booking_id, amount, currency, method, verification_status
)
values
  ('60000000-0000-4000-8000-000000000001'::uuid,
   '40000000-0000-4000-8000-000000000001'::uuid,
   85.00, 'MYR', 'online_transfer'::public.payment_method, 'unverified'::public.payment_verification_status)
on conflict (id) do update set
  booking_id = excluded.booking_id,
  amount = excluded.amount,
  currency = excluded.currency,
  method = excluded.method,
  verification_status = excluded.verification_status,
  updated_at = now();

insert into public.shuttle_assignments (
  id, job_id, driver_id, vehicle_id, scheduled_pickup_at, expected_end_at
)
select '70000000-0000-4000-8000-000000000001'::uuid,
       '50000000-0000-4000-8000-000000000001'::uuid,
       '20000000-0000-4000-8000-000000000001'::uuid,
       '30000000-0000-4000-8000-000000000001'::uuid,
       '2026-11-24 01:30:00+00'::timestamptz,
       '2026-11-24 02:30:00+00'::timestamptz
where exists (
  select 1
  from public.drivers driver
  join auth.users auth_user on auth_user.id = driver.profile_id
  where driver.id = '20000000-0000-4000-8000-000000000001'::uuid
    and lower(auth_user.email) = 'ahmad@amanvilla.example'
)
on conflict (id) do update set
  job_id = excluded.job_id,
  driver_id = excluded.driver_id,
  vehicle_id = excluded.vehicle_id,
  scheduled_pickup_at = excluded.scheduled_pickup_at,
  expected_end_at = excluded.expected_end_at,
  updated_at = now();
