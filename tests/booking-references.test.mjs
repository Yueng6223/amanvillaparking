import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

test("booking reference migration validates aliases, preserves records, and restarts the shared sequence once", async t => {
  const db = new PGlite({ extensions: { btree_gist, pgcrypto } });
  t.after(() => db.close());
  const id = value => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key, email text, invited_at timestamptz, email_confirmed_at timestamptz,
      encrypted_password text, banned_until timestamptz, deleted_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    grant usage on schema auth to anon, authenticated;
  `);
  const migrations = new URL("../supabase/migrations/", import.meta.url);
  const files = (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort();
  const migration = await readFile(new URL(files.find(file => file.startsWith("202611290035")), migrations), "utf8");
  for (const file of files.filter(file => file < "202611290035")) await db.exec(await readFile(new URL(file, migrations), "utf8"));

  await db.exec(`
    insert into auth.users(id) values ('${id(1)}'),('${id(11)}');
    insert into public.user_profiles(id,role,full_name,email) values
      ('${id(1)}','admin','Fixture','admin@example.test'),('${id(11)}','customer','Customer','customer@example.test');
    insert into public.legacy_import_batches(id,source_file,checksum,operator_id,booking_count)
      values ('${id(2)}','fixture.csv',repeat('a',64),'${id(1)}',1);
    insert into public.bookings(id,customer_profile_id,reference,created_at) values
      ('${id(5)}','${id(1)}','AV-2611-001125','2026-11-20 12:00Z'),
      ('${id(4)}','${id(1)}','AV-2611-001126','2026-11-20 12:00Z');
    insert into public.bookings(id,customer_profile_id,reference,legacy_booking_id,legacy_batch_id,original_submission_at)
      values ('${id(3)}','${id(11)}','AV-2611-001124','AVP-0212','${id(2)}',now()),
        ('${id(6)}','${id(1)}','AV-2611-001127','AVP-000212','${id(2)}',now()),
        ('${id(7)}','${id(1)}','AV-2611-001128','AVP-0000','${id(2)}',now());
  `);
  const audit = async name => {
    const sql = await readFile(new URL(`../supabase/schema-audit/${name}.sql`, import.meta.url), "utf8");
    return (await db.exec(sql)).filter(result => result.fields.length).flatMap(result => result.rows);
  };
  const invalid = await audit("dry-run-booking-references");
  assert.equal(invalid.filter(row => row.status === "Reference collision").length, 2);
  assert.equal(invalid.filter(row => row.status === "Malformed legacy reference").length, 1);
  await assert.rejects(db.exec(migration), /Malformed legacy reference/);
  await db.exec("rollback");
  await db.query("delete from public.bookings where id = $1", [id(7)]);
  await assert.rejects(db.exec(migration), /Booking reference collision/);
  await db.exec("rollback");
  await db.query("delete from public.bookings where id = $1", [id(6)]);

  await db.exec(`insert into public.booking_vehicles(booking_id,registration_number,model) values ('${id(4)}','FIXTURE1','Car');
    insert into public.shuttle_jobs(id,booking_id,job_type,pickup_location,destination,status,scheduled_pickup_at,expected_end_at)
      values ('${id(8)}','${id(4)}','departure','Parking','Airport','scheduled','2026-11-30 10:00Z','2026-11-30 10:30Z');
    insert into public.shuttle_vehicles (id,name,make,model,registration_number,passenger_capacity,large_suitcase_capacity) values ('${id(9)}','Van','Fixture','Van','VAN999',4,2);
    insert into public.shuttle_assignments(job_id,vehicle_id) values ('${id(8)}','${id(9)}');`);
  await db.exec(`select set_config('request.jwt.claim.sub','${id(1)}',false); set role authenticated;`);
  await db.query("select public.admin_record_payment($1,$2,'payment','10.00','cash','2026-11-01',null,null)", [id(10), id(4)]);
  await db.exec("reset role");
  const baseline = await audit("verify-booking-reference-relationships");
  const mapping = await audit("dry-run-booking-references");
  assert.ok(mapping.every(row => row.status === "OK"));
  assert.deepEqual(mapping.map(row => row.proposed_reference).sort(), ["AVP-000212", "AVP-000213", "AVP-000214"]);
  await db.exec(migration);
  assert.deepEqual(await audit("verify-booking-reference-relationships"), baseline);
  const verified = await audit("verify-booking-references");
  assert.equal(Number(verified.at(-1).next_sequence_candidate), 215);
  assert.equal(Number(verified.at(-1).missing_claims), 0);
  assert.deepEqual(verified.slice(0, -1).map(row => [row.booking_id, row.previous_reference, row.primary_reference]),
    mapping.map(row => [row.booking_id, row.current_reference, row.proposed_reference]));
  assert.equal(verified.find(row => row.booking_id === id(4)).primary_reference, "AVP-000213");
  assert.equal((await db.query("select count(*)::int as n from public.audit_logs where booking_id=$1 and old_data->>'reference'=$2 and new_data->>'reference'=$3",
    [id(3), "AV-2611-001124", "AVP-000212"])).rows[0].n, 1);

  await db.exec("set role authenticated");
  for (const ref of ["AVP-0212", "av-2611-001124", "AVP-000212"]) {
    const [{ result }] = (await db.query("select public.admin_list_bookings($1,null,null,null,null,null,null,'reference_asc',1) as result", [ref])).rows;
    assert.equal(result.total, 1);
    assert.equal(result.rows[0].id, id(3));
  }
  const [{ payments }] = (await db.query("select public.admin_list_payments(null,null,null,null,'AV-2611-001126',1) as payments")).rows;
  assert.equal(payments.records[0].booking_reference, "AVP-000213");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id(11)]);
  const customerLookup = async ref => (await db.query("select public.customer_lookup_booking($1) as booking", [ref])).rows[0].booking;
  for (const ref of ["AVP-0212", "AV-2611-001124", "AVP-000212"]) {
    assert.deepEqual(await customerLookup(ref), { reference: "AVP-000212", status: "draft" });
  }
  assert.equal(await customerLookup("AVP-000213"), null);
  await db.exec("set role anon");
  await assert.rejects(customerLookup("AVP-000212"), { code: "42501" });
  await db.exec("reset role");
  const create = async created => (await db.query("insert into public.bookings(customer_profile_id,created_at) values ($1,$2) returning id,reference", [id(1), created])).rows[0];
  const cancelledNumber = await create("2027-01-01T00:00Z");
  assert.equal(cancelledNumber.reference, "AVP-000215");
  await assert.rejects(db.query("update public.bookings set reference = 'AVP-999999' where id=$1", [cancelledNumber.id]), { code: "23514" });
  await db.query("delete from public.bookings where id=$1", [cancelledNumber.id]);
  await db.exec(migration);
  assert.equal((await create("2028-01-01T00:00Z")).reference, "AVP-000216");
  await db.exec("alter sequence public.booking_reference_seq restart with 999999");
  assert.equal((await create("2028-01-01T00:00Z")).reference, "AVP-999999");
  assert.equal((await create("2028-01-01T00:00Z")).reference, "AVP-1000000");

  for (const file of files.filter(file => file > "202611290035_sequential_booking_references.sql")) {
    await db.exec(await readFile(new URL(file, migrations), "utf8"));
  }

  await t.test("deleted bookings release their numbers and aliases while retaining audit records", async () => {
    const rows = async (sql, params) => (await db.query(sql, params)).rows;
    assert.deepEqual(await rows("select reference from booking_private.booking_reference_claims where booking_id=$1", [cancelledNumber.id]), []);
    const [before] = await rows("select updated_at::text as version from public.bookings where id=$1", [id(4)]);
    const edit = (bookingId, reference, version = null) => version
      ? rows("select public.admin_edit_booking_reference($1,$2,$3)", [bookingId, version, reference])
      : rows("select public.admin_edit_booking_reference(id,updated_at,$2) from public.bookings where id=$1", [bookingId, reference]);
    const remove = (reference, version = null) => version
      ? rows("select public.admin_delete_booking($1,$2,$3)", [id(4), version, reference])
      : rows("select public.admin_delete_booking(id,updated_at,$2) from public.bookings where id=$1", [id(4), reference]);
    await db.exec("set role anon");
    await assert.rejects(edit(id(4), "500", before.version), { code: "42501" });
    await assert.rejects(remove("AVP-000213", before.version), { code: "42501" });
    await db.exec("set role authenticated");
    await assert.rejects(edit(id(4), "500", before.version), { code: "42501" });
    await assert.rejects(remove("AVP-000213", before.version), { code: "42501" });
    await rows("select set_config('request.jwt.claim.sub',$1,false)", [id(1)]);
    await assert.rejects(edit(id(4), "0"), { code: "BR001" });
    await assert.rejects(edit(id(4), "212"), { code: "BR002" });
    await edit(id(4), "215", before.version);
    await edit(id(4), "  avp-500  ");
    await assert.rejects(edit(id(4), "501", before.version), { code: "AV005" });
    await edit(id(4), "501");
    for (const ref of ["AV-2611-001126", "avp-000213", "avp-000500", "AVP-000501"]) {
      const [{ result }] = await rows("select public.admin_list_bookings($1,null,null,null,null,null,null,null,1) as result", [ref]);
      assert.equal(result.rows[0].reference, "AVP-000501");
    }
    const [{ result: byPayment }] = await rows("select public.admin_list_payments(null,null,null,null,'avp-000500',1) as result");
    assert.equal(byPayment.records[0].booking_reference, "AVP-000501");

    await edit(id(3), "600");
    await rows("select set_config('request.jwt.claim.sub',$1,false)", [id(11)]);
    assert.deepEqual(await customerLookup("AVP-000212"), { reference: "AVP-000600", status: "draft" });
    assert.equal(await customerLookup("AVP-000500"), null);
    await rows("select set_config('request.jwt.claim.sub',$1,false)", [id(1)]);
    await rows("select public.admin_review_payment($1,$2,'verified',null)", [id(4), id(10)]);
    await rows("select public.admin_reverse_payment($1,$2,'Test reversal')", [id(4), id(10)]);

    await db.exec("reset role");
    const [{ assignment, vehicle }] = await rows(`select a.id as assignment, v.id as vehicle
      from public.shuttle_assignments a, public.booking_vehicles v where a.job_id=$1 and v.booking_id=$2`, [id(8), id(4)]);
    await rows("insert into public.shuttle_issues(id,assignment_id,reported_by,kind,description) values($1,$2,$3,'delay','Fixture')",
      [id(12), assignment, id(1)]);
    await rows("insert into public.booking_price_snapshots(booking_id,revision,quote) values($1,1,'{}')", [id(4)]);
    await db.exec("set role authenticated");
    await assert.rejects(remove("AVP-000500"), { code: "BR003" });
    await assert.rejects(remove("AVP-000501", before.version), { code: "AV005" });
    assert.equal((await rows("select id from public.bookings where id=$1", [id(4)])).length, 1);
    await assert.rejects(edit(id(5), "500"), { code: "BR002" });
    await remove("AVP-000501");
    await edit(id(5), "501");
    await db.exec("reset role");

    assert.deepEqual(await rows("select reference from booking_private.booking_reference_claims where booking_id=$1", [id(4)]), []);
    assert.deepEqual(await rows("select booking_id from booking_private.booking_reference_claims where reference='AVP-000501'"), [{ booking_id: id(5) }]);
    assert.equal((await rows("select count(*)::int as n from public.audit_logs where booking_id=$1 and action='delete' and old_data->>'reference'='AVP-000501'", [id(4)]))[0].n, 1);
    for (const [table, column, value] of [
      ["bookings", "id", id(4)], ["booking_vehicles", "id", vehicle], ["shuttle_jobs", "id", id(8)],
      ["shuttle_assignments", "id", assignment], ["shuttle_issues", "id", id(12)],
      ["payments", "booking_id", id(4)], ["booking_price_snapshots", "booking_id", id(4)],
    ]) assert.deepEqual(await rows(`select id from public.${table} where ${column}=$1`, [value]), []);
    const paymentLog = await rows(`select old_data->>'kind' as kind from public.audit_logs
      where booking_id=$1 and actor_profile_id=$2 and table_name='payments' and action='delete' order by kind`, [id(4), id(1)]);
    assert.deepEqual(paymentLog, [{ kind: "payment" }, { kind: "reversal" }]);
    assert.equal((await rows("select id from public.shuttle_vehicles where id=$1", [id(9)])).length, 1);
    assert.equal((await rows("select id from public.bookings where id=$1", [id(3)])).length, 1);
    await db.exec("alter sequence public.booking_reference_seq restart with 500");
    assert.equal((await create("2028-01-01T00:00Z")).reference, "AVP-000500");
    assert.equal((await create("2028-01-01T00:00Z")).reference, "AVP-000502");
  });
});
