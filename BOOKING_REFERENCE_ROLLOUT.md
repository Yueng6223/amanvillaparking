# Booking reference rollout

Migration `202611290035` sets `bookings.reference` to `AVP-` followed by a number with at least six digits. The migration keeps the old application reference in `bookings.previous_reference` and the imported reference in `bookings.legacy_booking_id`. Admin booking and payment searches accept all three. Existing booking and print links continue to use the same UUIDs. Guest confirmations show the review status without a booking number. Dispatch, driver jobs, notifications, CSV exports, and printable reports read the primary reference from the database.

The database assigns new references through the existing shared booking insert trigger and a single PostgreSQL sequence. It blocks manual changes and retains claims for issued numbers after deletion. Sequence gaps are expected after failed transactions. With no legacy bookings, the first available number is 1. Existing confirmation cookies remain valid for their normal lifetime. Authenticated customer integrations can call `customer_lookup_booking` with a new or historical reference and receive the reference and status of their own booking. The app has no standalone guest lookup page or automated booking email sender.

## Rehearse in staging

1. Use a separate Supabase project or an isolated database with the production schema through `034`. Restore an approved backup into that environment or seed representative test records. Point the staging app at staging Supabase credentials only.
2. In the staging SQL Editor, run [dry-run-booking-references.sql](supabase/schema-audit/dry-run-booking-references.sql). Review every proposed reference. If any row lacks `OK` status, resolve the source conflict before continuing. Different strings such as `AVP-0212` and `AVP-000212` can represent the same number.
3. Run [verify-booking-reference-relationships.sql](supabase/schema-audit/verify-booking-reference-relationships.sql) and save the counts and fingerprints. Keep booking, payment, and dispatch writes paused while comparing them.
4. Run the complete [migration 035](supabase/migrations/202611290035_sequential_booking_references.sql) in a single SQL Editor execution. It includes its own transaction. It acquires an exclusive booking-table lock and rechecks the mapping before updating any references. A lock timeout or failed check aborts the transaction.
5. Run [verify-booking-references.sql](supabase/schema-audit/verify-booking-references.sql) and compare it to the dry run. Confirm there are zero missing claims. Rerun the relationship verification and confirm all counts and fingerprints match.
6. Deploy the matching app to staging. Submit a guest booking and create an admin booking, including overlapping requests in separate sessions. Check that each receives a unique reference above the migrated values. Confirm old references still work in staff search. Open an existing booking and print link, export CSV, and check the driver view and new-booking notification.

## Production checklist

1. Get approval after the staging rehearsal. Confirm the target is AmanVillaParking and verify whether every prerequisite through `034` has been applied. Take a restorable database backup. Pause customer intake and ask staff to avoid booking, payment, and dispatch edits during the maintenance window.
2. Run the production dry run and save the mapping and relationship fingerprints. Stop if any row differs from the expected mapping or reports a conflict. Store the exports privately because they contain internal booking IDs.
3. Deploy the matching app first while intake is paused. It accepts both reference formats internally, which keeps it compatible with the database before and after the migration. Confirm the deployed revision before continuing.
4. Apply only migration `035`, using your established migration process. If running it manually in SQL Editor, run the complete file once. Verify it before reconciling the Supabase migration history. A manual SQL Editor run does not record a CLI migration.
5. Run the same two verification scripts used after the staging migration. Compare production counts and fingerprints before resuming writes. Verify staff can search both reference formats and open existing UUID links. Resume bookings once the checks pass.
