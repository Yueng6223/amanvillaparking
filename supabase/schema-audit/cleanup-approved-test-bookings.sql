-- Run the SELECT by itself first. Fill in only the application references verified as test data.
select b.reference, b.status, b.created_at, b.legacy_booking_id,
  (select count(*) from public.payments p where p.booking_id=b.id) as payments,
  (select count(*) from public.shuttle_jobs j where j.booking_id=b.id) as shuttle_jobs
from public.bookings b
where b.reference = any(array[]::text[])
order by b.reference;

-- Run the transaction only after explicit approval for the listed references.
begin;
set local lock_timeout = '5s';
lock table public.bookings in exclusive mode;
do $$
declare
  approved_references text[] := array[]::text[];
  target_ids uuid[];
begin
  select array_agg(id) into target_ids from public.bookings
    where reference = any(approved_references) and legacy_booking_id is null;
  if coalesce(cardinality(target_ids),0) = 0 or cardinality(target_ids) <> cardinality(approved_references) then
    raise exception 'Every approved reference must resolve to exactly one non-imported test booking';
  end if;
  delete from public.shuttle_issues i using public.shuttle_assignments a, public.shuttle_jobs j
    where a.id=i.assignment_id and a.job_id=j.id and j.booking_id=any(target_ids);
  delete from public.shuttle_assignments a using public.shuttle_jobs j
    where a.job_id=j.id and j.booking_id=any(target_ids);
  delete from public.shuttle_jobs where booking_id=any(target_ids);
  delete from public.payments where booking_id=any(target_ids);
  delete from public.booking_vehicles where booking_id=any(target_ids);
  delete from public.booking_price_snapshots where booking_id=any(target_ids);
  delete from public.bookings where id=any(target_ids);
end;
$$;
commit;
