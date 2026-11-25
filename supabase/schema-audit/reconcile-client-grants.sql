-- Review and test in staging first. Run separately from migration 013.
begin;

-- Public booking uses server-only RPCs via the service_role grant.
revoke select, insert, update, delete, truncate, references, trigger
on public.audit_logs, public.booking_vehicles, public.bookings,
   public.driver_unavailability, public.driver_working_hours, public.drivers,
   public.parking_capacity_rules, public.payments, public.shuttle_assignments,
   public.shuttle_jobs, public.shuttle_vehicles, public.user_profiles,
   public.vehicle_unavailability
from anon;

-- Preserve staff operations while removing privileges absent from the migrations.
revoke truncate, references, trigger
on public.audit_logs, public.booking_vehicles, public.bookings,
   public.driver_unavailability, public.driver_working_hours, public.drivers,
   public.parking_capacity_rules, public.payments, public.shuttle_assignments,
   public.shuttle_jobs, public.shuttle_vehicles, public.user_profiles,
   public.vehicle_unavailability
from authenticated;

-- Migration 009 grants authenticated SELECT only on this table.
revoke insert, update, delete on public.vehicle_unavailability from authenticated;

-- Migration 004 grants authenticated USAGE on this sequence.
revoke select, update, usage on sequence public.booking_reference_seq from anon;
revoke select, update on sequence public.booking_reference_seq from authenticated;

commit;
