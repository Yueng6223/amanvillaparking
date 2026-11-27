-- Run before and after the approved import. Compare counts and fingerprints.
-- Only counts and digests are returned. No staff or configuration rows are displayed.
with config as (
  select 'staff_profiles' as dataset, jsonb_agg(to_jsonb(p) order by p.id) as rows from public.user_profiles p where p.role in ('admin','driver')
  union all select 'drivers', jsonb_agg(to_jsonb(d) order by d.id) from public.drivers d
  union all select 'driver_working_hours', jsonb_agg(to_jsonb(d) order by d.id) from public.driver_working_hours d
  union all select 'driver_unavailability', jsonb_agg(to_jsonb(d) order by d.id) from public.driver_unavailability d
  union all select 'shuttle_vehicles', jsonb_agg(to_jsonb(v) order by v.id) from public.shuttle_vehicles v
  union all select 'vehicle_unavailability', jsonb_agg(to_jsonb(v) order by v.id) from public.vehicle_unavailability v
  union all select 'capacity_profiles', jsonb_agg(to_jsonb(v) order by v.id) from public.shuttle_vehicle_capacity_profiles v
  union all select 'shuttle_locations', jsonb_agg(to_jsonb(r) order by r.id) from public.shuttle_locations r
  union all select 'shuttle_routes', jsonb_agg(to_jsonb(r) order by r.id) from public.shuttle_routes r
  union all select 'parking_capacity', jsonb_agg(to_jsonb(p) order by p.id) from public.parking_capacity_rules p
  union all select 'standard_rates', jsonb_agg(to_jsonb(p) order by p.id) from public.booking_rates p
  union all select 'scheduled_rates', jsonb_agg(to_jsonb(p) order by p.id) from public.scheduled_parking_rates p
  union all select 'long_stay_discounts', jsonb_agg(to_jsonb(p) order by p.id) from public.long_stay_discounts p
)
select dataset, coalesce(jsonb_array_length(rows), 0) as row_count, md5(coalesce(rows, '[]')::text) as fingerprint
from config
order by dataset;
