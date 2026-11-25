-- Run each SELECT separately in Supabase SQL Editor.
-- Neither query reads application records or Auth users.
select current_setting('server_version') as postgres_version,
       current_setting('search_path') as search_path,
       to_regclass('supabase_migrations.schema_migrations') is not null as has_migration_history;

-- Run only if has_migration_history is true.
select version from supabase_migrations.schema_migrations order by version;

-- Run only if the catalog audit confirms this table and these four columns.
-- This reads parking configuration only.
select parking_type, effective_from at time zone 'Asia/Kuala_Lumpur' as effective_from_malaysia,
       effective_to at time zone 'Asia/Kuala_Lumpur' as effective_to_malaysia, capacity
from public.parking_capacity_rules
order by parking_type, effective_from;

-- Run only if the catalog audit confirms the tables and columns referenced.
-- Expected: zero. This is an integrity check, not proof of execution history.
select count(*) as unreleased_assignments_on_cancelled_bookings_or_jobs
from public.shuttle_assignments a
join public.shuttle_jobs j on j.id = a.job_id
join public.bookings b on b.id = j.booking_id
where a.released_at is null and (j.status = 'cancelled' or b.status = 'cancelled');

-- Function owner metadata for reviewing SECURITY DEFINER execution context.
select n.nspname as schema_name, p.proname as routine_name,
       pg_get_function_identity_arguments(p.oid) as arguments,
       r.rolname as owner, r.rolsuper as owner_superuser, r.rolbypassrls as owner_bypasses_rls
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
join pg_roles r on r.oid = p.proowner
where n.nspname in ('public', 'booking_private') and p.prosecdef
order by schema_name, routine_name, arguments;
