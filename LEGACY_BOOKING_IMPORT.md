# Legacy customer booking migration

The authoritative input is import-data/amanvilla_final_import.csv. The staff review CSV is for verification only. Both are ignored by Git. The script reads the approved export without editing it or opening the Google Sheet.

| CSV fields | Where they go |
| --- | --- |
| legacy_booking_id, source_sheet_row, register_row | Unique searchable legacy reference, with both source row numbers in the immutable review data |
| customer_name, phone_primary, phone_secondary, phone_original | Staff-created guest booking contacts and original contact response in the review data |
| original_submission_at | Original submission and booking creation timestamp. Batch timestamp identifies the import time. |
| checkin_at, checkout_at, parking_type, parking_quantity | Confirmed booking with its scheduled interval and one parking vehicle row per space |
| vehicle_details | Original description in review data, with identifiable plates on vehicle rows |
| Departure and return route, pickup, flight, passenger and luggage fields | Separate shuttle jobs and original leg responses, with route IDs resolved in the target database |
| parking_fee_myr, departure_fee_myr, return_fee_myr, shuttle_fee_myr, discount_myr, agreed_price_myr, price_source_row | Historical price snapshot. Agreed total also populates the booking amount if present. |
| booking_status, pricing_policy, payment_status, review_flags, customer_notes | Confirmed legacy booking, unknown payment, individual review flags and customer notes |

The parking timeline already counts booking vehicle rows, so unknown plates can stay blank. Scheduled dates provide occupancy intervals. An administrator verifies actual arrival and departure separately. The script accepts checkouts on or after 27 November 2026 in Malaysia, including any time on that date. One original submission timestamp uses spreadsheet formatting and is parsed in Malaysia time. The original text remains in the source copy.

Imported jobs need review before dispatch. For new shuttle requests, unverified future legs hold overlapping vehicle windows plus the positioning margin. A missing pickup holds the booking’s Malaysia-local date span through the end of its checkout day until resolved. The dry run reports a passenger lower bound and a provisional plan against existing verified commitments using the physical vehicle profiles and route buffers. It flags overlapping imported legs for staff because the final luggage and vehicle requirements are uncertain. Parking-only requests keep using the existing parking availability checks. Use **Bookings → Legacy review → Capacity conflict or hold** to find records needing capacity review.

The original price stays in the source copy. Use **Bookings → Legacy booking review** to verify a missing price or explicitly approve a revised price with a reason. Staff record and verify actual transactions through **Payments**, then mark the imported payment history verified. An agreed amount with unverified payment history has no confirmed balance. Operational edits and dispatch preserve the agreed price.

## Production project and schema

The target is **AmanVillaParking** with project reference **nyxrzrernaobwiasbnht**. The production dry run confirmed that the live inspection function is installed and the booking count is zero. Continue from the current schema. If checking from a different environment, confirm migration **031** is present before using this application version. The schema file creates the import workflow without importing customer records. Keep the existing migration history and back up production before cutover.

Production test booking cleanup is complete. The import preserves administrators, driver records and schedules, shuttle fleet and capacity profiles, locations and routes, parking capacity rules, and all pricing and application settings. Use the [configuration baseline query](supabase/schema-audit/verify-legacy-import-configuration.sql) before and after cutover to compare counts and fingerprints without listing personal records.

## Configure the local importer

Use Node 22.18 or newer. In Supabase, open **AmanVillaParking → Settings → API Keys** and copy the server-side **Secret** key beginning with **sb_secret_**. If the repo's **.env.local** already has **SUPABASE_SECRET_KEY** for the same Supabase project URL, that existing key also works. Create **.env.legacy-import** at the repository root with exactly these two production entries. Replace the second-line placeholder with the actual key locally.

```dotenv
LEGACY_PRODUCTION_PROJECT_REF=nyxrzrernaobwiasbnht
LEGACY_PRODUCTION_SECRET_KEY=<production sb_secret_ key>
```

Keep this file and **import-data/** out of Git. The importer reads the key locally and connects to the exact project reference on the command line. The existing Render environment variables are sufficient for the web application.

## Read-only production dry run

```powershell
node --env-file=.env.legacy-import scripts/legacy-booking-import.mjs --input import-data/amanvilla_final_import.csv --target production --project nyxrzrernaobwiasbnht --write-review
```

With no **--apply** argument the CLI calls only **inspect_legacy_booking_import**, a read-only PostgreSQL function, and exits before the write RPC. The optional report stays in **import-data/**. PostgreSQL tests also call the inspection function inside a read-only transaction.

The first production dry run validated **110** records with **zero blockers**, six uniquely mapped directional routes, six eligible vehicles, and no parking capacity conflicts or missing parking rules. It flagged **44** shuttle legs for potential capacity conflicts. All **215** legs have unverified luggage, with **18** also missing passenger counts. The scheduled parking period for **AVP-0061** had ended by the run. The original approved set still contains 110 records. Recheck the live report immediately before cutover and explicitly approve retaining all approved ended periods. The checksum was:

```text
3d3228c2e40b79c4f50ddb1abc344633a139bc113092d0e73a73a2f4a85030dd
```

## GitHub, Render and approved apply

1. Review the production report first. When authorizing cutover, record the current Render commit and take a production database backup. In Render, set the service's **Auto-Deploy** setting to **Off** before pushing or merging the reviewed application changes.
2. Push the reviewed commit to GitHub with the application code, migration and scripts. Before staging the commit, verify **.env.legacy-import** and **import-data/** are ignored and untracked. Confirm production already has the matching migration **031**. If it is absent, apply the verified schema migration before deploying the application.
3. In Render, use **Manual Deploy → Deploy a specific commit** and select that exact GitHub SHA. Verify production admin sign-in, the bookings list, and the existing configuration before importing.
4. After explicit approval of the dry-run results, use the UUID of an active production AmanVilla administrator from **Authentication → Users**. The command below keeps all 110 approved rows, including scheduled periods that have ended. Substitute the administrator UUID. Use **--include-ended** only after approving that inclusion, and use the checksum from the reviewed dry run if the source is ever explicitly revised.

```powershell
node --env-file=.env.legacy-import scripts/legacy-booking-import.mjs --input import-data/amanvilla_final_import.csv --target production --project nyxrzrernaobwiasbnht --operator <production-admin-uuid> --accept-checksum 3d3228c2e40b79c4f50ddb1abc344633a139bc113092d0e73a73a2f4a85030dd --apply --confirm-production nyxrzrernaobwiasbnht --include-ended
```

5. Save the batch UUID. Run the [read-only reconciliation SQL](supabase/schema-audit/verify-legacy-booking-import.sql) in production SQL Editor before making operational edits. A complete first batch is 110 confirmed bookings, 128 vehicle rows, 106 covered bookings, 4 uncovered bookings, 109 departure legs, 106 return legs, 33 matched prices, 77 unverified prices, 110 unknown payment states, 0 payments, 0 assignments, and an empty mismatches array. Compare the settings baseline again. Confirm the admin app can find legacy references and that unverified shuttle jobs stay outside Dispatch.

### Reconcile or roll back a specific batch

Reconciliation is read-only. A rollback requires separate approval and refuses the entire batch if a record was paid, assigned, reviewed, amended, checked in, or checked out. Audit and batch history remain. A successful rollback retires its checksum. A failed apply can be safely retried with the same file after correcting the underlying cause.

```powershell
node --env-file=.env.legacy-import scripts/legacy-booking-import.mjs --target production --project nyxrzrernaobwiasbnht --reconcile <batch-uuid>
```
