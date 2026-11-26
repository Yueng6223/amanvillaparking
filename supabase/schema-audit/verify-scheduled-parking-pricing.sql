-- Before applying 029, run this first query by itself. It should return no rows.
select min_days, count(*) as enabled_count, array_agg(id order by id) as discount_ids
from public.long_stay_discounts
where active
group by min_days
having count(*) > 1;

-- Run the remaining queries after applying 029.
select to_regclass('public.scheduled_parking_rates') as scheduled_rates,
       to_regprocedure('public.admin_save_scheduled_parking_rate(uuid,text,public.parking_type,text,date,date,boolean,boolean,text)') as admin_save_rate;

select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public' and (table_name = 'scheduled_parking_rates'
  or (table_name = 'long_stay_discounts' and column_name in ('validity_type', 'start_date', 'end_date')))
order by table_name, ordinal_position;

select conrelid::regclass as table_name, conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid in ('public.scheduled_parking_rates'::regclass, 'public.long_stay_discounts'::regclass)
order by table_name, conname;

select tablename, indexname, indexdef
from pg_indexes
where schemaname = 'public' and tablename in ('scheduled_parking_rates', 'long_stay_discounts', 'booking_price_snapshots')
order by tablename, indexname;

select tablename, rowsecurity from pg_tables
where schemaname = 'public' and tablename in ('scheduled_parking_rates', 'long_stay_discounts', 'booking_price_snapshots');

select tablename, policyname, roles, cmd, qual from pg_policies
where schemaname = 'public' and tablename in ('scheduled_parking_rates', 'long_stay_discounts', 'booking_price_snapshots');

select grantee, table_name, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and table_name in ('scheduled_parking_rates', 'long_stay_discounts')
  and grantee in ('anon', 'authenticated', 'service_role')
order by table_name, grantee, privilege_type;

-- Immediately after migration, existing discounts should all have all_time validity with empty dates.
select id, min_days, max_days, percentage, active, validity_type, start_date, end_date
from public.long_stay_discounts order by min_days, id;

-- No enabled rates for the same category should have overlapping dates.
select a.parking_type, a.name as first_promotion, b.name as second_promotion
from public.scheduled_parking_rates a
join public.scheduled_parking_rates b on a.id < b.id and a.parking_type = b.parking_type
  and daterange(a.start_date, a.end_date, '[]') && daterange(b.start_date, b.end_date, '[]')
where a.is_active and b.is_active;

-- Legacy quotes intentionally lack a daily breakdown. Compare these aggregates before and after migration
-- using this query alone. The counts and value sums should match if no quotes were saved in between.
select coalesce(quote->>'pricingVersion', 'legacy') as version, count(*) as quote_count,
  count(*) filter (where jsonb_typeof(quote->'parkingGroups') = 'array') as grouped_quote_count,
  sum((quote->>'total')::numeric) as sum_of_snapshot_totals
from public.booking_price_snapshots group by 1 order by 1;
