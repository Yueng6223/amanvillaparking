import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";

const admin = "00000000-0000-4000-8000-000000000001";

async function freePort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

test("independent PostgreSQL sessions serialize capacity, refunds, dispatch, shared trips, and administrator removal", { timeout: 60000 }, async () => {
  const databaseDir = await mkdtemp(join(tmpdir(), "amanvilla-pg-"));
  const server = new EmbeddedPostgres({
    databaseDir,
    port: await freePort(),
    password: "local-test-fixture",
    persistent: false,
    postgresFlags: ["-h", "127.0.0.1"],
    initdbFlags: ["--no-locale"],
    onLog() {},
  });
  await server.initialise();
  await server.start();
  const owner = server.getPgClient("postgres", "127.0.0.1");
  const first = server.getPgClient("postgres", "127.0.0.1");
  const second = server.getPgClient("postgres", "127.0.0.1");

  try {
    await Promise.all([owner.connect(), first.connect(), second.connect()]);
    await owner.query(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.users (id uuid primary key, email text, invited_at timestamptz, email_confirmed_at timestamptz,
        encrypted_password text, banned_until timestamptz, deleted_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      grant usage on schema auth to authenticated;
    `);
    const migrations = new URL("../supabase/migrations/", import.meta.url);
    for (const file of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) {
      await owner.query(await readFile(new URL(file, migrations), "utf8"));
    }
    await owner.query("insert into auth.users (id) values ($1)", [admin]);
    await owner.query("insert into public.user_profiles (id, role, full_name, email) values ($1, 'admin', 'Test admin', 'admin@example.test')", [admin]);
    for (const client of [first, second]) {
      await client.query("set role authenticated; set statement_timeout = '10s';");
      await client.query("select set_config('request.jwt.claim.sub', $1, false)", [admin]);
    }
    await first.query("select public.admin_save_booking_rates('10.05', '7.50')");
    await first.query("select public.admin_set_parking_capacity('covered', '2035-01-01', 1)");
    async function create(plate, start, end) {
      const input = { name: "Test guest", phone: "+60123456789", type: "covered", start, end, vehicles: [{ plate, model: "Myvi" }] };
      const { rows } = await first.query("select public.admin_save_booking(null, null, $1) as id", [input]);
      const result = await first.query("select id, updated_at::text as version from public.bookings where id = $1", [rows[0].id]);
      return result.rows[0];
    }
    const confirm = (client, booking) => client.query(
      "select public.admin_booking_transition($1, $2, 'confirm', null, false)", [booking.id, booking.version],
    );
    const { rows: [{ pid }] } = await second.query("select pg_backend_pid() as pid");
    async function expectLockWait(event = "advisory") {
      for (let i = 0; i < 100; i++) {
        const { rows } = await owner.query("select wait_event from pg_stat_activity where pid = $1", [pid]);
        if (rows[0]?.wait_event === event) return;
        await delay(25);
      }
      assert.fail("The independent session did not wait on the expected PostgreSQL lock: " + event);
    }

    const left = await create("NUM111", "2038-04-01T10:00+08", "2038-04-02T10:00+08");
    const right = await create("NUM222", "2038-04-01T10:00+08", "2038-04-02T10:00+08");
    const editNumber = (client, b) => client.query(
      "select public.admin_edit_booking_reference($1,$2,'294')", [b.id,b.version]);
    await first.query("begin");
    await editNumber(first,left);
    const collision = editNumber(second,right).then(()=>null,e=>e);
    await expectLockWait();
    await first.query("commit");
    assert.equal((await collision)?.code, "BR002");

    const promotion = (session, name, start, end) => session.query(
      "select public.admin_save_scheduled_parking_rate(null,$1,'uncovered','7',$2,$3,true,false)",
      [name, start, end],
    );
    await first.query("begin");
    await promotion(first, "December offer", "2035-12-01", "2035-12-31");
    const competingRate = promotion(second, "Conflicting offer", "2035-12-31", "2036-01-03").then(() => null, error => error);
    await expectLockWait();
    await first.query("commit");
    const rejectedRate = await competingRate;
    assert.equal(rejectedRate?.code, "PR007");
    assert.match(rejectedRate.message, /December offer/);
    await promotion(second, "January offer", "2036-01-01", "2036-01-10");

    const opening = await create("AAA123", "2035-01-02T01:00+08", "2035-01-03T00:00+08");
    const overlap = await create("BBB123", "2035-01-02T12:00+08", "2035-01-03T05:00+08");
    const boundary = await create("CCC123", "2035-01-03T00:00+08", "2035-01-04T00:00+08");
    await first.query("begin");
    await confirm(first, opening);
    const outcome = confirm(second, overlap).then(() => null, error => error);
    await expectLockWait();
    await first.query("commit");
    assert.equal((await outcome)?.code, "AV001");
    assert.equal((await first.query("select status from public.bookings where id = $1", [overlap.id])).rows[0].status, "pending_confirmation");

    await first.query("begin");
    await confirm(first, boundary);
    const reduction = second.query("select public.admin_set_parking_capacity('covered', '2035-01-03', 0)")
      .then(() => null, error => error);
    await expectLockWait();
    await first.query("commit");
    assert.equal((await reduction)?.code, "PK002");
    assert.equal((await first.query("select count(*)::int as count from public.bookings where status = 'confirmed'")).rows[0].count, 2);

    const original = await create("UND100", "2035-04-12T08:00+08", "2035-04-13T08:00+08");
    const replacement = await create("UND200", "2035-04-12T08:00+08", "2035-04-13T08:00+08");
    await confirm(first, original);
    await first.query("select public.admin_perform_booking_action(id,updated_at,'cancel',null,'Test') from public.bookings where id=$1", [original.id]);
    const { rows: [{ token }] } = await first.query("select public.admin_booking_undo_options($1)->0->>'token' token", [original.id]);
    await first.query("begin");
    await confirm(first, replacement);
    const racingUndo = second.query("select public.admin_undo_booking_action($1)", [token]).then(() => null, error => error);
    await expectLockWait();
    await first.query("commit");
    assert.equal((await racingUndo)?.code, "AV001");
    assert.equal((await first.query("select status from public.bookings where id=$1", [original.id])).rows[0].status, "cancelled");

    const entries = ["00000000-0000-4000-8000-000000000101", "00000000-0000-4000-8000-000000000102", "00000000-0000-4000-8000-000000000103"];
    const record = (id, kind, amount) => first.query(
      "select public.admin_record_payment($1, $2, $3, $4, 'cash', '2026-01-01', null, null)", [id, opening.id, kind, amount],
    );
    const verify = (client, id) => client.query("select public.admin_review_payment($1, $2, 'verified', null)", [opening.id, id]);
    await record(entries[0], "payment", "100.00");
    await verify(first, entries[0]);
    await record(entries[1], "refund", "80.00");
    await record(entries[2], "refund", "80.00");
    await first.query("begin");
    await verify(first, entries[1]);
    const competingRefund = verify(second, entries[2]).then(() => null, error => error);
    await expectLockWait("transactionid");
    await first.query("commit");
    assert.equal((await competingRefund)?.code, "PM004");
    const { rows: ledger } = await first.query("select public.admin_booking_payments($1) as summary", [opening.id]);
    assert.equal(ledger[0].summary.net, "20.00");

    const { rows: [{ id: driver }] } = await first.query("select public.admin_save_driver(null,'Concurrent driver',null,'RACE-1',true) as id");
    const { rows: [{ id: vehicle }] } = await first.query("select public.admin_save_shuttle_vehicle(null,'Concurrent van','RACE1','Van',8,5,true) as id");
    for (let day = 0; day < 7; day++) await first.query("select public.admin_save_driver_shift($1,null,$2,'00:00','24:00',null,null,true)", [driver, day]);
    await first.query(`update public.shuttle_routes set estimated_duration_minutes = 110, fare_myr = 12.10
      where origin = (select id from public.shuttle_locations where name = 'AmanVilla Parking')
        and destination = (select id from public.shuttle_locations where name = 'KLIA T2')`);
    async function shuttle(plate, requested = "2035-01-05T23:00+08") {
      const { rows: [{ id }] } = await first.query("select public.admin_save_booking(null,null,$1) as id", [{
        name: "Dispatch race guest", phone: "+60123456789", type: "covered", start: "2035-01-05T04:00+08", end: "2035-01-07T00:00+08",
        vehicles: [{ plate, model: "Myvi" }], departure: { enabled: true, requested, origin: "AmanVilla Parking", destination: "KLIA T2", passengers: 4, suitcases: 2, transferPreference: "together" },
      }]);
      return (await first.query(`select j.id, j.updated_at::text as version, b.id as booking_id, b.updated_at::text as booking_version
        from public.shuttle_jobs j join public.bookings b on b.id=j.booking_id where b.id=$1`, [id])).rows[0];
    }
    await first.query("select public.admin_set_parking_capacity('covered', '2035-01-05', 10)");
    const reservationA = await shuttle("RESVA1", "2035-01-06T16:00+08");
    const reservationB = await shuttle("RESVB2", "2035-01-06T16:00+08");
    const reserve = (session, trip) => session.query(`select public.admin_confirm_with_vehicle_quote($1,$2,null,'{"departure":1}')`,
      [trip.booking_id, trip.booking_version]);
    await first.query("begin");
    await reserve(first, reservationA);
    const competingVehicle = reserve(second, reservationB).then(() => null, error => error);
    await expectLockWait();
    await first.query("commit");
    assert.equal((await competingVehicle)?.code, "PR006");
    assert.deepEqual((await first.query("select status from public.bookings where id=$1", [reservationB.booking_id])).rows,
      [{ status: "pending_confirmation" }]);

    const tripA = await shuttle("DSPA1");
    const tripB = await shuttle("DSPB2");
    const assign = (client, trip) => client.query(
      "select public.admin_save_dispatch($1,$2,$3,null)",
      [trip.id, trip.version, JSON.stringify([{ driver_id: driver, vehicle_id: vehicle }])],
    );
    await first.query("begin");
    await assign(first, tripA);
    const competingTrip = assign(second, tripB).then(() => null, error => error);
    await expectLockWait();
    await first.query("commit");
    assert.equal((await competingTrip)?.code, "DS004");
    assert.deepEqual((await first.query("select job_id from public.shuttle_assignments where driver_id = $1 and released_at is null", [driver])).rows, [{ job_id: tripA.id }]);
    assert.equal((await first.query("select scheduled_pickup_at from public.shuttle_jobs where id = $1", [tripB.id])).rows[0].scheduled_pickup_at, null);

    const profileA = "00000000-0000-4000-8000-000000000601";
    const profileB = "00000000-0000-4000-8000-000000000602";
    await owner.query("insert into auth.users(id,email) values ($1,'race-a@example.test'),($2,'race-b@example.test')", [profileA, profileB]);
    const { rows: [{ id: driverB }] } = await first.query("select public.admin_save_driver(null,'Second concurrent driver',null,'RACE-2',true) as id");
    const { rows: [{ id: vehicleB }] } = await first.query("select public.admin_save_shuttle_vehicle(null,'Concurrent van B','RACE2','Van',8,5,true) as id");
    await first.query("select public.admin_link_driver_invite($1,$2,'race-a@example.test')", [driver, profileA]);
    await first.query("select public.admin_link_driver_invite($1,$2,'race-b@example.test')", [driverB, profileB]);
    for (let day = 0; day < 7; day++) await first.query("select public.admin_save_driver_shift($1,null,$2,'00:00','24:00',null,null,true)", [driverB, day]);
    const { rows: [{ pickup }] } = await first.query(`select
      ((now() at time zone 'Asia/Kuala_Lumpur')::date + time '23:00') at time zone 'Asia/Kuala_Lumpur' as pickup`);
    const sharedTrip = await shuttle("SHARED1", pickup.toISOString());
    await first.query("select public.admin_save_dispatch($1,$2,$3,null)", [sharedTrip.id, sharedTrip.version, JSON.stringify([
      { driver_id: driver, vehicle_id: vehicle }, { driver_id: driverB, vehicle_id: vehicleB },
    ])]);
    const { rows: pairs } = await first.query("select id,driver_id from public.shuttle_assignments where job_id=$1 and released_at is null", [sharedTrip.id]);
    const assignmentA = pairs.find(pair => pair.driver_id === driver).id;
    const assignmentB = pairs.find(pair => pair.driver_id === driverB).id;
    await first.query("select set_config('request.jwt.claim.sub',$1,false)", [profileA]);
    await second.query("select set_config('request.jwt.claim.sub',$1,false)", [profileB]);
    const step = (client, assignment, progress) => client.query("select public.driver_update_progress($1,$2)", [assignment, progress]);
    await step(first, assignmentA, "on_the_way");
    await step(second, assignmentB, "on_the_way");
    await first.query("begin");
    await step(first, assignmentA, "completed");
    const secondCompletion = step(second, assignmentB, "completed").then(() => null, error => error);
    await expectLockWait("transactionid");
    assert.equal((await owner.query("select status from public.shuttle_jobs where id=$1", [sharedTrip.id])).rows[0].status, "in_transit");
    await first.query("commit");
    assert.equal(await secondCompletion, null);
    assert.equal((await owner.query("select status from public.shuttle_jobs where id=$1", [sharedTrip.id])).rows[0].status, "completed");

    const otherAdmin = "00000000-0000-4000-8000-000000000603";
    await owner.query("insert into auth.users (id) values ($1)", [otherAdmin]);
    await owner.query("insert into public.user_profiles (id, role, full_name, email) values ($1, 'admin', 'Other admin', 'other@example.test')", [otherAdmin]);
    await first.query("select set_config('request.jwt.claim.sub',$1,false)", [admin]);
    await second.query("select set_config('request.jwt.claim.sub',$1,false)", [otherAdmin]);
    await first.query("begin");
    await first.query("select public.admin_remove_administrator($1)", [otherAdmin]);
    const competingRemoval = second.query("select public.admin_remove_administrator($1)", [admin]).then(() => null, error => error);
    await expectLockWait();
    await first.query("commit");
    assert.equal((await competingRemoval)?.code, "42501");
    assert.deepEqual((await owner.query("select id from public.user_profiles where role = 'admin' and is_active")).rows, [{ id: admin }]);

    await Promise.all([first.query("reset role"), second.query("reset role")]);
    const insertBooking = async client => (await client.query(
      "insert into public.bookings(customer_profile_id) values ($1) returning reference", [admin],
    )).rows[0].reference;
    const bookingNumber = reference => BigInt(reference.slice(4));
    await first.query("begin");
    const heldReference = await insertBooking(first);
    const concurrentReference = await insertBooking(second);
    assert.match(concurrentReference, /^AVP-\d{6,}$/);
    assert.equal(bookingNumber(concurrentReference), bookingNumber(heldReference) + 1n);
    await first.query("rollback");
    assert.equal(bookingNumber(await insertBooking(first)), bookingNumber(concurrentReference) + 1n);
  } finally {
    await first.end();
    await second.end();
    await owner.end();
    const stopped = server.stop();
    if (process.platform === "win32" && !await Promise.race([stopped.then(() => true), delay(300, false)])) {
      // Restricted Windows runners can block taskkill. PostgreSQL can stop its own test cluster.
      const { pg_ctl } = await import("@embedded-postgres/windows-x64");
      await Promise.race([stopped, promisify(execFile)(pg_ctl, ["-D", databaseDir, "-m", "fast", "-w", "stop"])])
        .catch(() => stopped);
    }
    await stopped;
  }
});
