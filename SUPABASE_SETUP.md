# Supabase database setup

This guide covers the database migrations and staff authentication.

## 1. Create the project

1. In Supabase, create a project and select the nearest region.
2. Open **Project Settings > Database** and confirm a PostgreSQL database is available.
3. Open **SQL Editor**.

## 2. Apply migrations

Run the SQL files in filename order:

1. `supabase/migrations/202611220001_create_core_schema.sql`
2. `supabase/migrations/202611220002_atomic_operations_and_rls.sql`
3. `supabase/migrations/202611220003_assignment_and_capacity_hardening.sql`
4. `supabase/migrations/202611220004_staff_auth.sql`
5. `supabase/migrations/202611220005_public_booking.sql`
6. `supabase/migrations/202611220006_admin_bookings.sql`
7. `supabase/migrations/202611220007_parking_availability.sql`
8. `supabase/migrations/202611220008_payment_management.sql`
9. `supabase/migrations/202611220009_shuttle_resources.sql`
10. `supabase/migrations/202611220010_shuttle_dispatch.sql`
11. `supabase/migrations/202611220011_operations_dashboard.sql`
12. `supabase/migrations/202611220012_driver_portal.sql`
13. `supabase/migrations/202611220013_driver_portal_access.sql`
14. `supabase/migrations/202611220014_shuttle_routes.sql`
15. `supabase/migrations/202611230015_route_based_dispatch.sql`
16. `supabase/migrations/202611230016_guest_shuttle_flight_numbers.sql`
17. `supabase/migrations/202611230017_driver_trip_start_end.sql`
18. `supabase/migrations/202611240018_booking_availability_pricing.sql`
19. `supabase/migrations/202611240019_shuttle_route_fares.sql`
20. `supabase/migrations/202611250020_elapsed_parking_and_booking_contacts.sql`
21. `supabase/migrations/202611250021_admin_booking_sorting.sql`
22. `supabase/migrations/202611250022_admin_invitations.sql`
23. `supabase/migrations/202611250023_admin_access_removal.sql`
24. `supabase/migrations/202611250024_shuttle_vehicle_pricing.sql`
25. `supabase/migrations/202611250025_dispatch_staffing_queue.sql`
26. `supabase/migrations/202611260026_vehicle_booking_availability.sql`
27. `supabase/migrations/202611260027_shuttle_transfer_preferences.sql`
28. `supabase/migrations/202611260028_transfer_preferences_all_routes.sql`
29. `supabase/migrations/202611260029_scheduled_parking_pricing.sql`
30. `supabase/migrations/202611260030_admin_invitation_resend.sql`
31. `supabase/migrations/202611270031_legacy_booking_import.sql`
32. `supabase/migrations/202611270032_exclude_historical_shuttle_staffing.sql`
33. `supabase/migrations/202611290033_use_current_route_timing_for_dispatch.sql`
34. `supabase/migrations/202611290034_load_dispatch_job_without_vehicle_planning.sql`
35. `supabase/migrations/202611290035_sequential_booking_references.sql`

See [Legacy booking import](LEGACY_BOOKING_IMPORT.md) for the production dry run, approval, deployment, and reconciliation steps for the approved legacy dataset.

See [Booking reference rollout](BOOKING_REFERENCE_ROLLOUT.md) before applying migration 035 to existing bookings.

You can run each file in the Supabase SQL Editor. Confirm there are no red errors. Do not mark it complete until every statement reports success.

## 3. Supabase CLI alternative

The repository includes the Supabase CLI. Check the linked project and pending migrations before pushing:

```powershell
npx supabase login
npx supabase link --project-ref <project-ref>
npx supabase db push --dry-run
npx supabase db push
```

Never add `SUPABASE_SERVICE_ROLE_KEY` to browser code or `NEXT_PUBLIC_*` variables.

## Scheduled parking pricing and long-stay discount rollout

Migration 029 adds scheduled rates and date ranges to existing discount tiers. Current standard rates, booking records, and price snapshots carry forward. Existing discounts become **All time**. A booking still has one parking type for all its vehicles.

1. Open the **staging** Supabase project and verify its project reference before running SQL. Start from a staging schema through migration 028. If staging is behind, verify which migrations are pending and apply those in filename order first.
2. Open `supabase/schema-audit/verify-scheduled-parking-pricing.sql`. Run its first query by itself. It must return zero rows. If duplicate enabled tiers are listed, use the existing Pricing page to decide which tier stays enabled for each threshold and disable the others to preserve their records. Run the last query separately to record the baseline snapshot counts and totals.
3. In the staging SQL Editor, paste `begin;`, the entire contents of `supabase/migrations/202611260029_scheduled_parking_pricing.sql`, and then `commit;` in one query. Run it and check for errors. If your staging migration history is managed by the CLI, use the linked staging project's `npx supabase db push --dry-run` instead, verify the pending versions, then run `npx supabase db push`. Use one method.
4. Run the verification file in the staging SQL Editor. Check that the scheduled-rate table and RLS policies exist, existing discounts show `all_time`, the overlapping-promotion query is empty, and the legacy snapshot counts and totals match the baseline. SQL Editor execution does not record migration history. Reconcile the verified version through the project's established process before a later CLI push.
5. Run the matching application against staging. In **Pricing & Discounts → Scheduled parking rates → Add scheduled rate**, enter **December Special**, **Uncovered**, **RM 7.00**, **1 December 2026** through **31 December 2026**, and enable it. For the worked examples, set the staging standard rates to RM 10 covered and RM 8 uncovered. Check that December uses the scheduled rate, a December–January stay splits rates, and covered rates stay independent. Add a 10-day date-limited discount to verify that only in-range billable periods receive it. Change a promotion after submitting a request and verify that confirming it requires agreement to the revised quote. Open an already confirmed booking and verify its snapshot still shows the agreed price.
6. After approval for production, back up the live Supabase database and repeat the project-reference check, migration-history check, and read-only preflight on the live project. Apply only pending verified migrations, including 029, then run the read-only checks before deploying the matching app to Render. Smoke-test pricing and a saved booking. Create production promotions from the Pricing page when ready.

The pricing function uses the Malaysia-local start date of each rounded-up 24-hour period. It selects the scheduled rate before applying the highest eligible minimum-day discount. A date-limited tier wins against an all-time tier with the same minimum. Existing maximum-day limits still apply. Discounts are rounded half-up to the nearest sen on each consecutive run of identical rate and discount rules, including vehicle quantity. This preserves the existing subtotal-based rounding for stays with a single rate and discount. Quote revisions store those groups, their rules and dates, and the original quote timestamp in the existing snapshot record.

## 4. Development seed users

The seed requires exactly these five existing Auth users:

- `chingyueng.chong@gmail.com` — admin
- `nur@amanvilla.example` — customer
- `ahmad@amanvilla.example` — driver
- `daniel@amanvilla.example` — customer
- `nurul@amanvilla.example` — driver

Do not use the seed to create users or change passwords. The seed looks up every profile UUID through `auth.users.email` and raises an explicit error if an email is missing or duplicated.

To run it safely:

1. Confirm the database is a development or disposable database.
2. Open **Supabase Dashboard > SQL Editor**.
3. Open `supabase/seed.sql` locally and copy its complete contents into a new SQL Editor query.
4. Run the query once. It may be rerun in development; no Auth records are created or modified.
5. Verify roles and dependencies with:

```sql
select u.email, p.role, p.full_name
from auth.users u
join public.user_profiles p on p.id = u.id
where u.email in (
  'chingyueng.chong@gmail.com',
  'nur@amanvilla.example',
  'ahmad@amanvilla.example',
  'daniel@amanvilla.example',
  'nurul@amanvilla.example'
)
order by u.email;

select b.reference, b.status, customer.email
from public.bookings b
join public.user_profiles customer on customer.id = b.customer_profile_id;
```

## 5. Verify the migration

Use the Supabase Table Editor or SQL Editor to verify:

- 100 covered and 100 uncovered capacity rows/rules exist effective 2020-01-01
- All 12 application tables exist
- RLS is enabled
- Anonymous users cannot select from private tables
- PostgreSQL enums and indexes exist

Recommended verification queries:

```sql
select parking_type, capacity, effective_from, effective_to
from public.parking_capacity_rules
order by parking_type, effective_from;

select tablename, rowsecurity
from pg_tables
where schemaname = 'public'
order by tablename;

select id, reference, status, parking_type
from public.bookings;
```

## 6. Test atomic operations

- Confirm through the admin booking detail page or `public.admin_booking_transition` as an authenticated admin.
- Confirm bookings across overlapping intervals and verify the capacity count is not exceeded.
- Attempt concurrent confirmations and verify one or both transactions fail with a clear capacity error rather than overbooking.
- Create overlapping shuttle assignments and verify the exclusion constraints reject them.
- Test a job crossing midnight and a driver unavailability interval spanning midnight.

## 7. Configure staff authentication

Use `.env.example` for the variable names. Store development values in `.env.local` and deployment values in your hosting provider's environment settings.

- Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from your project. An existing `NEXT_PUBLIC_SUPABASE_ANON_KEY` also works.
- Set `APP_ORIGIN` to the deployment's HTTPS origin, or `http://localhost:3000` for local development.
- Set `SUPABASE_SECRET_KEY` only in the server environment. It is used to send staff invitations and sign the short-lived setup cookie. Profile, roster, and trip queries use the signed-in session and database permissions.

In **Authentication > Configuration**, turn off **Allow new users to sign up**. Keep the email provider enabled. Public visitors can still open `/book` without an account. Staff roles come from `public.user_profiles`.

In **Authentication > URL Configuration**, set the shared project's **Site URL** to `https://amanvillaparking.onrender.com` with no trailing slash. Add these exact **Redirect URLs**:

- `https://amanvillaparking.onrender.com/auth/invite`
- `https://amanvillaparking.onrender.com/auth/invite/recovery`
- `http://localhost:3000/auth/invite`
- `http://localhost:3000/auth/invite/recovery`

Set Render's `APP_ORIGIN=https://amanvillaparking.onrender.com` and the local `.env.local` value to `APP_ORIGIN=http://localhost:3000`. For a separate local Supabase project, set its Site URL to `http://localhost:3000` so Dashboard invitations go there as well. Use the same hostname when issuing and opening a local invitation.

In **Authentication > Email Templates > Invite user**, set the subject to **Your AmanVilla staff invitation** and replace the full body with:

```html
<h2>You're invited to AmanVilla</h2>
<p>Open your invitation to set your staff password.</p>
{{ if or (eq .RedirectTo "https://amanvillaparking.onrender.com/auth/invite") (eq .RedirectTo "http://localhost:3000/auth/invite") }}
<p><a href="{{ .RedirectTo }}?token_hash={{ .TokenHash }}">Accept invitation</a></p>
{{ else }}
<p><a href="{{ .SiteURL }}/auth/invite?token_hash={{ .TokenHash }}">Accept invitation</a></p>
{{ end }}
<p>If you weren't expecting this email, you can ignore it.</p>
```

In **Reset password**, use the subject **Set or reset your AmanVilla password**. This template sends confirmed, passwordless administrators to the same setup screen and keeps the standard Supabase link for other password resets:

```html
{{ if or (eq .RedirectTo "https://amanvillaparking.onrender.com/auth/invite/recovery") (eq .RedirectTo "http://localhost:3000/auth/invite/recovery") }}
<h2>Finish setting up your AmanVilla account</h2>
<p><a href="{{ .RedirectTo }}?token_hash={{ .TokenHash }}">Continue password setup</a></p>
{{ else }}
<h2>Reset your password</h2>
<p><a href="{{ .ConfirmationURL }}">Reset password</a></p>
{{ end }}
<p>If you weren't expecting this email, you can ignore it.</p>
```

For a staging domain, add its matching exact URLs to the allow list and to the appropriate template conditions before testing. Configure custom SMTP for production and turn off Auth email link tracking. The confirmation page consumes the token only after the recipient presses **Accept invitation**. Keep invitation URLs private and redact query strings for both invitation paths in request logs and analytics.

After migration 030 and the matching app deployment, open **Administrators** and use **Resend invitation** beside a user marked **Password setup pending**. An unconfirmed user receives a fresh invite. A confirmed user who still lacks a password receives a setup recovery link for the same account. Have the recipient open the latest link, set and confirm a password, sign out, and verify email/password sign-in. Existing emails keep their original URLs.

## 8. Bootstrap the first admin

1. Apply the migrations and complete the Auth settings above.
2. As the Supabase project owner, go to **Authentication > Users** and invite your own verified staff mailbox. Copy the user's UUID from the Dashboard. If you already have a verified Auth account for that mailbox, use its UUID and existing password.
3. In the Dashboard SQL Editor, replace the example UUID and display name below. Check that the UUID belongs to your mailbox before running the statement. It returns one row on successful bootstrap. If an admin profile already exists, manage access through that admin or the project owner.

```sql
insert into public.user_profiles (id, email, full_name, role, is_active)
select u.id, lower(btrim(u.email)), 'AmanVilla Administrator', 'admin', true
from auth.users u
where u.id = '00000000-0000-0000-0000-000000000000'::uuid
  and u.email is not null
  and (u.email_confirmed_at is not null or u.invited_at is not null)
  and not exists (select 1 from public.user_profiles where role = 'admin')
returning id, role, is_active;
```

4. Open the invitation from your mailbox, accept it, and set your password. For an existing account with a password, sign in at `/login`. Confirm that you arrive at `/admin`. Bootstrap uses Dashboard access and requires no API key or password in SQL.

New administrator and driver creation controls are temporarily hidden in AmanVilla. To add an administrator manually, the Supabase project owner can verify the invited account under **Authentication → Users** and provision its profile from SQL Editor. Use the insertion above with the verified user's UUID and email, omitting the first-admin-only `not exists` clause and adding `on conflict (id) do nothing` before `returning`. The recipient can use the Auth email and `/auth/invite` setup from Section 7.

Migration 023 enables **Remove access** for other active administrators. It deactivates the app profile and records the change in the audit log. Auth accounts and historical records are preserved. An admin cannot remove their own access or the last active admin account.

## 9. Invite drivers and verify access

Open **Admin > Drivers**, add the driver's name and licence number, then open the driver record and send an invitation to their staff email. The driver accepts the email invitation, sets a password, and lands at `/driver`. The driver sees assigned trips, the pickup and destination, and the rider's name and phone. Deactivation removes trip access and flags upcoming assignments for reassignment.

If an invitation was sent but linking failed, verify the recipient and Auth user ID in **Authentication > Users**. As project owner, link that user to the existing active driver in one transaction. Use the project's password recovery process if setup has expired.

```sql
begin;
with linked_profile as (
  insert into public.user_profiles (id, email, full_name, phone, role)
  select u.id, lower(btrim(u.email)), d.full_name, d.phone, 'driver'
  from auth.users u cross join public.drivers d
  where u.id = '00000000-0000-0000-0000-000000000001'::uuid
    and u.invited_at is not null
    and d.id = '00000000-0000-0000-0000-000000000002'::uuid
    and d.profile_id is null and d.is_active
  returning id
)
update public.drivers set profile_id = linked_profile.id
from linked_profile
where drivers.id = '00000000-0000-0000-0000-000000000002'::uuid;
commit;
```

Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, and `npm run test:routes`. The database tests apply the migrations to embedded PostgreSQL. The route tests run the production build against a local mock Auth and Data API. For deployment verification, test an invitation in staging and check assignment isolation using two distinct driver accounts.

## 10. Enable public booking

Apply migration `202611220005_public_booking.sql` and set `SUPABASE_SECRET_KEY` in the app's server environment. This key lets the booking server actions call the restricted availability and submission functions. Public visitors need no Auth account. In the database, the existing `pending_confirmation` status is shown to customers as **Pending Review**.

On Vercel, the app uses `x-vercel-forwarded-for`. On other hosts, set `BOOKING_CLIENT_IP_HEADER` to a header your trusted ingress overwrites with the connecting IP and prevents visitors from supplying directly. Requests without a usable IP share a fallback limit. The database also limits submissions by a keyed hash of the normalized phone number.

The form displays bilingual booking terms and a short privacy notice, recorded as `booking-v1` on acceptance. Review that copy against AmanVilla's published terms and privacy practices before launch. Verify a submission in staging, including the receipt and the absence of any assigned bay or payment record.

## 11. Enable admin booking management

Apply migration `202611220006_admin_bookings.sql`, then sign in as an admin and open `/admin/bookings` to manage reservations. **New booking** opens the shared booking form at `/book`. Submitted requests start in Pending Review. Confirming reserves parking, checking in keeps that reservation, and cancellation or checkout releases it. Review any shuttle warning in the confirmation dialog. If a requested schedule change conflicts with a linked assignment, the prior schedule stays in place and the booking displays a warning. The detail page displays existing payments and the latest 100 recorded changes.

## 12. Enable parking availability management

Apply migration `202611220007_parking_availability.sql`, then open `/admin/parking` as an admin. Fresh databases start at 100 covered and 100 uncovered spaces. Existing rules keep their values. Changes scheduled for a future date start at midnight Malaysia time. Changes dated today take effect immediately, and past dates are protected. Capacity changes and booking confirmations share a database lock for each parking type.

Run `npm run test:concurrency` for the independent-session test. It starts an embedded PostgreSQL server on localhost with a temporary database. On Unix, run it under a non-root account.

## 13. Enable payment management

Apply `202611220008_payment_management.sql`. In the booking detail page, set the total, record payments, deposits, or refunds, and verify each entry. The dashboard balance uses verified net funds and the total set on each booking. For existing records, the migration derives the MYT payment date from their original creation time. Existing bookings start with an unset total.

Use a reversal to correct a verified entry and a refund to record money returned to a customer. Both preserve the original ledger. The booking lifecycle continues through the separate booking controls.

## 14. Enable driver and fleet management

Apply `202611220009_shuttle_resources.sql`. Manage roster profiles and driver login invitations from `/admin/drivers`. Manage capacities, maintenance, and vehicle schedules from `/admin/vehicles`. Passenger seats exclude the driver. Working rules use Malaysia time and can span midnight. Leave and maintenance flags are read from the full assignment interval and clear when availability is restored. Deactivation preserves linked assignments and displays which upcoming trips need reassignment.

For dispatch integration, use `readDispatchResources` with a complete start and end interval and an optional job ID to exclude its existing assignments from conflict checks. `DriverSelector` and `VehicleSelector` consume the returned options. The database rechecks availability when a resource is assigned.

## 15. Enable shuttle dispatch

After applying the migrations through 015, open `/admin/dispatch`. Departure and return jobs use the requested pickup and route settings from the booking. Check availability and select one driver for each vehicle before saving. Existing unpaired assignments display as partially staffed until corrected. Capacity overrides require a written reason in the booking's audit history. A scheduling conflict always blocks the save.

## 16. Enable the operations dashboard

Apply `202611220011_operations_dashboard.sql`, then open `/admin` as an admin. Live parking and today’s movements use Malaysia time. Pending booking and payment counts are whole-system queues, while shuttle counts use the selected date range. The planner shows a Monday–Sunday week and applies the chosen driver time window to each day. Its 14-day demand view marks configured parking types at 85% projected demand or higher, including pending requests.

## 17. Enable the driver portal

Apply migrations through `202611230017_driver_trip_start_end.sql`, assign a driver and vehicle pair in Dispatch, then sign in as the linked driver to open `/driver`. Schedules refresh every 30 seconds while visible, on focus, and on demand. Dispatch shows driver problem and delay reports on each job. Drivers use **Start trip** and **End trip** for their own assignments. A shared job completes after every active pair completes. Started trips remain visible and updateable if they run past midnight and their scheduled end. Legacy incomplete pairs need a dispatcher to complete their driver and vehicle assignment before progress can be recorded.


## Managed shuttle routes

Apply migration 014 only after the project is reconciled through 013. In the admin sidebar,
open **Shuttle routes** to add locations or manage each direction separately. The six initial
pairs use starting travel estimates of 20 minutes for KLIA T1, 25 for KLIA T2, and 10 for ERL
Salak Tinggi, plus a 10-minute dispatch buffer. Review these values before operational use.

The customer sees an estimated arrival based on travel time. With migration 015, the
requested pickup is the only time entered for a managed shuttle. Dispatch checks driver and
vehicle availability from that pickup until the end of the route duration plus the buffer.
The database calculates the same interval again when assignments are saved.

Existing jobs and assignments keep their stored operational intervals. If a pickup changes
after assignment, dispatch shows the proposed interval and keeps the existing reservation
until staff save updated assignments. A legacy job without a saved interval needs an active
route and requested pickup before it can be assigned. New managed jobs keep their route
settings even if the route is later edited or disabled.

## Booking availability and pricing

Migration 018 adds the aggregate booking calendar, rates and discounts, and append-only booking quote revisions. Migration 019 adds a fare for each directional shuttle route. Neither migration backfills or recalculates saved booking quotes. Existing routes start without a fare because the former shared rates cannot determine the correct fare for each route.

Test on a local or staging database first. After approval to update the live project, verify which migrations are already applied and take a backup. If the project is through 017, apply 018, then 019. If 018 is already applied, only apply 019. In the correct project's Supabase SQL Editor, run each pending file in order with its complete contents between `begin;` and `commit;`. A SQL Editor run does not record the migration in CLI history. Verify the schema first and use the project's established history-reconciliation process before any later CLI push.

Run this read-only check after applying 019. All columns should be true.

```sql
select
  to_regclass('public.booking_rates') is not null as rates_table,
  to_regclass('public.long_stay_discounts') is not null as discounts_table,
  to_regclass('public.booking_price_snapshots') is not null as snapshots_table,
  to_regprocedure('public.booking_calendar(date,public.parking_type)') is not null as calendar_rpc,
  to_regprocedure('public.preview_booking_quote(public.parking_type,timestamptz,timestamptz,integer,uuid,uuid,boolean,boolean)') is not null
    as quote_rpc,
  exists (select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'shuttle_routes' and column_name = 'fare_myr') as route_fare;
```

Deploy the matching application build, sign in as an admin, and open **Pricing → Edit rates** to enter the two daily parking rates. Manage long-stay discount tiers on the same page. Then open **Shuttle Routes → Edit** for each directional route and set its **Fare per trip (MYR)**. Enter zero only when a service is intentionally free. An unpriced route cannot be included on a new booking. In staging, check the quoted parking days, discount, and total for bookings with different outbound and inbound fares.

The calendar uses each local day's peak occupancy and lowest remaining capacity. Review checks the full selected interval. From migration 020 onward, new quotes bill for elapsed 24-hour periods and round partial periods up. Only the parking subtotal is discounted, and half-sen discounts round up to the nearest sen. Admins review and approve revised quotes as part of saving pricing changes. The original quote, existing payments, and manually adjusted amounts due are preserved.

### Shuttle pricing per required vehicle

Migration 024 uses each directional route’s existing MYR fare per vehicle per trip. Apply it to a staging database through migration 023 and test with the matching application build. In **Shuttle Management → Vehicles**, configure each active vehicle’s passenger, large-suitcase, and small-suitcase capacities. Existing vehicles start with a small-suitcase capacity of zero. In **Shuttle Management → Routes**, verify the directional fares under the new unit and enter RM 0.00 for intentionally free service.

Test a booking that needs multiple vehicles in one direction and one vehicle in the other. Check that changing assignments leaves the saved quote intact. Verify the revised quote with the customer before approving a change to passenger or luggage counts. Each leg’s demand, vehicle counts, fare, and charge are saved in the quote snapshot. Both legs share its timestamp.

Apply 024 to the live project only after approval, verification of the existing migration history, and a backup. Coordinate application deployment with the migration because it replaces the quote and vehicle-saving RPC signatures.

### Staging verification for vehicle-only shuttle booking

1. Apply pending migrations through 026 to staging in order, then run the matching app. Migration 026 copies each vehicle’s current capacities into its Standard profile. In **Shuttle Management → Vehicles**, verify that C, H, A and N match the fleet records before editing them. Use the confirmed Standard capacities and add an **Extended seating** profile of 6 passengers, 2 large suitcases and 1 small suitcase on A and N.
2. With a MYR 30 KLIA fare, request 6 passengers, 2 large suitcases and 1 small suitcase. Verify MYR 30 with A or N available, MYR 60 with C and H available, and an unavailable result with only C. Repeat with drivers off shift or on leave. Confirm a booking without assigning drivers.
3. Submit two requests for the same interval when only one vehicle can cover the trip. Confirm one and verify the other stays pending. Cancel the confirmed request and try the second again. Check that overlapping departure and return trips require separate vehicles and that travel time and buffers are considered.
4. Put A and N into maintenance after a MYR 30 quote is submitted. Verify that confirmation requires approval of the revised MYR 60 quote. For an already confirmed booking, change driver availability and verify the agreed price and confirmation status.
5. In Dispatch, assign a vehicle and its profile with the driver blank. The trip should remain in **Needs staffing**. Assign an available driver, then verify that Dispatch blocks overlapping driver assignments.

Repositioning uses configured directional route times and buffers. Legacy locations without a configured transfer retain interval-only enforcement. The planner checks flexible fleet capacity at confirmation and records physical assignments in Dispatch.

### Airport transfer preferences

Apply pending migrations through 028 in the staging project and use the matching application build. Run `supabase/schema-audit/verify-transfer-preferences.sql` in the staging SQL Editor. Migration 028 makes transfer arrangements available on every shuttle route and removes the route-level setting. Existing saved arrangements are preserved.

1. On **New booking**, check that KLIA and ERL shuttles offer both arrangements in each direction. Parking-only requests omit the choices.
2. Try one then three parked vehicles. Select a recommended arrangement and verify the proposed shuttle passenger count. Edit passengers and luggage, switch choices, and confirm your edits return when you switch back.
3. With RM 30 configured per shuttle vehicle, compare a 6-passenger, 4-large, 2-small load with the one-passenger alternative. Check that savings appear only for a cheaper feasible alternative. Block vehicles and try again with two overlapping shuttle legs. The original request must stay blocked until a feasible arrangement is explicitly chosen.
4. Submit a request, inspect its arrangement in Bookings and Dispatch, then confirm it. Open the trip as its assigned driver. Amend a confirmed booking with a different load and verify the revised quote requires approval and the original quote remains in history. Open a historical booking and check that its arrangement shows **Not specified**.

For production, wait for approval, verify which migrations are already recorded, and back up the database. Apply only the pending migrations in order, then deploy the matching Git revision to Render. Run the same read-only checks before taking bookings with the new form.

### Staging upgrade for 24-hour pricing and secondary contact numbers

1. Open the **staging** project and take a backup. Verify its migration state. If it is through 018, apply migration **019** first to add route fares. If 019 is already applied, start at 020.
2. In that project's SQL Editor, paste the entire `supabase/migrations/202611250020_elapsed_parking_and_booking_contacts.sql` between `begin;` and `commit;` and run it once. Skip all already applied migrations.
3. Run the read-only check below. Every result should be true. If you applied via SQL Editor, reconcile the verified versions before a future CLI push.

```sql
select
  exists (select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bookings'
      and column_name = 'secondary_phone' and is_nullable = 'YES') as secondary_phone_column,
  coalesce(position('rounded_24_hour' in pg_get_functiondef(
    to_regprocedure('booking_private.booking_quote(public.parking_type,timestamptz,timestamptz,integer,boolean,boolean,boolean)')
  )) > 0, false) as elapsed_billing,
  coalesce(position('case when state.value = ''active'' then b.secondary_phone' in pg_get_functiondef(
    to_regprocedure('public.driver_portal_schedule()')
  )) > 0, false) as assigned_driver_contact_projection;
```

4. Point the updated app at staging and verify a 24-hour stay and a 24½-hour stay quote one and two days respectively. Create a booking with a secondary number, then verify it in the admin booking record and with its assigned driver. Verify an older booking still shows its saved quote.
