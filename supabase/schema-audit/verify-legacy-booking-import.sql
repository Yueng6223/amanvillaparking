-- Use SQL Editor after an approved import. Replace the UUID and run both read-only queries.
select id, source_file, checksum, booking_count, version, imported_at, operator_id, rolled_back_at
from public.legacy_import_batches
where id = '00000000-0000-0000-0000-000000000000';

select public.reconcile_legacy_booking_import('00000000-0000-0000-0000-000000000000');
