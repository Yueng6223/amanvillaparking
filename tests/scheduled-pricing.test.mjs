import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

test("scheduled parking rates and discounts follow Malaysia billable periods and protect saved prices", async t => {
  const db = new PGlite({ extensions: { btree_gist, pgcrypto } });
  t.after(() => db.close());
  const admin = "00000000-0000-4000-8000-000000000001";
  const driver = "00000000-0000-4000-8000-000000000002";
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key, email text, invited_at timestamptz, email_confirmed_at timestamptz,
      encrypted_password text, banned_until timestamptz, deleted_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    grant usage on schema auth to anon, authenticated;
  `);
  const migrationDir = new URL("../supabase/migrations/", import.meta.url);
  const files = (await readdir(migrationDir)).filter(name => name.endsWith(".sql")).sort();
  const apply = async file => db.exec(await readFile(new URL(file, migrationDir), "utf8"));
  for (const file of files.filter(name => name < "202611260029")) await apply(file);
  await db.exec(`
    insert into auth.users(id) values ('${admin}'), ('${driver}');
    insert into public.user_profiles(id, role, full_name, email) values
      ('${admin}', 'admin', 'Admin', 'admin@example.test'), ('${driver}', 'driver', 'Driver', 'driver@example.test');
    insert into public.booking_rates values (1, 10, 8, 0, 0);
    insert into public.long_stay_discounts (min_days, percentage) values (90, 30);
  `);
  const role = async (name, id = "") => {
    assert.ok(["authenticated", "anon", "service_role"].includes(name));
    await db.exec("reset role; set role " + name);
    await rows("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  };
  const submit = async (data, key = "00000000-0000-4000-8000-000000000100") =>
    (await rows("select public.submit_guest_booking($1,$2,'scheduled-ip','scheduled-phone') as result", [key, JSON.stringify(data)]))[0].result;
  const preview = async (start, end, type = "uncovered", spaces = 1) => (await rows(`
    select public.preview_booking_quote($1,$2,$3,$4,null,null,true,false)->'quote' as q
  `, [type, start, end, spaces]))[0].q;
  const legacyRequest = { name: "Legacy", phone: "+60123456789", type: "uncovered", start: "2046-11-01T10:00+08",
    end: "2046-11-06T10:00+08", vehicles: [{ plate: "PRC100", model: "City" }] };
  await role("service_role");
  const legacyQuote = await preview(legacyRequest.start, legacyRequest.end);
  const legacy = await submit({ ...legacyRequest, reviewedQuote: legacyQuote });
  await db.exec("reset role");
  for (const file of files.filter(name => name >= "202611260029")) await apply(file);

  const rate = (name, type, amount, start, end, active = true, acknowledged = false) => rows(
    "select public.admin_save_scheduled_parking_rate(null,$1,$2,$3,$4,$5,$6,$7)", [name, type, amount, start, end, active, acknowledged]);
  const discount = (min, percent, start = null, end = null, active = true) => rows(
    "select public.admin_save_long_stay_discount(null,$1,null,$2,$3,false,$4,$5,$6)",
    [min, percent, active, start ? "date_range" : "all_time", start, end]);
  const dec = "2046-12-01";
  const decEnd = "2046-12-31";
  await role("authenticated", driver);
  assert.deepEqual(await rows("select * from public.scheduled_parking_rates"), []);
  await assert.rejects(rate("Forbidden", "covered", "7", dec, decEnd), { code: "42501" });
  await assert.rejects(discount(10, "10", dec, decEnd), { code: "42501" });
  await role("authenticated", admin);
  assert.deepEqual(await rows("select min_days, percentage::text, validity_type, start_date, end_date from public.long_stay_discounts"),
    [{ min_days: 90, percentage: "30.00", validity_type: "all_time", start_date: null, end_date: null }]);
  const [old] = await rows("select id, updated_at from public.bookings where previous_reference=$1", [legacy.reference]);
  const snapshot = id => rows("select revision, quote from public.booking_price_snapshots where booking_id=$1 order by revision", [id]);
  assert.deepEqual(await snapshot(old.id), [{ revision: 1, quote: legacyQuote }]);
  const confirm = (booking, quote = null) => rows("select public.admin_confirm_with_vehicle_quote($1,$2,$3)",
    [booking.id, booking.updated_at, quote && JSON.stringify(quote)]);
  await confirm(old);
  assert.deepEqual(await snapshot(old.id), [{ revision: 1, quote: legacyQuote }]);

  assert.equal((await preview(legacyRequest.start, legacyRequest.end)).total, "40.00");
  await rate("December Special", "uncovered", "7", dec, decEnd);
  await assert.rejects(rate("Overlap", "uncovered", "6", "2046-12-20", "2047-01-05"), {
    code: "PR007", message: "Overlaps with December Special",
  });
  await rate("Disabled overlap", "uncovered", "6", "2046-12-20", "2047-01-05", false);
  const [{ id: disabled }] = await rows("select id from public.scheduled_parking_rates where name='Disabled overlap'");
  await assert.rejects(rows("select public.admin_save_scheduled_parking_rate($1,null,null,null,null,null,null,false,'enable')", [disabled]), { code: "PR007" });
  await assert.rejects(rate("Premium", "covered", "11", dec, decEnd), { code: "PR008" });
  await rate("Peak day", "covered", "11", decEnd, decEnd, true, true);
  await rate("January first", "uncovered", "6", "2047-01-01", "2047-01-01");
  assert.equal((await preview("2046-12-01T10:00+08", "2046-12-06T10:00+08", "covered")).total, "50.00");
  assert.equal((await preview("2046-12-01T10:00+08", "2046-12-06T10:00+08")).total, "35.00");
  assert.equal((await preview("2046-11-29T10:00+08", "2046-12-03T10:00+08")).total, "30.00");
  assert.equal((await preview("2046-12-28T10:00+08", "2047-01-04T10:00+08")).total, "50.00");
  assert.equal((await preview("2046-12-31T10:00+08", "2047-01-01T11:00+08")).total, "13.00");
  assert.equal((await preview("2046-12-31T23:00+08", "2047-01-01T22:00+08")).total, "7.00");
  const peak = await preview("2046-12-31T00:00+08", "2047-01-01T00:00+08", "covered");
  assert.deepEqual([peak.total, peak.parkingSavings, peak.scheduledAdjustment], ["11.00", "-1.00", "1.00"]);
  await db.exec("set time zone 'America/Los_Angeles'");
  assert.deepEqual(await preview("2046-12-30T16:00Z", "2046-12-31T16:00Z", "covered"), peak);
  await db.exec("set time zone 'UTC'");

  await discount(10, "10", dec, decEnd);
  assert.equal((await preview("2047-01-02T10:00+08", "2047-01-12T10:00+08")).total, "80.00");
  assert.equal((await preview("2046-12-01T10:00+08", "2046-12-08T10:00+08")).total, "49.00");
  const partial = await preview("2046-12-27T10:00+08", "2047-01-06T10:00+08");
  assert.deepEqual(partial.parkingGroups.map(g => g.discount), ["3.50", "0.00", "0.00"]);
  assert.equal(partial.total, "69.50");
  const [firstTier] = await rows("select id from public.long_stay_discounts where min_days=10");
  await rows("select public.admin_save_long_stay_discount($1,null,null,null,false,true)", [firstTier.id]);
  await discount(10, "10");
  assert.equal((await preview("2047-01-02T10:00+08", "2047-01-12T10:00+08")).total, "72.00");
  assert.equal((await preview("2046-12-01T10:00+08", "2046-12-11T10:00+08")).total, "63.00");
  assert.equal((await preview("2046-12-01T10:00+08", "2046-12-06T10:00+08", "uncovered", 2)).total, "70.00");
  await assert.rejects(discount(10, "15"), { code: "PR007" });
  await discount(10, "15", dec, decEnd);
  await assert.rejects(discount(10, "20", decEnd, "2047-01-05"), { code: "PR007" });
  await discount(15, "12", dec, decEnd);
  await discount(30, "20");
  assert.equal((await preview("2046-12-01T10:00+08", "2046-12-21T10:00+08")).total, "123.20");
  assert.ok((await preview("2046-12-01T10:00+08", "2047-01-05T10:00+08")).parkingGroups.every(group => group.percentage === "20.00"));
  const split = await preview("2046-12-27T10:00+08", "2047-01-06T10:00+08");
  assert.equal(split.total, "63.95");
  assert.deepEqual(split.parkingGroups.map(g => [g.firstDate, g.lastDate, g.rate, g.percentage, g.discount]), [
    ["2046-12-27", "2046-12-31", "7.00", "15.00", "5.25"],
    ["2047-01-01", "2047-01-01", "6.00", "10.00", "0.60"],
    ["2047-01-02", "2047-01-05", "8.00", "10.00", "3.20"],
  ]);
  assert.equal(split.discountIds.length, 2);
  assert.equal(split.promotionIds.length, 2);
  const combined = await preview("2046-12-27T10:00+08", "2047-01-06T10:00+08", "uncovered", 2);
  assert.equal(combined.total, "127.90");

  const draft = { ...legacyRequest, start: "2046-12-27T10:00+08", end: "2047-01-06T10:00+08",
    vehicles: [{ plate: "PRC200", model: "City" }] };
  const key = "00000000-0000-4000-8000-000000000200";
  await role("service_role");
  await assert.rejects(submit({ ...draft, reviewedQuote: { ...split, total: "0.01" } }, key), { code: "PR002" });
  const pending = await submit({ ...draft, reviewedQuote: split }, key);
  await role("authenticated", admin);
  const [booking] = await rows("select id, updated_at from public.bookings where reference=$1", [pending.reference]);
  assert.deepEqual(await snapshot(booking.id), [{ revision: 1, quote: split }]);
  const [{ id: december }] = await rows("select id from public.scheduled_parking_rates where name='December Special'");
  await rows("select public.admin_save_scheduled_parking_rate($1,null,null,null,null,null,null,false,'disable')", [december]);
  await assert.rejects(confirm(booking), { code: "PR002" });
  assert.deepEqual(await snapshot(booking.id), [{ revision: 1, quote: split }]);
  const [{ q: revised }] = await rows("select public.admin_preview_vehicle_confirmation($1,$2) as q", [booking.id, booking.updated_at]);
  assert.equal(revised.total, "68.20");
  await confirm(booking, revised);
  assert.deepEqual(await snapshot(booking.id), [{ revision: 1, quote: split }, { revision: 2, quote: revised }]);
  await rows("select public.admin_save_booking_rates('15','9')");
  assert.deepEqual(await snapshot(old.id), [{ revision: 1, quote: legacyQuote }]);
  assert.deepEqual(await snapshot(booking.id), [{ revision: 1, quote: split }, { revision: 2, quote: revised }]);
  await assert.rejects(rows("select public.admin_save_long_stay_discount($1,null,null,null,false,true)", [split.discountIds[0]]), { code: "PR003" });
  await db.exec("reset role");
  await assert.rejects(rows(`insert into public.scheduled_parking_rates (name, parking_type, daily_rate, start_date, end_date)
    values ('Direct overlap', 'uncovered', 5, '2047-01-01','2047-01-01')`), { code: "23P01" });
  await db.exec(await readFile(new URL("../supabase/schema-audit/verify-scheduled-parking-pricing.sql", import.meta.url), "utf8"));

  // Replace the all-time percentage tier with whole-day awards. A promotion
  // splits the quote into groups but must not restart the count.
  await db.exec("update public.long_stay_discounts set active=false");
  const saveFree = (min=10, mode="free_every_10") => rows(
    "select public.admin_save_long_stay_discount(null,$1,null,'0',true,false,'all_time',null,null,'save',$2)", [min,mode]);
  await role("authenticated", driver);
  await assert.rejects(saveFree(), {code:"42501"});
  await role("authenticated", admin);
  await assert.rejects(saveFree(9), {code:"PR004"});
  await assert.rejects(saveFree(10,"invalid"), {code:"PR004"});
  await saveFree();
  await assert.rejects(discount(10,"10"), {code:"PR007"});
  const begin = "2050-01-01T10:00+08:00";
  for (const days of [9,10,11,19,20,21,29,30,31,40]) {
    const finish = new Date(Date.parse(begin) + days*86400000).toISOString();
    const q = await preview(begin, finish, "covered", 2);
    const count = Math.floor(days/10);
    assert.equal(q.days,days);
    assert.equal(q.parkingGroups.reduce((n,g)=>n+(g.freeDays??0),0),count);
    assert.equal(q.total, ((days-count)*15*2).toFixed(2));
  }
  const partialTenth = await preview(begin, "2050-01-10T10:01+08", "uncovered");
  assert.deepEqual([partialTenth.days,partialTenth.discount,partialTenth.total], [10,"9.00","81.00"]);
  await rate("Day ten", "uncovered", "5.50", "2050-01-10", "2050-01-10");
  const mixed = await preview(begin, "2050-01-21T10:00+08", "uncovered");
  assert.deepEqual(mixed.parkingGroups.map(g=>g.freeDays),[0,1,1]);
  assert.deepEqual([mixed.discount,mixed.total],["14.50","162.00"]);
  const [{id:free}] = await rows("select id from public.long_stay_discounts where discount_mode='free_every_10'");
  await rows("select public.admin_save_long_stay_discount($1,10,null,'0',true,false,'date_range','2050-01-10','2050-01-19','save','free_every_10')",[free]);
  const limited = await preview(begin, "2050-01-21T10:00+08", "uncovered");
  assert.equal(limited.discount,"5.50");
  assert.deepEqual(await snapshot(booking.id), [{revision:1,quote:split},{revision:2,quote:revised}]);

  // Manual alternatives can share a threshold without changing public quotes.
  await rows("select public.admin_save_long_stay_discount(null,10,25,'10',true,false,'all_time',null,null,'save','percentage',true)");
  const [{ id: manual }] = await rows("select id from public.long_stay_discounts where manual_only");
  const request = { ...draft, start: begin, end: "2050-01-21T10:00+08", vehicles: [{ plate: "ALT501", model: "City" }] };
  assert.deepEqual(await preview(begin, request.end), limited);
  await role("service_role");
  const guest = await submit({ ...request, discountChoice: manual, reviewedQuote: limited }, "00000000-0000-4000-8000-000000000301");
  await role("authenticated", admin);
  const [{ id }] = await rows("select id from public.bookings where reference=$1", [guest.reference]);
  const detail = async () => (await rows("select public.admin_booking_detail($1) as d", [id]))[0].d;
  const record = await detail();
  const edit = { ...request, vehicles: [{ ...request.vehicles[0], id: record.vehicles[0].id }] };
  const previewEdit = async (booking, discountChoice, changes = {}) => (await rows(
    "select public.preview_admin_booking_revision($1,$2,$3) q",
    [id,booking.updated_at,JSON.stringify({ ...edit, discountChoice, ...changes })]))[0].q;
  const save = (booking, discountChoice, reviewedQuote, discountApproved = true) => rows(
    "select public.admin_save_booking($1,$2,$3)",
    [id,booking.updated_at,JSON.stringify({ ...edit, discountChoice, reviewedQuote, discountApproved })]);
  assert.deepEqual((await snapshot(id))[0].quote, limited);
  await role("authenticated", driver);
  await assert.rejects(previewEdit(record.booking, manual), {code:"42501"});
  await assert.rejects(save(record.booking, manual, limited), {code:"42501"});
  await role("authenticated", admin);
  for (const choice of ["bogus", "00000000-0000-4000-8000-000000000000", split.discountIds[0]]) {
    await assert.rejects(previewEdit(record.booking, choice), {code:"BD001"});
  }
  await assert.rejects(previewEdit(record.booking, manual, {end:"2050-01-10T10:00+08"}), {code:"BD001"});
  await assert.rejects(previewEdit(record.booking, manual, {end:"2050-01-31T10:00+08"}), {code:"BD001"});
  const selected = await previewEdit(record.booking, manual);
  assert.equal(selected.discountChoice, manual);
  assert.deepEqual(selected.discountIds,[manual]);
  assert.deepEqual([selected.parking,selected.discount,selected.total],["176.50","17.65","158.85"]);
  await assert.rejects(save(record.booking,manual,selected,false), {code:"PR002"});
  await assert.rejects(save(record.booking,manual,{...selected,total:"1.00"}), {code:"PR002"});
  await rows("select public.admin_save_long_stay_discount($1,null,null,null,null,false,null,null,null,'disable')",[manual]);
  await assert.rejects(save(record.booking,manual,selected), {code:"BD001"});
  await rows("select public.admin_save_long_stay_discount($1,null,null,null,null,false,null,null,null,'enable')",[manual]);
  await save(record.booking,manual,selected);
  await assert.rejects(save(record.booking,manual,selected), {code:"AV005"});
  const pendingEdit = (await detail()).booking;
  const [{ q: confirmation }] = await rows("select public.admin_preview_vehicle_confirmation($1,$2) q",[id,pendingEdit.updated_at]);
  if (confirmation) assert.equal(confirmation.total,selected.total);
  await confirm(pendingEdit,confirmation);
  const kept = (await detail()).booking;
  assert.equal(Number(kept.total_amount_myr),158.85);
  assert.equal((await snapshot(id)).at(-1).quote.discountChoice,manual);
  assert.equal(await previewEdit(kept,manual,{name:"Updated contact"}),null);
  await rows("select public.admin_save_booking_rates('15','20')");
  const none = await previewEdit(kept,"none");
  assert.deepEqual([none.parking,none.discount,none.total],["176.50","0.00","176.50"]);
  await save(kept,"none",none);
  const cleared = (await detail()).booking;
  const automatic = await previewEdit(cleared,"auto");
  assert.equal(automatic.total,limited.total);
  assert.deepEqual(automatic.discountIds,[free]);
  assert.equal(automatic.discountChoice,undefined);
  await save(cleared,"auto",automatic);
  assert.equal((await snapshot(id)).at(-1).quote.total,limited.total);
});
