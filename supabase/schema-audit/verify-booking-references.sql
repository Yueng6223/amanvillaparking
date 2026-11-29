-- Run after migration 035. This does not consume a sequence value.
begin transaction isolation level repeatable read read only;

select id as booking_id, previous_reference, legacy_booking_id, reference as primary_reference
from public.bookings order by created_at, id;

select (select count(*) from public.bookings) as booking_count,
  (select count(*) from public.bookings b left join booking_private.booking_reference_claims c
    on c.reference = b.reference and c.booking_id = b.id where c.reference is null) as missing_claims,
  (select max(substr(reference, 5)::numeric) from public.bookings) as highest_booking_number,
  last_value, is_called,
  (case when is_called then last_value::numeric + 1 else last_value::numeric end) as next_sequence_candidate
from public.booking_reference_seq;

commit;
