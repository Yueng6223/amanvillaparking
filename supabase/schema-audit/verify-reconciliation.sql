-- Read-only verification. Run this SELECT before and after the planned changes.
with routines as (
  select to_regprocedure('public.assigned_driver_jobs()') as legacy,
         to_regprocedure('public.driver_portal_schedule()') as schedule,
         to_regprocedure('booking_private.lock_driver_assignment(uuid)') as assignment_lock,
         to_regprocedure('booking_private.portal_trip_overdue(public.shuttle_assignments,public.shuttle_jobs,timestamp with time zone)') as overdue,
         to_regprocedure('public.check_guest_parking(public.parking_type,timestamp with time zone,timestamp with time zone,integer,text)') as availability,
         to_regprocedure('public.submit_guest_booking(uuid,jsonb,text,text)') as booking
), tables(name) as (
  values ('public.audit_logs'), ('public.booking_vehicles'), ('public.bookings'),
         ('public.driver_unavailability'), ('public.driver_working_hours'), ('public.drivers'),
         ('public.parking_capacity_rules'), ('public.payments'), ('public.shuttle_assignments'),
         ('public.shuttle_jobs'), ('public.shuttle_vehicles'), ('public.user_profiles'),
         ('public.vehicle_unavailability'), ('public.shuttle_issues'),
         ('booking_private.request_limits')
), checks(check_name, passed) as (
  select '013 helper exists', overdue is not null from routines
  union all
  select '013 legacy reader denied to anon and authenticated',
         not has_function_privilege('anon', legacy, 'EXECUTE')
         and not has_function_privilege('authenticated', legacy, 'EXECUTE') from routines
  union all
  select '013 schedule reads overdue trips and keeps authenticated access',
         has_function_privilege('authenticated', schedule, 'EXECUTE')
         and not has_function_privilege('anon', schedule, 'EXECUTE')
         and position('booking_private.portal_trip_overdue' in pg_get_functiondef(schedule)) > 0 from routines
  union all
  select '013 assignment lock checks the schedule window and overdue trips',
         position('booking_private.portal_trip_overdue' in pg_get_functiondef(assignment_lock)) > 0
         and position('Assignment outside the driver schedule window' in pg_get_functiondef(assignment_lock)) > 0 from routines
  union all
  select 'Booking submission remains server-only',
         has_function_privilege('service_role', booking, 'EXECUTE')
         and not has_function_privilege('anon', booking, 'EXECUTE')
         and not has_function_privilege('authenticated', booking, 'EXECUTE') from routines
  union all
  select 'Parking availability remains server-only',
         has_function_privilege('service_role', availability, 'EXECUTE')
         and not has_function_privilege('anon', availability, 'EXECUTE')
         and not has_function_privilege('authenticated', availability, 'EXECUTE') from routines
  union all
  select 'No client TRUNCATE, REFERENCES or TRIGGER on ' || name,
         not has_table_privilege('anon', to_regclass(name), 'TRUNCATE,REFERENCES,TRIGGER')
         and not has_table_privilege('authenticated', to_regclass(name), 'TRUNCATE,REFERENCES,TRIGGER')
  from tables
  union all
  select 'No anon row access grants on ' || name,
         not has_table_privilege('anon', to_regclass(name), 'SELECT,INSERT,UPDATE,DELETE')
  from tables
  union all
  select 'Authenticated vehicle unavailability is read-only',
         has_table_privilege('authenticated', 'public.vehicle_unavailability', 'SELECT')
         and not has_table_privilege('authenticated', 'public.vehicle_unavailability', 'INSERT,UPDATE,DELETE')
  union all
  select 'Authenticated payments and shuttle issues are read-only',
         has_table_privilege('authenticated', 'public.payments', 'SELECT')
         and has_table_privilege('authenticated', 'public.shuttle_issues', 'SELECT')
         and not has_table_privilege('authenticated', 'public.payments', 'INSERT,UPDATE,DELETE')
         and not has_table_privilege('authenticated', 'public.shuttle_issues', 'INSERT,UPDATE,DELETE')
  union all
  select 'Booking reference sequence grants match migration 004',
         not has_sequence_privilege('anon', 'public.booking_reference_seq', 'SELECT,UPDATE,USAGE')
         and has_sequence_privilege('authenticated', 'public.booking_reference_seq', 'USAGE')
         and not has_sequence_privilege('authenticated', 'public.booking_reference_seq', 'SELECT,UPDATE')
)
select check_name, coalesce(passed, false) as passed from checks order by check_name;
