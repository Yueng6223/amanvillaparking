-- Run after migration 028. These queries only read schema metadata and records.
select not exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'shuttle_routes'
    and column_name = 'airport_transfer_options'
) as route_setting_removed,
exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'shuttle_jobs'
    and column_name = 'transfer_preference' and is_nullable = 'YES'
) as preference_is_nullable,
exists (
  select 1 from pg_constraint where conrelid = 'public.shuttle_jobs'::regclass
    and conname = 'shuttle_job_transfer_preference_check' and convalidated
) as direction_constraint_valid;

select job_type, coalesce(transfer_preference, 'Not specified') as transfer_arrangement, count(*) as jobs
from public.shuttle_jobs
group by job_type, transfer_preference
order by job_type, transfer_preference;
