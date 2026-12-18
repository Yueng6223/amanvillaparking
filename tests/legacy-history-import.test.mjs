import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { legacyTimestamp, normalizeLegacyUploads, shuttleLoad } from "../src/lib/legacy-import/source.mjs";

const csv = rows => new TextEncoder().encode(rows.map(row => row.map(value => '"' + value.replaceAll('"', '""') + '"').join(",")).join("\r\n"));
const registerHeaders = ["Booking ID", "Form Timestamp", "Customer Name", "Contact Number", "Vehicle Registration / Model",
  "Parking Type", "Check-in DateTime", "Expected Check-out DateTime", "Outbound Shuttle?", "Outbound Passenger Count",
  "Return Shuttle?", "Return Pickup DateTime", "Return Passenger Count", "Booking Status", "No. of Bays", "Notes / Follow-up",
  "Payment Received (RM)", "Verified deposit (RM)", "Verified deposit date"];
const historicalRecord = ["AVP-0451", "10-Oct-2026 10:00", "Synthetic Rider", "0123456789 / +442079460958",
  "ABC123 (VIOS)", "Tidak Berbumbung/Open", "29-Oct-2026 04:15", "03-Nov-2026 04:15",
  "Yes to ERL Salak Tinggi", "3D2K", "Yes from ERL Salak Tinggi", "02-Nov-2026 22:30", "1-4",
  "Parked", "1", "Call, then wait\nSynthetic note", "0", "", ""];

test("legacy CSV normalizes Malaysian timestamps, contact numbers, supplements, counts and corrections", () => {
  const form = csv([["Timestamp", "Nama Penuh / Full Name", "Nombor Telefon / Contact Number", "Maklumat Tambahan / Additional Information"],
    ["10-Oct-2026 10:00:24", "Synthetic Rider", "0123456789", "Synthetic note, with a comma"],
    ["10-Oct-2026 14:02", "Synthetic Rider", "0134567890", "Do not match by name"]]);
  const schedule = csv([["Booking ID", "Outbound Pickup Date", "Outbound Pickup Time", "No. of Shuttle", "Return Shuttle?",
    "Return Pickup Date", "Return Pickup Time", "No. of Shuttle"],
  ["AVP-0451", "29-Oct-2026", "04:20:00", "1", "ERL", "02-Nov-2026", "22:45", "2"]]);
  const result = normalizeLegacyUploads({ register: csv([registerHeaders, historicalRecord]), form, schedule });
  const [row] = result.rows;
  assert.equal(row.submitted, "2026-10-10T10:00:24+08:00");
  assert.equal(row.start, "2026-10-29T04:15:00+08:00");
  assert.deepEqual([row.type, row.phone, row.secondaryPhone], ["uncovered", "+60123456789", "+442079460958"]);
  assert.deepEqual(row.vehicles[0], { plate: "ABC123", model: "VIOS", raw: "ABC123 (VIOS)" });
  assert.deepEqual(row.legs.map(leg => [leg.pickup, leg.passengers, leg.vehicleCount]), [
    ["2026-10-29T04:20:00+08:00", 5, 1], ["2026-11-02T22:45:00+08:00", 4, 2],
  ]);
  assert.match(row.source.raw.at(-4)[1], /then wait/);
  assert.deepEqual(result.supplementalWarnings, [{ source: "Form Responses 1", rows: [3] }]);
  assert.equal(legacyTimestamp("23-10-2026 4:15 PM"), "2026-10-23T16:15:00+08:00");
  assert.equal(legacyTimestamp("30-Feb-2026 04:15"), null);
  assert.equal(shuttleLoad("46026").passengers, null);
  assert.equal(shuttleLoad("6 (3 dewasa 3 budak)").passengers, 6);
  assert.equal(shuttleLoad("2 dewasa, 3 Kanak-kanak").passengers, 5);
  assert.equal(shuttleLoad("3 pax 3 bags").unsizedBags, 3);
  assert.equal(shuttleLoad("3 orang 3 beg medium").small, 3);
  assert.equal(shuttleLoad("3 pax").large, null);
  const override = normalizeLegacyUploads({ register: csv([registerHeaders, historicalRecord]) }, {}, { 2: { returnPickup: "02-Nov-2026 22:40", returnVehicles: "1" } });
  assert.equal(override.rows[0].legs[1].pickup, "2026-11-02T22:40:00+08:00");
  assert.equal(override.rows[0].legs[1].vehicleCount, 1);
});

test("legacy CSV skips generated register placeholders and preserves incomplete bookings", () => {
  const result = normalizeLegacyUploads({ register: csv([
    ["Booking ID", "Form Timestamp", "Customer Name", "Payment Status", "Payment Received (RM)", "Booking Status", "Notes / Follow-up"],
    ["AVP-0451", "", "", "Unpaid", "RM 0.00", "Confirmed", "Checkout date/time missing from original form; complete before confirming occupancy."],
    ["AVP-0452", "", "Synthetic Rider", "Unpaid", "RM 0.00", "Confirmed", ""],
    ["AVP-0453", "", "", "Unpaid", "RM 0.00", "Confirmed", "Follow up with customer"],
  ]) });
  assert.equal(result.ignoredPlaceholders, 1);
  assert.deepEqual(result.rows.map(row => row.row), [3, 4]);
});

test("admin preview and apply calculate and protect historical booking records", async t => {
  const db = new PGlite({ extensions: { btree_gist, pgcrypto } });
  t.after(() => db.close());
  const admin = "00000000-0000-4000-8000-000000000001";
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
      invited_at timestamptz, encrypted_password text, banned_until timestamptz, deleted_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    grant usage on schema auth to authenticated;
  `);
  const migrations = new URL("../supabase/migrations/", import.meta.url);
  const referenceMigration = "202612060042_legacy_import_booking_references.sql";
  // Reproduce the pre-repair state before applying the reference fix and all later migrations in order.
  const files = (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort();
  for (const file of files.filter(name => name < referenceMigration)) {
    await db.exec(await readFile(new URL(file, migrations), "utf8"));
  }
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  const one = async (sql, args) => (await rows(sql, args))[0];
  await db.exec(`insert into auth.users(id) values ('${admin}');
    insert into public.user_profiles(id,role,full_name,email) values ('${admin}','admin','Synthetic Admin','fixture@example.test');
    insert into public.booking_rates values (1,10,8,0,0);`);
  const parking = async (type, start, end, bays = 1, discount = null) =>
    (await one("select booking_private.legacy_history_parking($1,$2,$3,$4,$5) as quote", [type,start,end,bays,discount])).quote;
  for (const [type,start,end,bays,expected] of [
    ["covered","2026-10-11","2026-10-18",1,56],
    ["uncovered","2026-10-11","2026-10-18",1,35],
    ["covered","2026-11-11","2026-11-18",1,70],
    ["uncovered","2026-11-11","2026-11-18",1,56],
    ["covered","2026-12-11","2026-12-18",1,70],
    ["uncovered","2026-12-11","2026-12-18",1,49],
    ["uncovered","2026-10-29","2026-11-03",1,31],
    ["uncovered","2026-11-28","2026-12-05",1,52],
    ["uncovered","2026-12-30","2027-01-03",1,30],
    ["uncovered","2026-12-11","2026-12-16",2,70],
    ["uncovered","2027-10-11","2027-10-18",1,56],
  ]) {
    const q = await parking(type, start + "T10:00+08", end + "T10:00+08", bays);
    assert.equal(Number(q.total), expected);
  }
  const { id: discount } = await one(`insert into public.long_stay_discounts (min_days,percentage,validity_type,start_date,end_date)
    values(2,10,'date_range','2026-11-01','2026-11-30') returning id`);
  const without = await parking("uncovered","2026-10-31T10:00+08","2026-11-02T10:15+08");
  const withDiscount = await parking("uncovered","2026-10-31T10:00+08","2026-11-02T10:15+08",1,discount);
  assert.deepEqual([without.days,Number(without.total),Number(withDiscount.total)], [3,21,19.4]);

  const more = (id, fields) => {
    const record = [...historicalRecord];
    record[0] = id;
    for (const [index, value] of Object.entries(fields)) record[Number(index)] = value;
    return record;
  };
  const dataset = normalizeLegacyUploads({ register: csv([registerHeaders, historicalRecord,
    more("AVP-0452",{6:"01-Dec-2026 10:00",7:"08-Dec-2026 10:00",11:"07-Dec-2026 10:00",16:"5",17:"5",18:"2026-12-01"}),
    more("AVP-0453",{6:"20-Dec-2026 10:00",7:"21-Dec-2026 10:00",8:"No",10:"No",11:""}),
    more("AVP-0454",{6:"",7:"",8:"No",10:"No",11:"",13:"Cancelled",14:""}),
  ]) }, {}, { 2: { returnVehicles: "2" }, 3: { outVehicles: "1" } }).rows;
  const cutoff = "2026-12-05T23:00:00+08:00";
  await db.exec("set role authenticated");
  const preview = async (items = dataset) => (await one("select public.admin_preview_legacy_history($1,$2) as data", [JSON.stringify(items),cutoff])).data;
  await assert.rejects(preview(), { code: "42501" });
  await rows("select set_config('request.jwt.claim.sub',$1,false)",[admin]);
  const plan = await preview();
  assert.equal((await one("select count(*)::int as n from public.bookings")).n, 0);
  assert.deepEqual(plan.rows.map(row => [row.status,row.decision]), [["completed","ready"],["parked","ready"],["confirmed","ready"],["cancelled","ready"]]);
  assert.deepEqual(plan.rows[0].legs.map(leg => [leg.status,leg.charge]), [["completed",0],["completed",12]]);
  assert.deepEqual([Number(plan.rows[0].quote.total),plan.rows[0].paid,plan.rows[0].outstanding], [43,43,0]);
  assert.deepEqual(plan.rows[1].legs.map(leg => leg.status), ["completed","pending"]);
  const bad = await preview([...dataset,dataset[0]]);
  assert.equal(bad.rows.filter(row => row.decision === "duplicate").length, 2);
  const apply = async (review, hash = review.checksum) => (await one(`
    select public.admin_apply_legacy_history($1,$2,$3,$4,'fixture.csv',false,true) as data
  `, [JSON.stringify(dataset),cutoff,review.reviewedAt,hash])).data;
  await assert.rejects(apply(plan, "0".repeat(64)), { code: "LI002" });
  const saved = await apply(plan);
  assert.equal(saved.inserted, 4);
  const completed = await one("select id, status, total_amount_myr::text as total from public.bookings where legacy_booking_id='AVP-0451'");
  assert.deepEqual([completed.status, completed.total], ["completed","43.00"]);
  const { ledger } = await one("select public.admin_booking_payments($1) as ledger",[completed.id]);
  assert.deepEqual([ledger.state,ledger.balance,ledger.records[0].method,ledger.records[0].payment_date], ["paid","0.00","legacy_import",null]);
  assert.deepEqual(await rows("select status,legacy_review_state from public.shuttle_jobs where booking_id=$1 order by job_type",[completed.id]),
    [{status:"completed",legacy_review_state:"historical"},{status:"completed",legacy_review_state:"historical"}]);
  const { ledger: open } = await one("select public.admin_booking_payments(id) as ledger from public.bookings where legacy_booking_id='AVP-0452'");
  assert.deepEqual([open.state,open.received,open.records[0].payment_date],["open","5.00","2026-12-01"]);
  assert.equal(await preview().then(value => value.rows.filter(row => row.decision === "existing").length), 4);
  assert.equal((await apply(await preview())).inserted, 0);
  const { history } = await one("select public.admin_legacy_import_history() as history");
  assert.equal(history[0].report.historicalPaid, 43);
  await assert.rejects(rows("select public.admin_rollback_legacy_history($1,'wrong')",[saved.batch]), { code: "LI001" });
  assert.equal((await one("select public.admin_rollback_legacy_history($1::uuid,$1::uuid::text) as removed",[saved.batch])).removed, 4);
  assert.equal((await one("select count(*)::int as n from public.bookings")).n,0);
  const retried = await apply(await preview());
  assert.equal(retried.inserted,4);
  await rows(`select public.admin_record_payment('00000000-0000-4000-8000-000000000250',id,'deposit','5.00','cash','2026-12-05',null,null)
    from public.bookings where legacy_booking_id='AVP-0453'`);
  await assert.rejects(rows("select public.admin_rollback_legacy_history($1::uuid,$1::uuid::text)",[retried.batch]), { code: "LI003" });
  assert.equal((await one("select count(*)::int as n from public.bookings")).n,4);
  await db.exec("reset role");
  assert.equal((await one("select count(*)::int as n from auth.users")).n,1);
  assert.equal((await one("select count(*)::int as n from public.bookings where submission_key is not null")).n,0);
  await db.exec(`insert into public.shuttle_vehicles(name,registration_number,vehicle_type,passenger_capacity,large_suitcase_capacity)
    values ('Fixture A','SYN001','van',4,2), ('Fixture B','SYN002','van',4,2)`);
  const trips = Array.from({ length: 3 }, (_, index) => ({
    key: String(index), start: "2027-01-03T08:00:00+08:00", end: "2027-01-03T09:00:00+08:00",
    origin: "AmanVilla Parking", destination: "KLIA T1", passengers: 4, large: 2, small: 0, minVehicles: 1,
  }));
  const feasible = async items => (await one("select booking_private.legacy_history_fleet_group($1) as fits",
    [JSON.stringify(items)])).fits;
  assert.equal(await feasible(trips.slice(0, 2)), true);
  assert.equal(await feasible(trips), false);

  const earlier = await one("select id,reference from public.bookings where legacy_booking_id='AVP-0451'");
  const manual = await one("select id,updated_at from public.bookings where legacy_booking_id='AVP-0452'");
  await db.exec("set role authenticated");
  await one("select public.admin_edit_booking_reference($1,$2,'999')",[manual.id,manual.updated_at]);
  await db.exec("reset role");
  for (const file of files.filter(name => name >= referenceMigration)) {
    await db.exec(await readFile(new URL(file, migrations), "utf8"));
  }
  const repaired = await one("select id,reference from public.bookings where legacy_booking_id='AVP-0451'");
  assert.deepEqual(repaired,{id:earlier.id,reference:"AVP-000451"});
  assert.equal((await one("select booking_id from booking_private.booking_reference_claims where reference=$1",[earlier.reference])).booking_id,earlier.id);
  assert.equal((await one("select reference from public.bookings where id=$1",[manual.id])).reference,"AVP-000999");
  assert.equal((await one("select count(*)::int as n from public.shuttle_jobs where booking_id=$1",[earlier.id])).n,2);

  await db.exec("set role authenticated");
  const corrected = {...dataset[2],legacyId:"AVP-0455"};
  const conflicting = {...corrected,legacyId:"AVP-0999"};
  const duplicate = {...corrected,legacyId:"AVP-000455"};
  assert.equal((await preview([conflicting])).rows[0].decision,"blocked");
  assert.deepEqual((await preview([corrected,duplicate])).rows.map(row=>row.decision),["duplicate","duplicate"]);
  const importCorrected = async () => {
    const review = await preview([corrected]);
    assert.equal(review.rows[0].bookingReference,"AVP-000455");
    const { data } = await one("select public.admin_apply_legacy_history($1,$2,$3,$4,'fixture.csv',false,true) as data",
      [JSON.stringify([corrected]),cutoff,review.reviewedAt,review.checksum]);
    return data;
  };
  const newBatch = await importCorrected();
  assert.equal(newBatch.inserted,1);
  assert.equal((await one("select reference from public.bookings where legacy_booking_id='AVP-0455'")).reference,"AVP-000455");
  await one("select public.admin_rollback_legacy_history($1::uuid,$1::uuid::text)",[newBatch.batch]);
  assert.equal((await importCorrected()).inserted,1);
  assert.equal((await one("select reference from public.bookings where legacy_booking_id='AVP-0455'")).reference,"AVP-000455");
});
