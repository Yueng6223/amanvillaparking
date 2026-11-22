create extension if not exists pgcrypto;
create extension if not exists btree_gist;

create type public.user_role as enum ('admin', 'customer', 'driver');
create type public.booking_status as enum ('draft', 'pending_confirmation', 'confirmed', 'completed', 'cancelled', 'no_show');
create type public.parking_type as enum ('covered', 'uncovered');
create type public.shuttle_job_type as enum ('departure', 'return');
create type public.shuttle_job_status as enum ('draft', 'scheduled', 'in_transit', 'completed', 'cancelled');
create type public.payment_method as enum ('cash', 'card', 'online_transfer', 'bank_transfer', 'fpx');
create type public.payment_verification_status as enum ('unverified', 'verified', 'rejected');

create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role public.user_role not null default 'customer',
  full_name text not null,
  email text not null,
  phone text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_profiles_email_normalized check (email = lower(btrim(email)))
);
create unique index user_profiles_email_key on public.user_profiles (email);
create index user_profiles_role_active_idx on public.user_profiles (role, is_active);
create trigger user_profiles_updated_at before update on public.user_profiles for each row execute function public.set_updated_at();

create sequence public.booking_reference_seq start 1000;
create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  reference text unique,
  customer_profile_id uuid not null references public.user_profiles(id) on delete restrict,
  status public.booking_status not null default 'draft',
  parking_type public.parking_type,
  parking_start_at timestamptz,
  parking_end_at timestamptz,
  passenger_count smallint not null default 1,
  large_suitcase_count smallint not null default 0,
  notes text,
  cancelled_at timestamptz,
  cancellation_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint bookings_passenger_count check (passenger_count between 1 and 100),
  constraint bookings_suitcase_count check (large_suitcase_count >= 0),
  constraint bookings_parking_pair check ((parking_type is null and parking_start_at is null and parking_end_at is null) or (parking_type is not null and parking_start_at is not null and parking_end_at is not null)),
  constraint bookings_parking_interval check (parking_start_at is null or parking_end_at is null or parking_start_at < parking_end_at),
  constraint bookings_cancelled_fields check ((status <> 'cancelled') or (cancelled_at is not null))
);
create index bookings_customer_status_idx on public.bookings (customer_profile_id, status);
create index bookings_confirmed_parking_idx on public.bookings (parking_type, parking_start_at, parking_end_at) where status = 'confirmed';
create trigger bookings_updated_at before update on public.bookings for each row execute function public.set_updated_at();

create or replace function public.generate_booking_reference()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.reference is null then
    new.reference := 'AV-' || to_char(timezone('Asia/Kuala_Lumpur', now()), 'YYMM') || '-' || lpad(nextval('public.booking_reference_seq')::text, 6, '0');
  end if;
  return new;
end;
$$;
create trigger bookings_generate_reference before insert on public.bookings for each row execute function public.generate_booking_reference();

create table public.booking_vehicles (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete restrict,
  registration_number text not null,
  make text,
  model text,
  parking_space_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint booking_vehicles_registration_check check (registration_number = upper(btrim(registration_number))),
  constraint booking_vehicles_space_format check (parking_space_code is null or parking_space_code ~ '^[A-Z][0-9]{1,3}$')
);
create index booking_vehicles_registration_idx on public.booking_vehicles (registration_number);
create trigger booking_vehicles_updated_at before update on public.booking_vehicles for each row execute function public.set_updated_at();

create table public.shuttle_jobs (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete restrict,
  job_type public.shuttle_job_type not null,
  status public.shuttle_job_status not null default 'draft',
  scheduled_pickup_at timestamptz,
  expected_end_at timestamptz,
  pickup_location text not null,
  destination text not null,
  notes text,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shuttle_jobs_unique_type unique (booking_id, job_type),
  constraint shuttle_jobs_schedule_pair check ((scheduled_pickup_at is null and expected_end_at is null) or (scheduled_pickup_at is not null and expected_end_at is not null)),
  constraint shuttle_jobs_interval check (scheduled_pickup_at is null or expected_end_at is null or scheduled_pickup_at < expected_end_at),
  constraint shuttle_jobs_cancelled_fields check ((status <> 'cancelled') or cancelled_at is not null)
);
create index shuttle_jobs_booking_idx on public.shuttle_jobs (booking_id);
create index shuttle_jobs_status_schedule_idx on public.shuttle_jobs (status, scheduled_pickup_at, expected_end_at);
create trigger shuttle_jobs_updated_at before update on public.shuttle_jobs for each row execute function public.set_updated_at();

create table public.drivers (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null unique references public.user_profiles(id) on delete restrict,
  licence_number text not null unique,
  licence_expiry date,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint drivers_license_normalized check (licence_number = upper(btrim(licence_number)))
);
create index drivers_active_idx on public.drivers (is_active) where is_active;
create trigger drivers_updated_at before update on public.drivers for each row execute function public.set_updated_at();

create table public.shuttle_vehicles (
  id uuid primary key default gen_random_uuid(),
  registration_number text not null unique,
  make text not null,
  model text not null,
  passenger_capacity smallint not null,
  large_suitcase_capacity smallint not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shuttle_vehicles_registration_normalized check (registration_number = upper(btrim(registration_number))),
  constraint shuttle_vehicles_passenger_capacity check (passenger_capacity > 0),
  constraint shuttle_vehicles_luggage_capacity check (large_suitcase_capacity >= 0)
);
create index shuttle_vehicles_active_idx on public.shuttle_vehicles (is_active) where is_active;
create trigger shuttle_vehicles_updated_at before update on public.shuttle_vehicles for each row execute function public.set_updated_at();

create table public.shuttle_assignments (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.shuttle_jobs(id) on delete restrict,
  driver_id uuid references public.drivers(id) on delete restrict,
  vehicle_id uuid references public.shuttle_vehicles(id) on delete restrict,
  scheduled_pickup_at timestamptz,
  expected_end_at timestamptz,
  job_period tstzrange generated always as (tstzrange(scheduled_pickup_at, expected_end_at, '[)')) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shuttle_assignments_resource_check check (driver_id is not null or vehicle_id is not null),
  constraint shuttle_assignments_interval_check check (scheduled_pickup_at is null or expected_end_at is null or scheduled_pickup_at < expected_end_at),
  constraint shuttle_assignments_unique_driver unique (job_id, driver_id),
  constraint shuttle_assignments_unique_vehicle unique (job_id, vehicle_id),
  constraint shuttle_assignments_driver_no_overlap exclude using gist (driver_id with =, job_period with &&),
  constraint shuttle_assignments_vehicle_no_overlap exclude using gist (vehicle_id with =, job_period with &&)
);
create index shuttle_assignments_job_idx on public.shuttle_assignments (job_id);
create index shuttle_assignments_driver_idx on public.shuttle_assignments (driver_id);
create index shuttle_assignments_vehicle_idx on public.shuttle_assignments (vehicle_id);
create trigger shuttle_assignments_updated_at before update on public.shuttle_assignments for each row execute function public.set_updated_at();

create table public.driver_working_hours (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.drivers(id) on delete restrict,
  day_of_week smallint not null,
  start_time time without time zone not null,
  end_time time without time zone not null,
  is_active boolean not null default true,
  effective_from date,
  effective_to date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint working_hours_day check (day_of_week between 0 and 6),
  constraint working_hours_time check (start_time <> end_time),
  constraint working_hours_effective_dates check (effective_from is null or effective_to is null or effective_from <= effective_to),
  constraint working_hours_unique_shift unique (driver_id, day_of_week, start_time, end_time, effective_from, effective_to)
);
create index working_hours_driver_day_idx on public.driver_working_hours (driver_id, day_of_week, is_active);
create trigger working_hours_updated_at before update on public.driver_working_hours for each row execute function public.set_updated_at();

create table public.driver_unavailability (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.drivers(id) on delete restrict,
  unavailable_start_at timestamptz not null,
  unavailable_end_at timestamptz not null,
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint driver_unavailability_interval check (unavailable_start_at < unavailable_end_at),
  constraint driver_unavailability_no_overlap exclude using gist (driver_id with =, tstzrange(unavailable_start_at, unavailable_end_at, '[)') with &&)
);
create index driver_unavailability_driver_idx on public.driver_unavailability (driver_id, unavailable_start_at, unavailable_end_at);
create trigger driver_unavailability_updated_at before update on public.driver_unavailability for each row execute function public.set_updated_at();

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete restrict,
  amount numeric(12,2) not null,
  currency char(3) not null default 'MYR',
  method public.payment_method not null,
  verification_status public.payment_verification_status not null default 'unverified',
  reference text,
  verified_by uuid references public.user_profiles(id) on delete restrict,
  verified_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint payments_amount_positive check (amount > 0),
  constraint payments_currency_myr check (currency = 'MYR'),
  constraint payments_verification_pair check ((verification_status = 'verified' and verified_by is not null and verified_at is not null) or (verification_status <> 'verified'))
);
create index payments_booking_idx on public.payments (booking_id);
create index payments_verification_idx on public.payments (verification_status, created_at);
create trigger payments_updated_at before update on public.payments for each row execute function public.set_updated_at();

create table public.parking_capacity_rules (
  id uuid primary key default gen_random_uuid(),
  parking_type public.parking_type not null,
  effective_from timestamptz not null,
  effective_to timestamptz,
  capacity integer not null,
  effective_period tstzrange generated always as (tstzrange(effective_from, coalesce(effective_to, 'infinity'), '[)')) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint parking_capacity_capacity check (capacity >= 0),
  constraint parking_capacity_dates check (effective_to is null or effective_from < effective_to),
  constraint parking_capacity_no_overlap exclude using gist (parking_type with =, effective_period with &&)
);
create index parking_capacity_effective_idx on public.parking_capacity_rules (parking_type, effective_from, effective_to);
create trigger parking_capacity_updated_at before update on public.parking_capacity_rules for each row execute function public.set_updated_at();

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_profile_id uuid references public.user_profiles(id) on delete set null,
  table_name text not null,
  record_id text not null,
  action text not null,
  old_data jsonb,
  new_data jsonb,
  created_at timestamptz not null default now(),
  constraint audit_action_check check (action in ('insert', 'update', 'delete'))
);
create index audit_logs_actor_idx on public.audit_logs (actor_profile_id, created_at desc);
create index audit_logs_record_idx on public.audit_logs (table_name, record_id, created_at desc);