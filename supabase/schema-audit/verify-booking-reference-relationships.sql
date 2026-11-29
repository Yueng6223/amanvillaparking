-- Run before and immediately after migration 035. Keep writes paused and compare
-- both result sets. Reference-only fields and the new audit events are excluded.
begin transaction isolation level repeatable read read only;

with records as (
  select 'bookings' as entity, id, to_jsonb(b) - array['reference', 'previous_reference'] as item from public.bookings b
  union all select 'booking_vehicles', id, to_jsonb(v) from public.booking_vehicles v
  union all select 'shuttle_jobs', id, to_jsonb(j) from public.shuttle_jobs j
  union all select 'shuttle_assignments', id, to_jsonb(a) from public.shuttle_assignments a
  union all select 'shuttle_issues', id, to_jsonb(i) from public.shuttle_issues i
  union all select 'payments', id, to_jsonb(p) from public.payments p
  union all select 'booking_price_snapshots', id, to_jsonb(s) from public.booking_price_snapshots s
  union all select 'legacy_booking_review', booking_id, to_jsonb(m) from public.legacy_booking_review m
  union all select 'user_profiles', id, to_jsonb(id) from public.user_profiles
  union all select 'auth_users', id, to_jsonb(id) from auth.users
), entities(entity) as (values ('bookings'), ('booking_vehicles'), ('shuttle_jobs'),
  ('shuttle_assignments'), ('shuttle_issues'), ('payments'), ('booking_price_snapshots'), ('legacy_booking_review'), ('user_profiles'), ('auth_users'))
select e.entity, count(r.id) as row_count, md5(coalesce(string_agg(md5(r.item::text), '' order by r.id), '')) as fingerprint
from entities e left join records r using (entity) group by e.entity order by e.entity;

commit;
