# AmanVilla legacy booking import

The importer lives under **Admin → Settings → Legacy Booking Import**. The browser uploads CSV files to a session-authenticated, same-origin admin endpoint. The original workbook stays intact, and CSVs remain out of public storage and Git. Keep private exports outside the repository or inside the ignored `import-data/` directory.

## Export the source files

1. Open the source workbook in Google Sheets.
2. Select **Booking Register**. Choose **File → Download → Comma-separated values (.csv, current sheet)**. This tab is required.
3. Repeat with **Form Responses 1** and **Shuttle Schedule** for the optional supplements.
4. Keep column headers and save the exports as UTF-8 CSV files. Each file can be up to 1 MB, with up to 1,000 populated rows. Upload the current export of each tab from the same workbook.

The register determines which bookings exist. Supplemental matching uses the legacy ID or combinations of submission time, contact, vehicle, customer name and check-in date. Rows with ambiguous matches are flagged. The **Price** tab is unnecessary for importing. Excel can change phone formatting and timestamps, so upload the original CSV exports directly.

The preview reports how many empty register template rows it skipped. A row containing customer details, booking dates, or custom notes remains available for validation.

The number in the CSV booking ID becomes the displayed booking reference, padded to at least six digits. For example, `AVP-0212` becomes `AVP-000212`. The original CSV ID stays searchable. A reference held by another existing booking blocks that row in the preview. Permanently deleting a booking releases its numbers for reuse.

## How the import is priced

- Parking uses full 24-hour periods from check-in, rounded up once. Each period uses the rate for its local start date. October 2026 is RM8 covered and RM5 uncovered. December 2026 is RM10 covered and RM7 uncovered. Other dates use RM10 covered and RM8 uncovered. Amounts are multiplied by booked bays.
- The migration fills unconfigured October and December promotion periods. Already configured active periods are preserved. Compare the configured rates in **Pricing & Discounts** against the historical rates above before deploying. The importer always uses the owner's historical schedule, independent of subsequent live rate edits.
- A long-stay discount is applied only when an admin enters the ID of a verified applicable pricing tier in the row correction. Eligible days follow the tier’s configured date range and duration threshold. The preview identifies rows with no verified historical discount.
- Each shuttle direction is priced independently by its MYT pickup date. ERL is free in October 2026 and RM6 outside October. KLIA T1 and T2 are RM30 per direction. For a chargeable historical trip, confirm the vehicle count or enter a verified historical fare if the source is missing the information. Future durations and capacity use the active fleet and route settings. Passenger ranges and unknown luggage remain visible for verification.
- Fixed historical totals are stored in the booking's price snapshot. Cash reporting should use the actual payment date. A completed import ledger entry uses **Legacy Import** and the actual date is left blank when unknown. Import history also summarizes historical completed booking value by MYT checkout date, as a separate measure from cash collection.

## Booking and shuttle statuses

- Cancelled source bookings stay cancelled. Missing parking dates remain in the source metadata and do not reserve parking. The cutoff records the cancellation for the import because the schema requires a cancellation timestamp.
- Bookings with checkout at or before the cutoff are completed. The ledger records the recalculated amount as historically paid and the balance is zero. Upcoming and parked bookings remain open. Verified deposits are recorded with their actual payment date when known. Unverified source payments stay in audit metadata for review.
- Check-in at or before cutoff with checkout afterward is Parked. The existing app represents this as a confirmed booking with a check-in timestamp. Upcoming bookings appear as Confirmed and reserve parking.
- Each shuttle is classified separately. Past trips are completed, never assigned retroactively, and excluded from live dispatch queues. Future trips can appear with a review hold when their details are incomplete. An identifiable existing single pair can be preserved when compatible with the booking and availability. Ambiguous or multi-pair source assignments remain in the import notes for staff review.

## Staging procedure

1. Push the reviewed commit to GitHub. If the branch uses `[skip render]`, deploy that commit to the staging Render service manually after applying the staging migration.
2. Confirm staging Render points to the staging Supabase project. Verify the project reference in Supabase before applying pending migrations through `202612120044_release_deleted_booking_references.sql`, in order. Replace `STAGING_PROJECT_REF` in the commands below with that verified reference. If the project has manually applied migrations, reconcile the verified migration history first. Avoid rerunning migrations already reflected in that database.

   ```powershell
   npm exec -- supabase db push --dry-run --skip-vault --remote=STAGING_PROJECT_REF
   npm exec -- supabase db push --skip-vault --remote=STAGING_PROJECT_REF
   ```
3. Deploy the staging Render service from the reviewed commit. Sign in as a staging administrator.
4. Export the three CSVs and upload them in **Legacy Booking Import**. Set the intended cutoff in Malaysia time or leave it blank for the current time. Click **Run dry run**.
5. Review the counts, itemized parking and shuttle charges, historical paid totals, occupancy and upcoming trips. Open individual rows to fix inputs, and review column mappings if headings differ. Export the validation report and a corrected working CSV if needed. Run the preview again after corrections.
6. Resolve blocking rows or explicitly select **Import only ready rows and record exclusions**. Acknowledge reviewed warnings. Type **IMPORT** and submit within 30 minutes of the preview.
7. Check **Bookings**, **Parking**, **Dispatch** and **Payments**. Check a completed booking, one currently parked, one upcoming and one cancelled. Check a mixed outbound/return booking and confirm historical shuttles are absent from outstanding dispatch. Verify that only deposits with actual dates appear in payment date filters.
8. Upload the same files and run the preview again. Identical bookings should show **Already imported** and produce zero inserts. Changed existing bookings are held for manual reconciliation through Bookings.
9. For untouched staging test data, open the batch in **Import history**, type its UUID, and click **Roll back batch**. Verify that the batch disappears from operations, the audit remains, and unrelated records are preserved. Test that changing a booking or recording a payment afterward blocks rollback.

## Production and final import

1. Complete staging verification with a matching schema and retain the signed-off preview totals. Schedule the rollout and take a production Supabase backup.
2. Verify the production project identifier and migration history. Apply any pending migrations through version 044 in order, and deploy the reviewed commit to production Render. Migration 042 corrects the displayed reference on earlier version-40 imports where the padded reference can be claimed safely. Existing UUIDs, search aliases, manual reference edits, and claims owned by another booking remain intact. Reference changes appear in the booking audit history and count as edits for the existing batch rollback guard. Migration 044 frees numbers still held by deleted bookings and applies the same rule to future deletions.

   ```powershell
   npm exec -- supabase db push --dry-run --skip-vault --remote=PRODUCTION_PROJECT_REF
   npm exec -- supabase db push --skip-vault --remote=PRODUCTION_PROJECT_REF
   ```
3. Export the latest source files again. Confirm the production MYT cutoff. An authorized administrator runs **Run dry run** and reconciles blocked and changed rows, warnings, completed totals, open balances, current parking and upcoming operations.
4. Review the ready and excluded counts. The authorized administrator types **IMPORT** and starts the import. Save the batch ID and validation report securely. After import, check all four operational views and confirm the ledger's undisclosed historical dates remain blank.

## Verify imported booking references

After migration 042, you can review any previously imported booking that still has a different displayed reference. Run this read-only query in Supabase SQL Editor.

```sql
select b.legacy_booking_id as csv_booking_id, b.reference as current_reference,
       expected.reference as padded_reference
from public.bookings b
join public.legacy_import_batches batch on batch.id = b.legacy_batch_id
cross join lateral (select booking_private.format_booking_reference(
  booking_private.legacy_reference_number(b.legacy_booking_id)) as reference) expected
where batch.version >= 40 and b.reference is distinct from expected.reference
order by b.legacy_booking_id;
```

## Production rollback

Open the affected batch in **Import history**. Read the resulting impact, type the exact batch UUID, and select **Roll back batch**. The transaction removes only records written by that batch and verifies that later operational changes are absent. A booking updated, assigned, paid, deleted or otherwise changed after import blocks batch rollback. For a blocked production batch, keep the audit trail and reconcile affected bookings individually with the administrator and payment records. A successful rollback releases the deleted bookings' references.
