import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { importOptions } from "../scripts/legacy-booking-import.mjs";
import { headers, malaysiaTimestamp, validateImport } from "../scripts/legacy-booking-source.mjs";

const base = {
  legacy_booking_id: "AVP-1001", source_sheet_row: "2", register_row: "2", customer_name: "Synthetic fixture",
  phone_primary: "+60123456789", phone_original: "012 3456789", phone_secondary: "+6581234567",
  original_submission_at: " 17-Oct-2026 10:33", checkin_at: "2028-12-01T08:00:00+08:00", checkout_at: "2028-12-05T20:05:00+08:00",
  parking_quantity: "2", parking_type: "covered", vehicle_details: "ABC123, MPV", booking_status: "confirmed",
  payment_status: "unknown", pricing_policy: "legacy", customer_notes: "Tetamu \"régulier\",\nbaris kedua",
};
const fakeDate = new Date("2026-11-27T00:00:00+08:00");
const csv = (...rows) => Buffer.from("\ufeff" + headers.join(",") + "\r\n" + rows.map(row =>
  headers.map(h => '"' + String(row[h] ?? "").replaceAll('"', '""') + '"').join(",")).join("\r\n"));
const read = (...rows) => validateImport(csv(...rows), null, fakeDate);

test("legacy CSV keeps Malaysia dates, Unicode, unknown quantities and exact price components", () => {
  const trip = {
    ...base, departure_route: "KLIA_T1", departure_pickup_at: base.checkin_at, departure_passenger_original: "1–4",
    return_route: "ERL", return_pickup_at: "2028-12-05T16:30:00+08:00", return_passenger_original: "45932",
    return_passengers: "8", return_passenger_basis: "range_upper", return_flight_number: "MH42",
    parking_fee_myr: "22.10", departure_fee_myr: "6.00", return_fee_myr: "12.50", shuttle_fee_myr: "18.50",
    discount_myr: "3.60", agreed_price_myr: "37.00", price_source_row: "12",
  };
  const r = read(trip);
  assert.deepEqual(r.errors, []);
  const [b] = r.bookings;
  assert.equal(b.notes, base.customer_notes);
  assert.equal(b.submitted, "2026-10-17T10:33:00+08:00");
  assert.equal(b.secondaryPhone, "+6581234567");
  assert.deepEqual(b.plates, ["ABC123"]);
  assert.equal(b.quantity, 2);
  assert.deepEqual(b.legs.map(j => [j.passengers, j.passengerBasis, j.large, j.small]), [[4, "range_upper", null, null], [8, "range_upper", null, null]]);
  assert.equal(b.legs[1].pickup, trip.return_pickup_at);
  assert.equal(b.legs[1].flight, "MH42");
  assert.equal(b.price.agreed, "37.00");
  assert.equal(b.price.discount, "3.60");
  assert.ok(!b.flags.includes("price_breakdown_differs"));
  assert.ok(b.flags.includes("vehicle_registration_review"));
  assert.equal(read({ ...trip, agreed_price_myr: "37.01" }).bookings[0].flags.includes("price_breakdown_differs"), true);
  assert.equal(read({ ...trip, return_passenger_basis: "unknown" }).bookings[0].legs[1].passengers, null);
  assert.equal(read({ ...trip, return_passenger_basis: "interpreted", return_passengers: "5" }).bookings[0].legs[1].passengerBasis, "interpreted");
  assert.equal(read({ ...trip, departure_route: "", return_passenger_original: "6", return_passenger_basis: "" }).bookings[0].legs[0].passengers, 6);
  assert.equal(read({ ...trip, return_route: "" }).bookings[0].legs.length, 1);
  assert.equal(read({ ...trip, return_pickup_at: "bad" }).bookings[0].legs[1].pickup, null);
  assert.equal(read(base).bookings[0].price.agreed, null);
  assert.equal(read(base).bookings[0].legs.length, 0);
  assert.match(read(trip, trip).errors[0].message, /duplicate/);
});

test("legacy cutoff is inclusive and production commands require explicit confirmation", () => {
  const atCutoff = { ...base, checkin_at: "2026-11-26T08:00:00+08:00", checkout_at: "2026-11-27T00:00:00+08:00" };
  assert.deepEqual(read(atCutoff).errors, []);
  assert.equal(read(atCutoff).bookingDates.ended, 1);
  assert.match(read({ ...atCutoff, checkout_at: "2026-11-26T23:59:59+08:00" }).errors[0].message, /cutoff/);
  assert.match(read({ ...base, checkout_at: base.checkin_at }).errors[0].message, /Invalid parking/);
  assert.equal(malaysiaTimestamp("2026-02-30T12:00:00+08:00"), null);
  assert.equal(malaysiaTimestamp("2026-11-27T08:00:00Z"), null);
  const argv = ["--input", "import-data/test.csv", "--target", "production", "--project", "a".repeat(20)];
  assert.equal(importOptions(argv).apply, undefined);
  assert.throws(() => importOptions([...argv, "--apply", "--operator", "00000000-0000-4000-8000-000000000001"]), /confirm-production/);
});

test("legacy batch writes atomically, preserves confirmed parking and prevents duplicate imports", async t => {
  const db = new PGlite({ extensions: { btree_gist, pgcrypto } });
  t.after(() => db.close());
  const admin = "00000000-0000-4000-8000-000000000001";
  const row = async (sql, args) => (await db.query(sql, args)).rows[0];
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key, email text, invited_at timestamptz, email_confirmed_at timestamptz,
      encrypted_password text, banned_until timestamptz, deleted_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    grant usage on schema auth to authenticated;
`);
  const path = new URL("../supabase/migrations/", import.meta.url);
  for (const file of (await readdir(path)).filter(name => name.endsWith(".sql")).sort()) await db.exec(await readFile(new URL(file, path), "utf8"));
  await db.query("insert into auth.users (id) values ($1)", [admin]);
  await db.query("insert into public.user_profiles (id,role,full_name,email) values ($1,'admin','Operator','operator@example.test')", [admin]);
  const imported = read(
    { ...base, departure_route: "KLIA_T1", departure_pickup_at: base.checkin_at, departure_passenger_original: "5-8", agreed_price_myr: "25.50" },
    { ...base, legacy_booking_id: "AVP-1002", parking_type: "uncovered", parking_quantity: "1", return_route: "KLIA_T2",
      return_pickup_at: "2028-12-05T09:15:00+08:00" },
  ).bookings;
  const sig = "a".repeat(64);
  const apply = (data = imported, checksum = sig) => row("select public.apply_legacy_booking_import($1,'synthetic.csv',$2,$3) as report",
    [JSON.stringify(data), checksum, admin]).then(r => r.report);
  await db.exec("set role authenticated");
  await row("select set_config('request.jwt.claim.sub',$1,false)", [admin]);
  await assert.rejects(apply(), { code: "42501" });
  await db.exec("reset role; set role service_role");
  const inspect = data => row("select public.inspect_legacy_booking_import($1) as report", [JSON.stringify(data)]).then(r => r.report);
  await db.exec("begin read only");
  const dry = await inspect(imported);
  assert.equal((await row("show transaction_read_only")).transaction_read_only, "on");
  await db.exec("commit");
  assert.ok(dry.routes.every(route => route.matches === 1));
  assert.deepEqual(dry.missingParkingRules, []);
  await db.exec("reset role");
  const baselineSql = await readFile(new URL("../supabase/schema-audit/verify-legacy-import-configuration.sql", import.meta.url), "utf8");
  const configBefore = (await db.query(baselineSql)).rows;
  assert.equal((await row("select count(*)::int as count from public.bookings")).count, 0);
  await db.exec("set role service_role");
  const corrupted = imported.map((record, index) => index ? { ...record, secondaryPhone: record.phone } : record);
  await assert.rejects(apply(corrupted));
  const first = await apply();
  assert.equal(first.inserted, 2);
  const reconciled = await row("select public.reconcile_legacy_booking_import($1) as result", [first.batch]);
  assert.deepEqual(reconciled.result, { bookings: 2, confirmed: 2, covered: 1, uncovered: 1, vehicles: 3, departure: 1,
    return: 1, payments: 0, assignments: 0, matchedPrices: 1, unverifiedPrices: 1, unknownPayments: 2, mismatches: [] });
  assert.deepEqual(await apply(), { inserted: 0, existing: 2 });
  await assert.rejects(apply([{ ...imported[0], notes: "Changed source" }, imported[1]]), /blocking validation conflicts/);
  const rollback = batch => row("select public.rollback_legacy_booking_import($1,$2) as n", [batch, admin]);
  assert.equal((await rollback(first.batch)).n, 2);
  assert.equal((await row("select public.reconcile_legacy_booking_import($1) as r", [first.batch])).r.bookings, 0);

  const next = await apply(imported, "b".repeat(64));
  await db.exec("reset role");
  assert.deepEqual((await db.query(baselineSql)).rows, configBefore);
  const b = await row("select * from public.bookings where legacy_booking_id='AVP-1001'");
  assert.equal(b.total_amount_myr, "25.50");
  assert.equal(b.customer_profile_id, null);
  assert.equal(b.guest_email, null);
  assert.equal(b.checked_in_at, null);
  assert.equal(b.terms_accepted_at, null);
  assert.equal((await row("select count(*)::int as n from auth.users")).n, 1);
  assert.equal((await row("select count(*)::int as n from public.booking_vehicles where booking_id=$1 and registration_number is null", [b.id])).n, 1);
  assert.equal((await row("select occupied::int as n from booking_private.parking_timeline('covered','2028-12-01T10:00+08','2028-12-01T11:00+08',null,false)")).n, 2);
  await assert.rejects(row("select booking_private.vehicle_reservation_plan($1,null)", [JSON.stringify([{
    start: "2028-12-01T08:10+08", end: "2028-12-01T08:30+08", origin: "AmanVilla Parking", destination: "KLIA T1",
    passengers: 1, large: 0, small: 0,
  }])]), { code: "PR006" });
  await db.exec("set role authenticated");
  assert.deepEqual((await row("select public.admin_booking_payments($1) as p", [b.id])).p.state, "unknown");
  assert.equal((await row("select public.admin_booking_payments($1) as p", [b.id])).p.balance, null);
  assert.equal((await row("select public.admin_outstanding_balances() as p")).p.count, 0);
  const lookup = await row("select public.admin_list_bookings('AVP-1001',null,null,null,null,null,null,'checkin',1) as r");
  assert.equal(lookup.r.rows[0].legacy_booking_id, "AVP-1001");
  assert.deepEqual((await row("select public.admin_dispatch_staffing_queue(1) as queue")).queue.jobs, []);
  const unknown = (await row("select public.admin_list_bookings_filtered(null,null,null,null,null,null,null,'checkin',1,'price') as r")).r.rows[0];
  await row("select public.admin_review_legacy_booking($1,'price',$2)", [unknown.id, JSON.stringify({ agreed: "41.20" })]);
  assert.equal((await row("select public.admin_booking_payments($1) as p", [unknown.id])).p.total, "41.20");
  const { booking: importedBooking, jobs: [job] } = (await row("select public.admin_booking_detail($1) as d", [b.id])).d;
  assert.equal(importedBooking.notes, base.customer_notes);
  await row("select public.admin_review_legacy_booking($1,'shuttle',$2)", [b.id,
    JSON.stringify({ job: job.id, pickup: base.checkin_at, passengers: 4, large: 1, small: 0 })]);
  assert.equal((await row("select public.admin_dispatch_staffing_queue(1) as queue")).queue.jobs[0].id, job.id);
  assert.equal((await row("select public.admin_booking_payments($1) as p", [b.id])).p.total, "25.50");
  await db.exec("reset role; set role service_role");
  await assert.rejects(rollback(next.batch), /operationally modified/);

  const history = read({
    ...base, legacy_booking_id: "AVP-1003", checkin_at: "2026-11-26T08:00:00+08:00",
    checkout_at: "2026-11-27T12:00:00+08:00", departure_route: "KLIA_T1",
    departure_pickup_at: "2026-11-26T08:00:00+08:00", return_route: "KLIA_T2",
    return_pickup_at: "2026-11-26T16:00:00+08:00",
  }).bookings;
  await apply(history, "c".repeat(64));
  await db.exec("reset role; set role authenticated");
  const listHistory = assignment => row(
    "select public.admin_list_bookings('AVP-1003',null,null,null,null,null,$1,'checkin',1) as r", [assignment],
  ).then(result => result.r.rows);
  const [historicalBooking] = await listHistory("none");
  const getDetail = () => row("select public.admin_booking_detail($1) as d", [historicalBooking.id]).then(result => result.d);
  const archive = id => row("select public.admin_review_legacy_booking($1,'historical',$2)",
    [historicalBooking.id, JSON.stringify({ job: id })]);
  const { jobs } = await getDetail();
  assert.ok(jobs.every(job => job.dispatch_past));
  await archive(jobs[0].id);
  assert.equal((await getDetail()).staffing, "none", "the remaining expired leg needs no staffing");

  await db.exec("begin");
  const { id: driver } = await row("select public.admin_save_driver(null,'Staffing fixture',null,'HIST01',true) as id");
  const { id: vehicle } = await row("select public.admin_save_shuttle_vehicle(null,'Staffing van','HIST01','Van',8,5,true) as id");
  await row("select public.admin_save_driver_shift($1,null,2,'00:00','24:00',null,null,true)", [driver]);
  await row("select public.admin_review_legacy_booking($1,'shuttle',$2)", [historicalBooking.id,
    JSON.stringify({ job: jobs[1].id, pickup: "2028-12-05T19:00:00+08:00", passengers: 4, large: 1, small: 0 })]);
  const verified = (await getDetail()).jobs.find(job => job.id === jobs[1].id);
  await row("select public.admin_save_dispatch($1,$2,$3,null)", [verified.id, verified.updated_at,
    JSON.stringify([{ driver_id: driver, vehicle_id: vehicle }])]);
  assert.equal((await getDetail()).staffing, "full");
  assert.equal((await listHistory("full"))[0].legacy_booking_id, "AVP-1003");
  await db.exec("rollback");

  await archive(jobs[1].id);
  const reviewed = await getDetail();
  assert.equal(reviewed.staffing, "none");
  assert.ok(reviewed.jobs.every(job => job.legacy_review_state === "historical" && job.assignments.length === 0));
  assert.equal((await listHistory("none"))[0].legacy_booking_id, "AVP-1003");
  assert.deepEqual(await listHistory("unassigned"), []);
});
