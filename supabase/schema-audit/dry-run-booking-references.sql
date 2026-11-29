-- Run as the database owner before migration 035. This transaction is read-only.
begin transaction isolation level repeatable read read only;

with source as (
  select id, created_at, reference, legacy_booking_id, case
    when legacy_booking_id ~ '^AVP-[0-9]+$' and length(digits) between 1 and 19 then digits::numeric
    end as legacy_number
  from public.bookings
  cross join lateral (select ltrim(substr(legacy_booking_id, 5), '0') as digits) n
), ordinary as (
  select id, (select coalesce(max(legacy_number), 0) from source)
    + row_number() over (order by created_at, id) as booking_number
  from source where legacy_booking_id is null
), numbered as (
  select s.*, coalesce(s.legacy_number, o.booking_number) as booking_number
  from source s left join ordinary o using (id)
), proposed as (
  select *, 'AVP-' || lpad(booking_number::text, greatest(6, length(booking_number::text)), '0') as proposed_reference
  from numbered
), aliases as (
  select distinct p.id, upper(a.ref) as ref from proposed p
  cross join lateral (values (p.reference), (p.legacy_booking_id), (p.proposed_reference)) a(ref)
  where a.ref is not null
), collisions as (
  select ref from aliases group by ref having count(*) > 1
)
select id as booking_id, created_at, reference as current_reference, legacy_booking_id, proposed_reference,
  case
    when booking_number is null then 'Malformed legacy reference'
    when booking_number >= 9223372036854775807 then 'No room in the bigint sequence'
    when exists (select 1 from aliases a join collisions c using (ref) where a.id = proposed.id) then 'Reference collision'
    else 'OK'
  end as status,
  (select string_agg(c.ref, ', ' order by c.ref) from aliases a join collisions c using (ref) where a.id = proposed.id) as conflicting_references,
  max(booking_number) over () + 1 as proposed_sequence_start
from proposed order by created_at, id;

commit;
