import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const id = number => `00000000-0000-0000-0000-${String(number).padStart(12, "0")}`;

test("PostgreSQL enforces staff authorization, assigned-job isolation, and customer access", async t => {
  const db = new PGlite({ extensions: { btree_gist, pgcrypto } });
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, invited_at timestamptz, email_confirmed_at timestamptz,
      encrypted_password text, banned_until timestamptz, deleted_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    grant usage on schema auth to anon, authenticated;
  `);

  const migrations = new URL("../supabase/migrations/", import.meta.url);
  for (const file of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) {
    if (file.startsWith("202611250020")) {
      await db.exec(`
        insert into public.booking_rates values (1, 10.05, 7.50, 12.10, 9.20);
        select public.submit_guest_booking('${id(799)}', '{
          "name":"Historical quote","phone":"+60123456789","type":"covered","start":"2045-01-01T23:30+08",
          "end":"2045-01-02T00:30+08","vehicles":[{"plate":"LEGACY1","model":"Myvi"}]}', 'historical-ip', 'historical-phone');
      `);
    }
    if (file.startsWith("202611250024")) {
      await db.exec(`
        update public.shuttle_routes set fare_myr = 30;
        select public.submit_guest_booking('${id(798)}', jsonb_build_object(
          'name','Legacy shuttle quote','phone','+60123456788','type','covered','start','2046-01-01T10:00+08',
          'end','2046-01-02T10:00+08','vehicles','[{"plate":"LEGACY2","model":"Myvi"}]'::jsonb,
          'departure', jsonb_build_object('pickup','2046-01-01T11:00+08','passengers',6,'suitcases',5,
            'routeId', (select r.id from public.shuttle_routes r join public.shuttle_locations o on o.id=r.origin
              join public.shuttle_locations d on d.id=r.destination where o.name='AmanVilla Parking' and d.name='KLIA T1'))),
          'legacy-shuttle-ip', 'legacy-shuttle-phone');
      `);
    }
    await db.exec(await readFile(new URL(file, migrations), "utf8"));
  }

  await db.exec(`
    insert into auth.users (id) values ('${id(1)}'), ('${id(2)}'), ('${id(3)}'),
      ('${id(4)}'), ('${id(5)}'), ('${id(6)}');
    insert into public.user_profiles (id, role, full_name, email, phone) values
      ('${id(1)}', 'admin', 'Admin', 'admin@example.test', null),
      ('${id(2)}', 'driver', 'Driver A', 'a@example.test', null),
      ('${id(3)}', 'driver', 'Driver B', 'b@example.test', null),
      ('${id(4)}', 'customer', 'Guest A', 'guest-a@example.test', '+601111'),
      ('${id(5)}', 'customer', 'Guest B', 'guest-b@example.test', '+602222');
    update public.shuttle_routes set fare_myr = case
      when origin = (select id from public.shuttle_locations where name = 'AmanVilla Parking') then 12.10 else 9.20 end;
    insert into public.shuttle_vehicles (name, registration_number, vehicle_type, passenger_capacity, large_suitcase_capacity)
      values ('Configured fixture van', 'CFG111', 'Van', 4, 3);
    insert into public.drivers (id, profile_id, licence_number) values
      ('${id(12)}', '${id(2)}', 'A'), ('${id(13)}', '${id(3)}', 'B');
    insert into public.driver_working_hours (driver_id, day_of_week, start_time, end_time)
      select driver_id, weekday, time '00:00', time '23:59'
      from (values ('${id(12)}'::uuid), ('${id(13)}'::uuid)) drivers(driver_id)
      cross join generate_series(0, 6) weekday;
    insert into public.bookings (id, customer_profile_id) values
      ('${id(24)}', '${id(4)}'), ('${id(25)}', '${id(5)}'), ('${id(26)}', '${id(2)}');
    insert into public.payments (booking_id, amount, method) values
      ('${id(24)}', 25, 'cash'), ('${id(26)}', 50, 'cash');
    insert into public.shuttle_jobs
      (id, booking_id, job_type, status, scheduled_pickup_at, expected_end_at, pickup_location, destination, notes)
    values
      ('${id(34)}', '${id(24)}', 'departure', 'scheduled', '2026-11-23 10:00+08', '2026-11-23 11:00+08', 'Lobby', 'Airport', 'Private'),
      ('${id(35)}', '${id(25)}', 'departure', 'in_transit', '2026-11-23 12:00+08', '2026-11-23 13:00+08', 'Airport', 'Lobby', 'Private'),
      ('${id(36)}', '${id(26)}', 'departure', 'scheduled', '2026-11-23 14:00+08', '2026-11-23 15:00+08', 'Lobby', 'Airport', 'Private'),
      ('${id(37)}', '${id(24)}', 'return', 'scheduled', '2026-11-23 16:00+08', '2026-11-23 17:00+08', 'Airport', 'Lobby', 'Private');
    insert into public.shuttle_assignments (job_id, driver_id) values
      ('${id(34)}', '${id(12)}'), ('${id(35)}', '${id(13)}'), ('${id(37)}', '${id(12)}');
    update public.shuttle_jobs set status = 'completed' where id = '${id(37)}';
  `);

  async function setDatabaseRole(role, subject = "") {
    await db.exec(`reset role; set role ${role};`);
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [subject]);
  }

  async function rows(sql, args) {
    return (await db.query(sql, args)).rows;
  }

  async function addRoute(destination, minutes, buffer = 0) {
    const [{ id }] = await rows("insert into public.shuttle_locations(name) values ($1) returning id", [destination]);
    await rows(`insert into public.shuttle_routes(origin,destination,estimated_duration_minutes,buffer_minutes,fare_myr)
      select id,$1,$2,$3,12.10 from public.shuttle_locations where name = 'AmanVilla Parking'`, [id, minutes, buffer]);
    return { origin: "AmanVilla Parking", destination, transferPreference: "together" };
  }

  await t.test("anonymous callers cannot execute staff RPCs", async () => {
    await setDatabaseRole("anon");
    await assert.rejects(rows("select * from public.assigned_driver_jobs()"), { code: "42501" });
    await assert.rejects(rows("select public.provision_invited_driver($1, $2, $3, $4)",
      [id(6), "new@example.test", "New driver", "NEW"]), { code: "42501" });
  });

  await t.test("drivers cannot read operational tables or use the retired schedule RPC", async () => {
    for (const driver of [2, 3]) {
      await setDatabaseRole("authenticated", id(driver));
      await assert.rejects(rows("select * from public.assigned_driver_jobs()"), { code: "42501" });
      for (const table of ["bookings", "payments", "shuttle_jobs", "shuttle_assignments", "drivers"]) {
        assert.deepEqual(await rows(`select id from public.${table}`), []);
      }
      assert.deepEqual(await rows("select id from public.user_profiles"), [{ id: id(driver) }]);
    }
  });

  await t.test("driver cannot self-escalate, provision accounts, or execute admin mutations", async () => {
    await setDatabaseRole("authenticated", id(2));
    assert.deepEqual(await rows("update public.user_profiles set role = 'admin' where id = $1 returning id", [id(2)]), []);
    await assert.rejects(rows("select public.provision_invited_driver($1, $2, $3, $4)",
      [id(6), "new@example.test", "New driver", "NEW"]), { code: "42501" });
    await assert.rejects(rows("select public.admin_booking_transition($1, null, 'confirm', null, true)", [id(24)]), { code: "42501" });
  });

  await t.test("customers retain access to their own bookings and payments only", async () => {
    await setDatabaseRole("authenticated", id(4));
    assert.deepEqual(await rows("select id from public.bookings"), [{ id: id(24) }]);
    assert.deepEqual(await rows("select booking_id from public.payments"), [{ booking_id: id(24) }]);
    await assert.rejects(rows("select public.driver_portal_schedule()"), { code: "42501" });
  });

  await t.test("admins can provision a driver atomically and cannot use the driver RPC", async () => {
    await setDatabaseRole("authenticated", id(1));
    await assert.rejects(rows("select public.driver_portal_schedule()"), { code: "42501" });
    assert.equal((await rows("select id from public.payments")).length, 2);
    await assert.rejects(rows("select public.provision_invited_driver($1, $2, $3, $4)",
      [id(6), "new@example.test", "New driver", "A"]), { code: "23505" });
    assert.deepEqual(await rows("select role from public.user_profiles where id = $1", [id(6)]), []);
    await rows("select public.provision_invited_driver($1, $2, $3, $4)",
      [id(6), "NEW@example.test", "New driver", "new"]);
    assert.deepEqual(await rows("select role, email from public.user_profiles where id = $1", [id(6)]),
      [{ role: "driver", email: "new@example.test" }]);
  });

  await t.test("guest requests are private, atomic, deduplicated, rate limited, and consume capacity only after confirmation", async () => {
    await setDatabaseRole("anon");
    await assert.rejects(rows("select id from public.shuttle_routes"), { code: "42501" });
    await setDatabaseRole("authenticated", id(2));
    assert.deepEqual(await rows("select id from public.shuttle_routes"), []);
    await setDatabaseRole("service_role");
    const [route] = await rows(`select r.id from public.shuttle_routes r
      join public.shuttle_locations a on a.id = r.origin join public.shuttle_locations b on b.id = r.destination
      where a.name = 'AmanVilla Parking' and b.name = 'KLIA T1'`);
    const draft = {
      name: "Guest", phone: "+60123456789", email: null, type: "covered",
      start: "2027-01-01T01:00:00Z", end: "2027-01-02T02:00:00Z",
      vehicles: [{ plate: "ABC123", model: "Myvi" }, { plate: "XYZ456", model: "Vios" }],
      departure: { pickup: "2027-01-01T02:00:00Z", routeId: route.id, passengers: 3, suitcases: 2, flight: "MH123", notes: "Stroller", transferPreference: "together" },
      return: null,
    };
    const submit = async (key, data = draft) => (await rows(
      "select public.submit_guest_booking($1, $2, $3, $4) as result",
      [id(key), JSON.stringify(data), "test-ip", "test-phone"],
    ))[0].result;
    const check = async () => (await rows("select public.check_guest_parking($1, $2, $3, 99, $4) as result",
      [draft.type, draft.start, draft.end, "test-ip"]))[0].result;

    await setDatabaseRole("anon");
    await assert.rejects(submit(50), { code: "42501" });
    await setDatabaseRole("service_role");
    assert.deepEqual(await check(), { status: "ok", available: true });
    const receipt = await submit(50);
    assert.match(receipt.reference, /^AVP-\d{6,}$/);
    assert.deepEqual(await submit(50), receipt);
    assert.deepEqual(await submit(51), { status: "duplicate" });
    assert.deepEqual(await submit(50, { ...draft, name: "Changed" }), { status: "conflict" });
    assert.deepEqual(await check(), { status: "ok", available: true });
    await assert.rejects(submit(52, { ...draft, vehicles: [{ plate: "lowercase", model: "Myvi" }] }), { code: "23514" });
    assert.equal((await submit(53, { ...draft, name: "Guest 2" })).status, "ok");
    assert.equal((await submit(54, { ...draft, name: "Guest 3" })).status, "ok");
    assert.equal((await submit(55, { ...draft, name: "Guest 4" })).status, "ok");
    assert.deepEqual(await submit(56, { ...draft, name: "Guest 5" }), { status: "limited" });

    await setDatabaseRole("authenticated", id(4));
    assert.deepEqual(await rows("select id from public.bookings where reference = $1", [receipt.reference]), []);
    await setDatabaseRole("authenticated", id(1));
    const [booking] = await rows("select id, status, guest_email from public.bookings where reference = $1", [receipt.reference]);
    assert.equal(booking.status, "pending_confirmation");
    assert.equal(booking.guest_email, null);
    assert.equal((await rows("select id from public.booking_vehicles where booking_id = $1 and parking_space_code is null", [booking.id])).length, 2);
    assert.deepEqual(await rows("select status, requested_passengers, scheduled_pickup_at, flight_number from public.shuttle_jobs where booking_id = $1", [booking.id]),
      [{ status: "draft", requested_passengers: 3, scheduled_pickup_at: null, flight_number: "MH123" }]);
    assert.deepEqual(await rows("select id from public.payments where booking_id = $1", [booking.id]), []);
    assert.deepEqual(await rows("select id from public.bookings where submission_key = $1", [id(52)]), []);
    const [{ updated_at: version, quote: confirmation }] = await rows(
      `select updated_at, public.admin_preview_vehicle_confirmation(id, updated_at, '{"departure":1}') as quote from public.bookings where id = $1`, [booking.id]);
    await rows(`select public.admin_confirm_with_vehicle_quote($1,$2,$3,'{"departure":1}')`, [booking.id, version, JSON.stringify(confirmation)]);
    await setDatabaseRole("service_role");
    assert.deepEqual(await check(), { status: "ok", available: false });

    await setDatabaseRole("authenticated", id(1));
    const [job] = await rows(`select id, pickup_location, destination, route_id, route_duration_minutes, route_buffer_minutes
      from public.shuttle_jobs where booking_id = $1`, [booking.id]);
    assert.deepEqual({ ...job, id: undefined }, {
      id: undefined, pickup_location: "AmanVilla Parking", destination: "KLIA T1",
      route_id: route.id, route_duration_minutes: 20, route_buffer_minutes: 10,
    });
    await assert.rejects(rows(`select public.admin_save_dispatch(id, updated_at, '2027-01-01 10:00+08',
      '2027-01-01 10:29+08', '[]'::jsonb, null) from public.shuttle_jobs where id = $1`, [job.id]), { code: "42883" });
    const savedFare = () => rows("select quote->>'departure' as fare from public.booking_price_snapshots where booking_id = $1 order by revision", [booking.id]);
    assert.deepEqual(await savedFare(), [{ fare: null }, { fare: "12.10" }]);
    await rows("update public.shuttle_routes set is_active = false, estimated_duration_minutes = 40, fare_myr = 40 where id = $1", [route.id]);
    assert.deepEqual(await savedFare(), [{ fare: null }, { fare: "12.10" }]);
    assert.ok((await rows("select id from public.audit_logs where table_name = 'shuttle_routes' and record_id = $1 and new_data->>'fare_myr' = '40.00'", [route.id])).length);
    const [{ detail: plan }] = await rows("select public.admin_dispatch_job($1) as detail", [job.id]);
    assert.equal(Date.parse(plan.dispatch_start), Date.parse(draft.departure.pickup));
    assert.equal(Date.parse(plan.dispatch_end), Date.parse(draft.departure.pickup) + 30 * 60_000);
    await rows("select public.admin_save_dispatch($1,$2,'[]'::jsonb,null)", [job.id, plan.version]);
    const [{ detail: saved }] = await rows("select public.admin_dispatch_job($1) as detail", [job.id]);
    assert.equal(saved.scheduled_pickup_at, saved.dispatch_start);
    assert.equal(saved.expected_end_at, saved.dispatch_end);
    assert.equal((await rows("select count(*)::int as n from public.shuttle_routes where is_active"))[0].n, 5);
    await setDatabaseRole("service_role");
    await assert.rejects(rows("select public.submit_guest_booking($1, $2, $3, $4)",
      [id(57), JSON.stringify({ ...draft, name: "Disabled route" }), "disabled-ip", "disabled-phone"]), { code: "RT001" });
    assert.deepEqual(await submit(50), receipt);
  });

  await t.test("admin list and lifecycle enforce capacity, preserve history, and release cancelled resources", async () => {
    await db.exec("reset role; update public.parking_capacity_rules set capacity = 2 where parking_type = 'uncovered'");
    await setDatabaseRole("authenticated", id(1));
    const leg = {
      enabled: true, requested: "2028-01-01T03:00:00Z",
      ...await addRoute("Manual fixture", 50, 10), passengers: 2, suitcases: 1,
    };
    const input = {
      name: "Manual Guest", phone: "+60123400000", type: "uncovered", start: "2028-01-01T01:00:00Z",
      end: "2028-01-02T02:00:00Z", vehicles: [{ plate: "ABC123", model: "Myvi" }], departure: leg,
    };
    const save = async (data, bookingId = null, version = null) => (await rows(
      "select public.admin_save_booking($1, $2, $3) as id", [bookingId, version, JSON.stringify(data)],
    ))[0].id;
    const detail = async bookingId => (await rows("select public.admin_booking_detail($1) as data", [bookingId]))[0].data;
    const transition = (record, operation, reviewed = false, reason = null) => rows(
      "select public.admin_booking_transition($1, $2, $3, $4, $5)", [record.id, record.updated_at, operation, reason, reviewed],
    );
    const list = async (...args) => (await rows(
      "select public.admin_list_bookings($1,$2,$3,$4,$5,$6,$7,$8,$9) as data", args,
    ))[0].data;

    const [{ detail: legacy }] = await rows("select public.admin_dispatch_job($1) as detail", [id(34)]);
    assert.equal(legacy.dispatch_start, legacy.scheduled_pickup_at);
    assert.equal(legacy.dispatch_end, legacy.expected_end_at);
    await assert.rejects(save({ ...input, departure: { ...leg, requested: null } }), { code: "RT004" });
    await assert.rejects(save({ ...input, departure: { ...leg, destination: "Unknown route" } }), { code: "RT001" });
    const first = await save(input);
    const second = await save({ ...input, name: "Second Guest", departure: null, vehicles: [
      { plate: "QWE111", model: "Myvi" }, { plate: "ASD222", model: "Vios" },
    ] });
    const rejected = await save({ ...input, name: "Rejected Guest", departure: null });
    let firstDetail = await detail(first);
    assert.equal(firstDetail.booking.status, "pending_confirmation");
    assert.equal(firstDetail.staffing, "unassigned");
    assert.notEqual(firstDetail.jobs[0].requested_pickup_at, firstDetail.jobs[0].scheduled_pickup_at);
    for (const term of ["abc 123", "Manual Guest", "01234-0000", firstDetail.booking.reference]) {
      assert.deepEqual((await list(term, "2028-01-01", "2028-01-01", "pending_confirmation", "uncovered", "pending", "unassigned", "checkin", 1)).rows.map(row => row.id), [first]);
    }
    assert.equal((await list(null, null, null, null, null, null, null, "submitted", 2)).rows.length, 0);
    const beforeConfirmation = firstDetail.booking;
    await assert.rejects(transition(beforeConfirmation, "confirm"), { code: "VC001" });
    await rows(`select public.admin_confirm_with_vehicle_quote($1,$2,null,'{"departure":1}')`,
      [beforeConfirmation.id, beforeConfirmation.updated_at]);
    const [{ id: smallVehicle }] = await rows("select public.admin_save_shuttle_vehicle(null, 'Small fixture', 'SML111', 'Car', 1, 0, true) as id");
    await rows(`select public.admin_save_dispatch(id, updated_at,
      jsonb_build_array(jsonb_build_object('driver_id', $2::uuid, 'vehicle_id', $3::uuid)), 'Fixture shortage')
      from public.shuttle_jobs where id = $1`, [firstDetail.jobs[0].id, id(12), smallVehicle]);
    firstDetail = await detail(first);
    assert.equal(firstDetail.staffing, "partial");
    assert.equal(firstDetail.booking.status, "confirmed");
    await assert.rejects(transition(beforeConfirmation, "check_in"), { code: "AV005" });
    const secondDetail = await detail(second);
    await assert.rejects(transition(secondDetail.booking, "confirm"), /Parking capacity unavailable/);

    firstDetail = await detail(first);
    const currentVehicle = { ...input.vehicles[0], id: firstDetail.vehicles[0].id };
    await assert.rejects(save({ ...input, vehicles: [currentVehicle, { plate: "DEF234" }, { plate: "XYZ567" }] }, first, firstDetail.booking.updated_at), { code: "AV001" });
    assert.equal((await detail(first)).vehicles.length, 1);
    const job = firstDetail.jobs[0];
    await rows("select public.admin_save_resource_block('driver', $1, null, '2028-01-01T06:00:00Z', '2028-01-01T07:00:00Z', 'Test leave', false)", [id(12)]);
    await save({ ...input, vehicles: [currentVehicle], departure: {
      ...leg, version: job.updated_at, requested: "2028-01-01T06:00:00Z",
    } }, first, firstDetail.booking.updated_at);
    firstDetail = await detail(first);
    assert.equal(firstDetail.jobs[0].scheduled_pickup_at, job.scheduled_pickup_at);
    assert.match(firstDetail.jobs[0].assignment_conflict, /previous schedule was kept/);
    await assert.rejects(rows(`select public.admin_save_dispatch(id, updated_at,
      jsonb_build_array(jsonb_build_object('driver_id', $2::uuid, 'vehicle_id', $3::uuid)), 'Fixture shortage')
      from public.shuttle_jobs where id = $1`, [job.id, id(12), smallVehicle]), { code: "DS004", detail: "driver:unavailable" });
    await transition(firstDetail.booking, "cancel", false, "Customer requested cancellation");
    firstDetail = await detail(first);
    assert.equal(firstDetail.booking.status, "cancelled");
    assert.equal(firstDetail.jobs[0].status, "cancelled");
    assert.ok(firstDetail.jobs[0].assignments[0].released_at);
    assert.ok(firstDetail.history.some(event => event.new_data?.cancellation_reason === "Customer requested cancellation"));
    assert.equal(firstDetail.paymentStatus, "pending");

    await transition(secondDetail.booking, "confirm");
    await transition((await detail(second)).booking, "check_in");
    const checkedIn = (await detail(second)).booking;
    assert.equal(checkedIn.status, "confirmed");
    assert.ok(checkedIn.checked_in_at);
    await transition(checkedIn, "check_out");
    assert.ok((await detail(second)).booking.checked_out_at);
    await transition((await detail(rejected)).booking, "reject", false, "Could not meet request");
    assert.equal((await list("Rejected Guest", null, null, "rejected", null, null, "none", "status", 1)).total, 1);

    await setDatabaseRole("authenticated", id(2));
    await assert.rejects(detail(first), { code: "42501" });
    await assert.rejects(save(input), { code: "42501" });
  });

  await t.test("parking calendar uses half-open intervals and preserves effective capacity changes", async () => {
    await setDatabaseRole("authenticated", id(1));
    async function reserve(plates, start, end, type = "covered", confirmed = true) {
      const input = { name: "Parking Fixture", phone: "+60123456789", type, start, end,
        vehicles: plates.map(plate => ({ plate, model: "Myvi" })) };
      const [{ id: bookingId }] = await rows("select public.admin_save_booking(null, null, $1) as id", [JSON.stringify(input)]);
      if (confirmed) await rows("select public.admin_booking_transition(id, updated_at, 'confirm', null, false) from public.bookings where id = $1", [bookingId]);
      return bookingId;
    }

    const crossMonth = await reserve(["AAA111", "AAA222"], "2032-01-31T23:00+08", "2032-02-01T10:00+08");
    const midnightDeparture = await reserve(["OUT111"], "2032-01-31T22:00+08", "2032-02-01T00:00+08");
    await reserve(["BBB111"], "2032-02-01T04:00+08", "2032-02-01T11:00+08");
    await reserve(["CCC111", "CCC222"], "2032-02-01T10:00+08", "2032-02-02T00:00+08");
    await reserve(["DDD111", "DDD222", "DDD333", "DDD444"], "2032-02-01T03:00+08", "2032-02-02T00:00+08", "covered", false);
    await reserve(["EEE111"], "2032-02-01T09:00+08", "2032-02-01T11:00+08", "uncovered");

    const overview = async (month, day) => (await rows("select public.admin_parking_overview($1, $2) as data", [month, day]))[0].data;
    const setCapacity = (day, capacity) => rows("select public.admin_set_parking_capacity('covered', $1, $2)", [day, capacity]);
    const january = await overview("2032-01-01", "2032-01-31");
    assert.equal(january.calendar.find(row => row.day === "2032-01-31" && row.parking_type === "covered").peak_occupied, 3);
    const february = await overview("2032-02-01", "2032-02-01");
    assert.equal(february.calendar.length, 58);
    assert.equal(february.calendar.find(row => row.day === "2032-02-01" && row.parking_type === "uncovered").peak_occupied, 1);
    const opening = february.segments.find(row => row.parking_type === "covered");
    assert.equal(opening.occupied, 2);
    const closing = february.segments.find(row => row.parking_type === "covered" && row.starts_at === "2032-02-01T02:00:00+00:00");
    assert.equal(closing.occupied, 3);
    assert.equal(february.bookings.find(row => row.id === crossMonth).occupying, true);
    assert.deepEqual(february.bookings.filter(row => row.id === midnightDeparture).map(row => [row.occupying, row.checks_out]), [[false, true]]);
    assert.equal(february.calendar.find(row => row.day === "2032-02-01" && row.parking_type === "covered").peak_pending, 4);

    await assert.rejects(setCapacity("2032-02-01", 2), { code: "PK002", detail: "2032-02-01 04:00" });
    await assert.rejects(setCapacity("2020-01-01", 2), { code: "PK001" });
    await setCapacity("2032-02-03", 8);
    await setCapacity("2032-02-01", 3);
    await setCapacity("2032-02-02", 0);
    await setCapacity("2032-02-03", 7);
    const changed = await overview("2032-02-01", "2032-02-01");
    const selected = changed.calendar.find(row => row.day === "2032-02-01" && row.parking_type === "covered");
    assert.equal(selected.minimum_available, 0);
    assert.equal(selected.peak_percent, 100);
    assert.deepEqual(changed.rules.filter(row => row.parking_type === "covered").map(row => row.capacity), [7, 0, 3, 100]);
    assert.ok(changed.changes.some(row => row.old_data?.capacity === 8 && row.new_data?.capacity === 7));
    const tomorrow = await overview("2032-02-01", "2032-02-02");
    assert.ok(tomorrow.segments.filter(row => row.parking_type === "covered").every(row => row.occupied === 0 && row.capacity === 0));
    assert.ok(tomorrow.bookings.some(row => !row.occupying && row.checks_out));

    await setDatabaseRole("authenticated", id(2));
    await assert.rejects(overview("2032-02-01", "2032-02-01"), { code: "42501" });
    await assert.rejects(setCapacity("2032-02-01", 10), { code: "42501" });
  });

  await t.test("payments are admin-only, exact, reversible, and independent of booking confirmation", async () => {
    await setDatabaseRole("authenticated", id(1));
    const input = { name: "Payment Fixture", phone: "+60123456789", type: "covered", start: "2032-03-01T10:00+08",
      end: "2032-03-02T10:00+08", vehicles: [{ plate: "PAY111", model: "Myvi" }] };
    const [{ id: booking }] = await rows("select public.admin_save_booking(null, null, $1) as id", [JSON.stringify(input)]);
    const sum = async () => (await rows("select public.admin_booking_payments($1) as data", [booking]))[0].data;
    const record = (key, kind, amount, method = "cash") => rows(
      "select public.admin_record_payment($1, $2, $3, $4, $5, '2026-01-01', 'REF', 'Notes')", [id(key), booking, kind, amount, method],
    );
    const review = (key, decision = "verified", reason = null) => rows("select public.admin_review_payment($1, $2, $3, $4)", [booking, id(key), decision, reason]);
    const reverse = key => rows("select public.admin_reverse_payment($1, $2, 'Correction')", [booking, id(key)]);
    const changeTotal = (total, reason = null) => rows("select public.admin_set_booking_total($1,$2,$3)", [booking, total, reason]);
    await assert.rejects(changeTotal("0.301"), { code: "PM001" });
    await changeTotal("0.30", "Fixture adjustment");
    await assert.rejects(changeTotal("0.40"), { code: "PM003" });
    await assert.rejects(record(90, "payment", "-1"), { code: "PM001" });
    await record(91, "deposit", "0.10", "e_wallet");
    await record(91, "deposit", "0.10", "e_wallet");
    assert.equal((await sum()).state, "pending");
    assert.equal((await sum()).records.length, 1);
    await review(91);
    assert.equal((await sum()).state, "partially_paid");
    assert.equal((await sum()).balance, "0.20");
    await record(92, "payment", "0.20", "other");
    await review(92);
    const paid = await sum();
    assert.equal(paid.state, "paid");
    assert.equal(paid.net, "0.30");
    assert.equal(paid.balance, "0.00");
    assert.equal(paid.records.find(row => row.id === id(91)).verified_by, id(1));
    assert.ok(paid.records.find(row => row.id === id(91)).verified_at);
    assert.deepEqual(await rows("select status from public.bookings where id = $1", [booking]), [{ status: "pending_confirmation" }]);
    await assert.rejects(rows("delete from public.payments where id = $1", [id(91)]), { code: "42501" });

    await assert.rejects(record(93, "refund", "0.31"), { code: "PM004" });
    await record(93, "refund", "0.20");
    await record(94, "refund", "0.20");
    await review(93);
    await assert.rejects(review(94), { code: "PM004" });
    await review(94, "rejected", "Duplicate refund");
    assert.equal((await sum()).net, "0.10");
    assert.equal((await sum()).state, "partially_paid");
    const [{ data: outstanding }] = await rows("select public.admin_outstanding_balances() as data");
    assert.equal(outstanding.records.find(record => record.id === booking).balance, "0.20");
    await assert.rejects(reverse(92), { code: "PM004" });
    await reverse(93);
    assert.equal((await sum()).net, "0.30");
    await assert.rejects(reverse(93), { code: "PM005" });
    await record(95, "refund", "0.30", "bank_transfer");
    await review(95);
    const refunded = await sum();
    assert.equal(refunded.state, "refunded");
    assert.equal(refunded.refunded, "0.30");
    assert.ok(refunded.records.find(row => row.id === id(93)).is_reversed);
    assert.ok(refunded.records.some(row => row.kind === "reversal" && row.reverses_payment_id === id(93)));
    const [{ data: list }] = await rows("select public.admin_list_payments('2026-01-01','2026-01-01','bank_transfer','verified',$1,1) as data", [booking]);
    assert.deepEqual(list.records.map(row => row.id), [id(95)]);
    assert.ok((await rows("select id from public.audit_logs where booking_id = $1 and table_name = 'payments' and new_data->>'review_reason' = 'Duplicate refund'", [booking])).length);

    await setDatabaseRole("authenticated", id(4));
    await assert.rejects(changeTotal("1"), { code: "42501" });
    await assert.rejects(record(96, "payment", "1"), { code: "42501" });
    await assert.rejects(review(95), { code: "42501" });
    await assert.rejects(sum(), { code: "42501" });
  });

  await t.test("shuttle resource availability uses full intervals, flags changes, and preserves assignments", async () => {
    await db.exec("reset role");
    await rows("insert into auth.users (id, email) values ($1, 'night@example.test')", [id(121)]);
    await setDatabaseRole("authenticated", id(1));
    const [{ id: driver }] = await rows("select public.admin_save_driver(null, 'Night Driver', '+60123456789', 'NIGHT-1', true) as id");
    const [{ id: vehicle }] = await rows("select public.admin_save_shuttle_vehicle(null, 'Night van', 'VAN 121', 'Van', 8, 4, true) as id");
    const resource = async (kind, resourceId) => (await rows("select public.admin_resource_detail($1, $2) as data", [kind, resourceId]))[0].data;
    const { resource: unlinked } = await resource("driver", driver);
    assert.equal(unlinked.profile_id, null);
    await assert.rejects(rows("select public.admin_link_driver_invite($1, $2, 'wrong@example.test')", [driver, id(121)]), { code: "RS001" });
    await rows("select public.admin_link_driver_invite($1, $2, 'night@example.test')", [driver, id(121)]);

    const shift = (day, start, end, driverId = driver) => rows("select public.admin_save_driver_shift($1, null, $2, $3, $4, null, null, true)", [driverId, day, start, end]);
    await shift(1, "20:00", "02:00");
    await shift(2, "01:00", "06:00");
    await shift(2, "06:00", "10:00");
    const [{ id: alternative }] = await rows("select public.admin_save_driver(null, 'Relief Driver', null, 'RELIEF-1', true) as id");
    await shift(1, "20:00", "02:00", alternative);
    await shift(2, "01:00", "10:00", alternative);
    const start = "2033-01-03T22:00+08";
    const end = "2033-01-04T09:00+08";
    const available = async (from = start, to = end, skip = null) => (await rows(
      "select public.admin_dispatch_resources($1, $2, $3) as data", [from, to, skip],
    ))[0].data;
    assert.equal((await available()).drivers.find(row => row.id === driver).issue, null);
    assert.equal((await available(start, "2033-01-04T10:01+08")).drivers.find(row => row.id === driver).issue, "working_hours");
    assert.equal((await available()).vehicles.find(row => row.id === vehicle).passenger_capacity, 8);

    async function createJob(scheduled, expectedEnd, name) {
      const input = { name, phone: "+60123456789", type: "covered", start: "2033-01-03T12:00+08", end: "2033-01-05T12:00+08",
        vehicles: [{ plate: "JOB111", model: "Myvi" }], departure: { enabled: true, requested: scheduled,
          ...await addRoute(name + " destination", (Date.parse(expectedEnd + ":00") - Date.parse(scheduled + ":00")) / 60_000), passengers: 4, suitcases: 2 } };
      const [{ id: booking }] = await rows("select public.admin_save_booking(null, null, $1) as id", [JSON.stringify(input)]);
      const [{ id: job }] = await rows("select id from public.shuttle_jobs where booking_id = $1", [booking]);
      return { job, booking };
    }
    const first = await createJob(start, end, "Shuttle Fixture One");
    const overlap = await createJob("2033-01-04T08:30+08", "2033-01-04T09:30+08", "Shuttle Fixture Two");
    const next = await createJob(end, "2033-01-04T10:00+08", "Shuttle Fixture Three");
    const assign = (job, driverId) => rows(`select public.admin_save_dispatch(id, updated_at,
      jsonb_build_array(jsonb_build_object('driver_id', $2::uuid, 'vehicle_id', $3::uuid)), null)
      from public.shuttle_jobs where id = $1`, [job, driverId, vehicle]);
    await assign(first.job, driver);
    assert.equal((await available()).vehicles.find(row => row.id === vehicle).issue, "assigned");
    assert.equal((await available(start, end, first.job)).drivers.find(row => row.id === driver).issue, null);
    await assert.rejects(assign(overlap.job, alternative), { code: "DS004", detail: "vehicle:assigned" });
    await assign(next.job, driver);

    const leave = (kind, id, from, to) => rows("select public.admin_save_resource_block($1, $2, null, $3, $4, 'Leave or service', false)", [kind, id, from, to]);
    await leave("driver", driver, "2033-01-04T02:00+08", "2033-01-04T04:00+08");
    await assert.rejects(leave("driver", driver, "2033-01-04T03:00+08", "2033-01-04T05:00+08"), { code: "23P01" });
    await leave("vehicle", vehicle, "2033-01-04T09:00+08", "2033-01-04T11:00+08");
    assert.equal((await available()).drivers.find(row => row.id === driver).issue, "unavailable");
    assert.equal((await resource("vehicle", vehicle)).upcoming.find(row => row.job_id === next.job).issue, "unavailable");
    assert.equal((await resource("vehicle", vehicle)).upcoming.find(row => row.job_id === first.job).issue, null);

    const [{ id: oldBlock }] = (await resource("driver", driver)).blocks;
    await rows("select public.admin_save_resource_block('driver', $1, $2, null, null, null, true)", [driver, oldBlock]);
    assert.equal((await available(start, end, first.job)).drivers.find(row => row.id === driver).issue, null);
    await rows("select public.admin_save_driver($1, 'Night Driver', '+60123456789', 'NIGHT-1', false)", [driver]);
    assert.equal((await resource("driver", driver)).upcoming.find(row => row.job_id === first.job).issue, "inactive");
    const [{ data: booking }] = await rows("select public.admin_booking_detail($1) as data", [first.booking]);
    assert.equal(booking.jobs[0].assignments[0].driver_issue, "inactive");
    assert.deepEqual(await rows("select is_active from public.user_profiles where id = $1", [id(121)]), [{ is_active: false }]);
    await rows("select public.admin_save_driver($1, 'Night Driver', '+60123456789', 'NIGHT-1', true)", [driver]);
    assert.equal((await resource("driver", driver)).upcoming.length, 2);
    assert.ok((await resource("driver", driver)).blocks[0].cancelled_at);
    await rows("select public.admin_booking_transition(id, updated_at, 'cancel', 'Cancelled fixture', false) from public.bookings where id = $1", [first.booking]);
    assert.equal((await resource("driver", driver)).history.find(row => row.job_id === first.job).status, "cancelled");

    await setDatabaseRole("authenticated", id(2));
    await assert.rejects(available(), { code: "42501" });
    await assert.rejects(resource("vehicle", vehicle), { code: "42501" });
  });

  await t.test("dispatch saves paired resources atomically and audits only explicit capacity overrides", async () => {
    await setDatabaseRole("authenticated", id(1));
    const [{ id: seats }] = await rows("select public.admin_save_shuttle_vehicle(null, 'Seats van', 'DSP111', 'Van', 8, 1, true) as id");
    const [{ id: luggage }] = await rows("select public.admin_save_shuttle_vehicle(null, 'Luggage van', 'DSP222', 'Van', 2, 6, true) as id");
    const input = { name: "Dispatch Fixture", phone: "+60123456789", type: "covered", start: "2034-01-03T08:00+08", end: "2034-01-05T13:00+08",
      vehicles: [{ plate: "DSP333", model: "Myvi" }], departure: { enabled: true, requested: "2034-01-03T09:00+08",
        ...await addRoute("Dispatch fixture out", 90), passengers: 7, suitcases: 5, flight: "MH200" },
      return: { enabled: true, requested: "2034-01-04T23:00+08", ...await addRoute("Dispatch fixture back", 95, 10), passengers: 2, suitcases: 1 } };
    const [{ id: booking }] = await rows("select public.admin_save_booking(null, null, $1) as id", [JSON.stringify(input)]);
    const [{ id: departure }] = await rows("select id from public.shuttle_jobs where booking_id = $1 and job_type = 'departure'", [booking]);
    const [{ id: returning }] = await rows("select id from public.shuttle_jobs where booking_id = $1 and job_type = 'return'", [booking]);
    const job = async jobId => (await rows("select public.admin_dispatch_job($1) as data", [jobId]))[0].data;
    const save = (state, pairs, override = null) => rows(
      "select public.admin_save_dispatch($1,$2,$3,$4)", [state.id, state.version, JSON.stringify(pairs), override]);
    const pairA = { driver_id: id(12), vehicle_id: seats };
    const [{ id: relief }] = await rows("select public.admin_save_driver(null, 'Full shift', null, 'DSP-SHIFT', true) as id");
    for (let day = 0; day < 7; day++) await rows("select public.admin_save_driver_shift($1, null, $2, '00:00','24:00',null,null,true)", [relief, day]);
    const pairB = { driver_id: relief, vehicle_id: luggage };

    const initial = await job(departure);
    assert.equal(initial.flight, "MH200");
    await assert.rejects(save(initial, [pairA]), { code: "DS005" });
    await assert.rejects(save(initial, [pairB]), { code: "DS005" });
    await assert.rejects(save(initial, [pairA, { ...pairB, vehicle_id: seats }]), { code: "DS001" });
    await assert.rejects(save(initial, [{ driver_id: id(12) }]), { code: "DS001" });
    assert.equal((await job(departure)).scheduled_pickup_at, null);
    assert.equal((await job(departure)).assignment_count, 0);

    const [{ data: pending }] = await rows("select public.admin_dispatch_board('2034-01-03','2034-01-03','unassigned',1) as data");
    assert.ok(pending.jobs.some(item => item.id === departure));
    await save(initial, [pairA], "Portable luggage transfer agreed");
    const partial = await job(departure);
    assert.equal(partial.fully_staffed, false);
    assert.equal(partial.shortfall_reviewed, true);
    const needsStaff = async jobId => (await rows("select public.admin_dispatch_staffing_queue(1) as data"))[0].data.jobs.some(item => item.id === jobId);
    assert.equal(await needsStaff(departure), false);
    assert.equal(partial.seats, 8);
    assert.equal(partial.luggage, 1);
    assert.equal(partial.requested_pickup_at, partial.scheduled_pickup_at);
    assert.ok((await rows("select id from public.audit_logs where booking_id = $1 and new_data->>'capacity_override_reason' = $2", [booking, "Portable luggage transfer agreed"])).length);
    await assert.rejects(save(initial, [pairA, pairB]), { code: "DS003" });

    await rows("select public.admin_save_resource_block('driver',$1,null,'2034-01-03T09:00+08','2034-01-03T11:00+08','Unavailable fixture',false)", [relief]);
    await assert.rejects(save(partial, [pairA, pairB], "Override attempt"), { code: "DS004", detail: "driver:unavailable" });
    const [{ id: leave }] = await rows("select id from public.driver_unavailability where driver_id = $1", [relief]);
    await rows("select public.admin_save_resource_block('driver',$1,$2,null,null,null,true)", [relief, leave]);
    await save(partial, [pairA, pairB]);
    const staffed = await job(departure);
    assert.equal(staffed.pair_count, 2);
    assert.equal(staffed.fully_staffed, true);
    assert.equal(staffed.shortfall_reviewed, false);
    assert.equal(staffed.seats, 10);
    assert.equal(staffed.luggage, 7);
    assert.deepEqual(staffed.pairs.map(row => row.driver_id).sort(), [id(12), relief].sort());
    const [{ data: board }] = await rows("select public.admin_dispatch_board('2034-01-03','2034-01-05','full',1) as data");
    assert.deepEqual(board.jobs.map(item => item.id), [departure]);
    await save(await job(returning), [pairB]);
    assert.equal(Date.parse((await job(returning)).expected_end_at), Date.parse("2034-01-05T00:45+08:00"));
    const [{ data: overnight }] = await rows("select public.admin_dispatch_board('2034-01-05','2034-01-05','assigned',1) as data");
    assert.deepEqual(overnight.jobs.map(item => item.id), [returning]);
    assert.equal((await job(returning)).fully_staffed, true);
    const staffingQueue = async () => (await rows("select public.admin_dispatch_staffing_queue(1) as data"))[0].data;
    assert.ok(!(await staffingQueue()).jobs.some(item => item.id === departure || item.id === returning));
    await save(staffed, []);
    assert.equal((await job(departure)).assignment_count, 0);
    assert.equal((await staffingQueue()).jobs.find(item => item.id === departure)?.assignment_count, 0);
    assert.ok(!(await staffingQueue()).jobs.some(item => item.id === returning));
    assert.equal((await rows("select id from public.shuttle_assignments where job_id = $1 and released_at is not null", [departure])).length, 2);
    await assert.rejects(rows("select public.assign_shuttle_resource($1,$2,$3)", [departure, id(12), seats]), { code: "42501" });
    await setDatabaseRole("authenticated", id(2));
    await assert.rejects(job(departure), { code: "42501" });
    await assert.rejects(staffingQueue(), { code: "42501" });
  });

  await t.test("operations dashboard derives live KPIs, staffing, and weekly workload in Malaysia time", async () => {
    await setDatabaseRole("authenticated", id(1));
    const [dates] = await rows(`select
      ((now() at time zone 'Asia/Kuala_Lumpur')::date)::text as today,
      (((now() at time zone 'Asia/Kuala_Lumpur')::date) + 1)::text as tomorrow,
      (date_trunc('week', now() at time zone 'Asia/Kuala_Lumpur')::date + 21)::text as monday,
      (date_trunc('week', now() at time zone 'Asia/Kuala_Lumpur')::date + 22)::text as tuesday,
      (date_trunc('week', now() at time zone 'Asia/Kuala_Lumpur')::date + 23)::text as wednesday,
      (date_trunc('week', now() at time zone 'Asia/Kuala_Lumpur')::date + 27)::text as sunday,
      now() - interval '2 hours' as parked, now() + interval '2 hours' as leaving`);
    const dashboard = async (day = dates.monday, start = null, end = null) => (await rows(
      "select public.admin_operations_dashboard($1,$2,$1,$3,$4,$5) as data", [dates.monday, dates.sunday, day, start, end],
    ))[0].data;
    assert.equal((await dashboard()).kpis.available_drivers, null);
    const baseline = await dashboard();

    async function booking(start, end, kind = "covered", spaces = 1, details) {
      const payload = { name: "Operations Fixture", phone: "+60123456789", type: kind, start, end,
        vehicles: Array.from({ length: spaces }, (_, i) => ({ plate: "OPS" + (100 + i), model: "Myvi" })), departure: details };
      return (await rows("select public.admin_save_booking(null,null,$1) as id", [JSON.stringify(payload)]))[0].id;
    }
    const confirm = id => rows("select public.admin_booking_transition(id, updated_at, 'confirm', null, false) from public.bookings where id = $1", [id]);
    const parked = await booking(dates.parked, dates.leaving, "covered", 2);
    await confirm(parked);
    const live = await dashboard();
    assert.equal(live.kpis.occupied, baseline.kpis.occupied + 2);
    assert.equal(live.parking.find(item => item.parking_type === "covered").available,
      baseline.parking.find(item => item.parking_type === "covered").available - 2);
    assert.equal(live.parking.find(item => item.parking_type === "uncovered").available,
      baseline.parking.find(item => item.parking_type === "uncovered").available);

    const daytrip = await booking(dates.today + "T03:00+08", dates.today + "T04:00+08", "uncovered");
    await confirm(daytrip);
    await rows("select public.admin_record_payment($1,$2,'payment','10','cash',$3,null,null)", [id(160), parked, dates.today]);
    await rows("select public.admin_set_parking_capacity('uncovered',$1,10)", [dates.tomorrow]);
    await booking(dates.tomorrow + "T12:00+08", dates.tomorrow + "T13:00+08", "uncovered", 9);
    const current = await dashboard(dates.today);
    assert.equal(current.today, dates.today);
    assert.equal(current.kpis.check_ins, live.kpis.check_ins + 1);
    assert.equal(current.kpis.check_outs, live.kpis.check_outs + 1);
    assert.equal(current.kpis.pending_bookings, live.kpis.pending_bookings + 1);
    assert.equal(current.kpis.pending_payments, baseline.kpis.pending_payments + 1);
    assert.equal(current.daily.filter(item => item.id === daytrip).length, 2);
    assert.ok(current.high_demand.some(item => item.day === dates.tomorrow && item.parking_type === "uncovered" && item.demand_percent === 90));

    const [{ id: driver }] = await rows("select public.admin_save_driver(null, 'Planner fixture', null, 'OPS-DRIVER', true) as id");
    const [{ id: vehicle }] = await rows("select public.admin_save_shuttle_vehicle(null,'Small planner van','OPS900','Van',2,1,true) as id");
    for (let day = 0; day < 7; day++) await rows("select public.admin_save_driver_shift($1,null,$2,'00:00','24:00',null,null,true)", [driver, day]);
    const available = await dashboard(dates.monday, "23:00", "01:00");
    const plannerOvernight = await addRoute("Planner overnight", 240);
    const plannerEvening = await addRoute("Planner evening", 120);
    async function shuttle(date, passengers, suitcases, overnight = false) {
      const id = await booking(date + "T05:00+08", date + "T22:00+08", "covered", 1, {
        enabled: true, requested: date + (overnight ? "T22:00+08" : "T19:00+08"),
        ...(overnight ? plannerOvernight : plannerEvening), passengers, suitcases,
      });
      return (await rows("select id from public.shuttle_jobs where booking_id = $1", [id]))[0].id;
    }
    const overnight = await shuttle(dates.monday, 6, 2, true);
    const missing = await shuttle(dates.wednesday, 3, 1);
    const conflicting = await shuttle(dates.wednesday, 1, 1);
    const assign = (job, reason) => rows(`select public.admin_save_dispatch(id,updated_at,
      jsonb_build_array(jsonb_build_object('driver_id',$2::uuid,'vehicle_id',$3::uuid)),$4) from public.shuttle_jobs where id=$1`,
    [job, driver, vehicle, reason]);
    await assign(overnight, "Fixture capacity shortage");
    await assign(conflicting, null);
    await rows("select public.admin_save_resource_block('driver',$1,null,$2,$3,'Leave',false)",
      [driver, dates.wednesday + "T20:00+08", dates.wednesday + "T22:00+08"]);

    const week = await dashboard(dates.monday, "23:00", "01:00");
    assert.equal(week.week.length, 7);
    assert.equal(week.week[0].day, dates.monday);
    assert.equal(week.week[6].day, dates.sunday);
    assert.deepEqual(week.week.slice(0, 3).map((day, index) => {
      const before = baseline.week[index];
      return [day.jobs - before.jobs, day.understaffed - before.understaffed,
        day.scheduled_drivers - before.scheduled_drivers, day.assignments - before.assignments];
    }),
      [[1, 1, 1, 1], [1, 1, 1, 1], [2, 2, 1, 1]]);
    assert.equal(week.kpis.unassigned, baseline.kpis.unassigned + 1);
    assert.equal(week.kpis.partial, baseline.kpis.partial + 2);
    assert.equal(week.kpis.conflicts, baseline.kpis.conflicts + 1);
    assert.equal(week.kpis.available_drivers, available.kpis.available_drivers - 1);
    assert.equal(week.timeline.length, baseline.timeline.length + 2);
    assert.equal(week.timeline.find(row => row.job_id === conflicting).driver_issue, "unavailable");
    assert.ok((await dashboard(dates.tuesday)).daily.some(row => row.id === overnight && row.fully_staffed === false));
    assert.ok((await dashboard(dates.wednesday)).daily.some(row => row.id === missing && row.editable));

    await setDatabaseRole("authenticated", id(2));
    await assert.rejects(dashboard(), { code: "42501" });
  });

  await t.test("driver portal scopes contacts and progress to the assigned driver and aggregates shared trips safely", async () => {
    await db.exec("reset role");
    await rows("insert into auth.users (id, email) values ($1,'portal-a@example.test'),($2,'portal-b@example.test')", [id(180), id(181)]);
    await setDatabaseRole("authenticated", id(1));
    const [dates] = await rows(`select ((now() at time zone 'Asia/Kuala_Lumpur')::date)::text as today,
      (((now() at time zone 'Asia/Kuala_Lumpur')::date) + 1)::text as tomorrow,
      (((now() at time zone 'Asia/Kuala_Lumpur')::date) - 1)::text as yesterday,
      (((now() at time zone 'Asia/Kuala_Lumpur')::date) + 8)::text as later`);
    async function driver(name, licence, profile, email) {
      const [{ id: driverId }] = await rows("select public.admin_save_driver(null,$1,null,$2,true) as id", [name, licence]);
      await rows("select public.admin_link_driver_invite($1,$2,$3)", [driverId, profile, email]);
      for (let day = 0; day < 7; day++) await rows("select public.admin_save_driver_shift($1,null,$2,'00:00','24:00',null,null,true)", [driverId, day]);
      return driverId;
    }
    const a = await driver("Portal Driver A", "PORTAL-A", id(180), "portal-a@example.test");
    const b = await driver("Portal Driver B", "PORTAL-B", id(181), "portal-b@example.test");
    const [{ id: vanA }] = await rows("select public.admin_save_shuttle_vehicle(null,'Portal Van A','PORT180','Van',5,4,true) as id");
    const [{ id: vanB }] = await rows("select public.admin_save_shuttle_vehicle(null,'Portal Van B','PORT181','Van',5,4,true) as id");
    async function makeTrip(name, start, end, pairs) {
      const payload = { name, phone: "+60123456789", secondaryPhone: name === "Shared Portal Rider" ? "+442079460958" : null,
        type: "covered", start, end, vehicles: [{ plate: "PORT100", model: "Myvi" }],
        departure: { enabled: true, requested: start, ...await addRoute(name + " destination", (Date.parse(end + ":00") - Date.parse(start + ":00")) / 60_000), passengers: 4, suitcases: 2, flight: "MH123", transferPreference: "together" } };
      const [{ id: booking }] = await rows("select public.admin_save_booking(null,null,$1) as id", [JSON.stringify(payload)]);
      const [{ id: job }] = await rows("select id from public.shuttle_jobs where booking_id = $1", [booking]);
      if (pairs) await dispatch(job, pairs);
      return { booking, job };
    }
    const dispatch = (job, pairs) => rows(`select public.admin_save_dispatch(id,updated_at,$2,null)
      from public.shuttle_jobs where id=$1`, [job, JSON.stringify(pairs)]);
    const pairA = { driver_id: a, vehicle_id: vanA };
    const pairB = { driver_id: b, vehicle_id: vanB };
    const shared = await makeTrip("Shared Portal Rider", dates.today + "T23:00+08", dates.tomorrow + "T02:00+08", [pairA, pairB]);
    const next = await makeTrip("Private future rider", dates.tomorrow + "T10:00+08", dates.tomorrow + "T12:00+08", [pairA]);
    const outside = await makeTrip("Outside the schedule", dates.later + "T10:00+08", dates.later + "T12:00+08", [pairA]);
    const late = await makeTrip("Delayed overnight", dates.yesterday + "T20:00+08", dates.yesterday + "T22:00+08", null);
    await db.exec("reset role");
    // Seed an assignment made before pickup so the driver can still finish a past trip.
    await rows(`update public.shuttle_jobs set status='in_transit', scheduled_pickup_at=requested_pickup_at,
      expected_end_at=requested_pickup_at + interval '2 hours' where id=$1`, [late.job]);
    const [{ id: lateAssignment }] = await rows(`insert into public.shuttle_assignments
      (job_id,driver_id,vehicle_id,driver_progress) values($1,$2,$3,'arrived') returning id`, [late.job, a, vanA]);
    await setDatabaseRole("authenticated", id(1));
    const [activeA, activeB] = (await rows("select id,driver_id from public.shuttle_assignments where job_id=$1 order by driver_id", [shared.job]))
      .sort((x, y) => Number(x.driver_id !== a) - Number(y.driver_id !== a));
    const [{ id: released }] = await rows("select id from public.shuttle_assignments where job_id=$1", [next.job]);
    const [{ id: outsideAssignment }] = await rows("select id from public.shuttle_assignments where job_id=$1", [outside.job]);
    const schedule = async () => (await rows("select public.driver_portal_schedule() as data"))[0].data;
    const progress = (id, step) => rows("select public.driver_update_progress($1,$2)", [id, step]);
    const issue = (id, kind, message) => rows("select public.driver_report_issue($1,$2,$3)", [id, kind, message]);
    const status = async job => (await rows("select status from public.shuttle_jobs where id=$1", [job]))[0].status;
    const finish = async id => {
      await progress(id, "on_the_way");
      await assert.rejects(progress(id, "arrived"), { code: "DP002" });
      await progress(id, "completed");
    };

    await assert.rejects(schedule(), { code: "42501" });
    await setDatabaseRole("anon");
    await assert.rejects(progress(activeA.id, "on_the_way"), { code: "42501" });
    await setDatabaseRole("authenticated", id(180));
    const scheduleA = await schedule();
    assert.equal(scheduleA.today, dates.today);
    assert.ok(!scheduleA.jobs.some(row => row.id === outside.job));
    assert.equal(scheduleA.jobs.find(row => row.id === late.job)?.overdue, true);
    await progress(lateAssignment, "completed");
    await assert.rejects(progress(outsideAssignment, "on_the_way"), { code: "DP001" });
    await assert.rejects(issue(outsideAssignment, "delay", "Outside schedule"), { code: "DP001" });
    const tripA = scheduleA.jobs.find(row => row.id === shared.job);
    assert.equal(tripA.assignment_id, activeA.id);
    assert.equal(tripA.vehicle_name, "Portal Van A");
    assert.equal(tripA.customer_phone, "+60123456789");
    assert.equal(tripA.customer_secondary_phone, "+442079460958");
    assert.equal(scheduleA.jobs.find(row => row.id === next.job).customer_secondary_phone, null);
    assert.equal(Date.parse(tripA.expected_end_at), Date.parse(dates.tomorrow + "T02:00+08:00"));
    assert.equal(tripA.flight, "MH123");
    assert.equal(tripA.transfer_preference, "together");
    assert.equal(tripA.direction, "departure");
    assert.equal(tripA.quoted_vehicle_count, 1);
    assert.deepEqual(tripA.other_drivers, ["Portal Driver B"]);
    assert.equal(Object.hasOwn(tripA, "booking_id"), false);
    assert.equal(Object.hasOwn(tripA, "payment"), false);
    await assert.rejects(progress(activeB.id, "on_the_way"), { code: "42501" });
    await assert.rejects(issue(activeB.id, "delay", "No authorization"), { code: "42501" });
    await assert.rejects(progress(activeA.id, "completed"), { code: "DP002" });
    await assert.rejects(issue(activeA.id, "delay", " "), { code: "DP003" });
    assert.deepEqual(await rows("update public.shuttle_assignments set driver_progress='completed' where id=$1 returning id", [activeA.id]), []);
    assert.deepEqual(await rows("select id from public.payments"), []);
    assert.deepEqual(await rows("update public.driver_working_hours set is_active=false returning id"), []);
    await issue(activeA.id, "delay", "Traffic at the terminal");
    assert.deepEqual(await rows("select id from public.shuttle_issues"), []);
    await finish(activeA.id);
    await progress(activeA.id, "completed"); // Retry is idempotent.
    assert.equal((await schedule()).jobs.find(row => row.id === shared.job).customer_phone, null);
    assert.equal((await schedule()).jobs.find(row => row.id === shared.job).customer_secondary_phone, null);

    await setDatabaseRole("authenticated", id(1));
    assert.equal(await status(shared.job), "in_transit");
    const [{ data: detail }] = await rows("select public.admin_dispatch_job($1) as data", [shared.job]);
    assert.deepEqual(detail.issues.map(event => event.description), ["Traffic at the terminal"]);
    assert.ok((await rows("select id from public.audit_logs where booking_id=$1 and new_data->>'driver_progress'='completed'", [shared.booking])).length);
    await dispatch(next.job, [pairB]);

    await setDatabaseRole("authenticated", id(180));
    const notice = (await schedule()).jobs.find(row => row.id === next.job);
    assert.equal(notice.state, "reassigned");
    assert.equal(notice.customer_name, null);
    assert.equal(notice.customer_phone, null);
    assert.equal(notice.customer_secondary_phone, null);
    assert.equal(notice.pickup_location, null);
    assert.equal(notice.transfer_preference, null);
    assert.equal(notice.quoted_vehicle_count, null);
    await assert.rejects(progress(released, "on_the_way"), { code: "DP001" });

    await setDatabaseRole("authenticated", id(181));
    const scheduleB = await schedule();
    assert.equal(scheduleB.jobs.find(row => row.id === shared.job).progress, "assigned");
    const nextB = scheduleB.jobs.find(row => row.id === next.job);
    assert.equal(nextB.state, "active");
    await finish(activeB.id);
    await setDatabaseRole("authenticated", id(1));
    assert.equal(await status(shared.job), "completed");
    await rows("select public.admin_booking_transition(id,updated_at,'cancel','Test cancellation',false) from public.bookings where id=$1", [next.booking]);
    await setDatabaseRole("authenticated", id(181));
    assert.equal((await schedule()).jobs.find(row => row.id === next.job).state, "cancelled");
    await assert.rejects(issue(nextB.assignment_id, "problem", "Stale trip"), { code: "DP001" });
  });

  await t.test("deactivating either staff profile or driver record revokes dispatch access", async () => {
    await setDatabaseRole("authenticated", id(1));
    await rows("update public.user_profiles set is_active = false where id = $1", [id(2)]);
    await rows("select public.admin_save_driver($1, 'Driver B', null, 'B', false)", [id(13)]);
    await setDatabaseRole("authenticated", id(2));
    await assert.rejects(rows("select public.driver_portal_schedule()"), { code: "42501" });
    await setDatabaseRole("authenticated", id(3));
    await assert.rejects(rows("select public.driver_portal_schedule()"), { code: "42501" });
    await db.exec("reset role");
    await rows("update public.user_profiles set is_active = false where id = $1", [id(1)]);
    await setDatabaseRole("authenticated", id(1));
    assert.deepEqual(await rows("select id from public.payments"), []);
  });
  await t.test("booking calendar publishes only aggregate peak occupancy in Malaysia time", async () => {
    await db.exec("reset role; update public.parking_capacity_rules set capacity = 100");
    for (const [index, percent] of [49, 50, 85, 86, 99, 100].entries()) {
      const day = "2044-03-0" + (index + 1);
      await rows(`insert into public.bookings(id, customer_profile_id, status, parking_type, parking_start_at, parking_end_at)
        values ($1,$2,'confirmed','covered',$3,$4)`, [id(800 + index), id(4), day + "T22:00+08", day + "T23:30+08"]);
      await rows(`insert into public.booking_vehicles(booking_id, registration_number)
        select $1, 'AV' || n from generate_series(1, $2::integer) n`, [id(800 + index), percent]);
    }
    for (const [index, status] of ["cancelled", "rejected", "pending_confirmation"].entries()) {
      await rows(`insert into public.bookings(id, customer_profile_id, status, parking_type, parking_start_at, parking_end_at, rejected_at, cancelled_at)
        values ($1,$2,case when $3::text = 'rejected' then 'cancelled'::public.booking_status else $3::public.booking_status end,'covered','2044-03-02T21:00+08','2044-03-04T01:00+08',case when $3::text = 'rejected' then now() end,case when $3::text <> 'pending_confirmation' then now() end)`,
      [id(810 + index), id(4), status]);
      await rows("insert into public.booking_vehicles(booking_id, registration_number) values ($1,'TEST1')", [id(810 + index)]);
    }
    await setDatabaseRole("anon");
    const calendar = async type => (await rows("select public.booking_calendar('2044-03-01',$1) as value", [type]))[0].value;
    const covered = await calendar("covered");
    assert.equal(covered.length, 31);
    for (const [i, percent] of [49, 50, 85, 86, 99, 100].entries()) {
      assert.deepEqual(covered[i], { day: "2044-03-0" + (i + 1), percent, remaining: 100 - percent, closed: percent >= 99 });
    }
    assert.equal((await calendar("uncovered"))[4].remaining, 100);
    const check = async (start, end, spaces, customer) => (await rows(
      "select public.preview_booking_quote('covered',$1,$2,$3,null,null,$4) as value", [start, end, spaces, customer],
    ))[0].value.available;
    assert.equal(await check("2044-03-02T22:00+08", "2044-03-04T22:30+08", 15, true), false);
    assert.equal(await check("2044-03-02T22:00+08", "2044-03-04T22:30+08", 14, true), true);
    assert.equal(await check("2044-03-05T22:00+08", "2044-03-05T22:30+08", 1, true), false);
    assert.equal(await check("2044-03-05T22:00+08", "2044-03-05T22:30+08", 1, false), true);
    await assert.rejects(rows("select * from public.booking_price_snapshots"), { code: "42501" });
    await setDatabaseRole("service_role");
    const draft = { name: "Capacity changed", phone: "+60129999999", type: "covered",
      start: "2044-03-05T22:00+08", end: "2044-03-05T22:30+08", vehicles: [{ plate: "CAP99", model: "Myvi" }] };
    await assert.rejects(rows("select public.submit_guest_booking($1,$2,'capacity-ip','capacity-phone')",
      [id(880), JSON.stringify(draft)]), { code: "AV001" });
    await db.exec("reset role");
    assert.deepEqual(await rows("select id from public.bookings where submission_key = $1", [id(880)]), []);
  });

  await t.test("24-hour quotes apply exact rates and one eligible parking discount", async () => {
    await db.exec("reset role; update public.user_profiles set is_active = true where role = 'admin'; delete from public.booking_rates");
    const route = async (from, to) => (await rows(`select r.id from public.shuttle_routes r
      join public.shuttle_locations o on o.id = r.origin join public.shuttle_locations d on d.id = r.destination
      where o.name = $1 and d.name = $2`, [from, to]))[0].id;
    const outbound = await route("AmanVilla Parking", "KLIA T2");
    const inbound = await route("KLIA T2", "AmanVilla Parking");
    const quote = async (start, end, type = "covered", spaces = 1, departure = false, returning = false) =>
      (await rows(`select public.preview_booking_quote($1,$2,$3,$4,$5,$6,true,false,
        '{"passengers":1,"suitcases":0}', '{"passengers":1,"suitcases":0}')->'quote' as quote`,
        [type, start, end, spaces, departure ? outbound : null, returning ? inbound : null]))[0].quote;
    const rates = () => rows("select public.admin_save_booking_rates('10.05','7.50')");
    const rule = (min, max, percentage, active = true, tier = null, deleting = false) => rows(
      "select public.admin_save_long_stay_discount($1,$2,$3,$4,$5,$6)", [tier, min, max, percentage, active, deleting]);
    await setDatabaseRole("anon");
    await assert.rejects(rates(), { code: "42501" });
    await assert.rejects(quote("2044-01-01T00:00+08", "2044-01-01T00:30+08"), { code: "PR001" });
    await setDatabaseRole("authenticated", id(4));
    await assert.rejects(rule(1, null, "99"), { code: "42501" });
    assert.deepEqual(await rows("select * from public.long_stay_discounts"), []);
    assert.deepEqual(await rows("update public.shuttle_routes set fare_myr = 99 where id = $1 returning id", [outbound]), []);
    await setDatabaseRole("authenticated", id(1));
    await assert.rejects(rows("select public.admin_save_booking_rates('-1','7.50')"), { code: "PM001" });
    await rates();
    await rows("update public.shuttle_routes set fare_myr = null where id = $1", [outbound]);
    await assert.rejects(quote("2044-03-01T00:00+08", "2044-03-01T00:30+08", "covered", 1, true), { code: "PR005" });
    await rows("update public.shuttle_routes set fare_myr = 0 where id = $1", [outbound]);
    assert.equal((await quote("2044-03-01T00:00+08", "2044-03-01T00:30+08", "covered", 1, true)).departure, "0.00");
    await rows("update public.shuttle_routes set fare_myr = 12.10 where id = $1", [outbound]);
    await assert.rejects(rule(7, 6, "5"), { code: "PR004" });
    await assert.rejects(rule(1, null, "100.01"), { code: "PR004" });
    await rule(1, 1, "0");
    await rule(2, 3, "10");
    await rule(3, 4, "15");
    await rule(2, 2, "90", false);
    await rule(7, 7, "50", false);
    await rule(6, null, "100");
    const [unused] = await rows("select id from public.long_stay_discounts where not active and min_days = 7");
    await rule(null, null, null, false, unused.id, true);
    assert.deepEqual(await rows("select id from public.long_stay_discounts where id = $1", [unused.id]), []);
    await setDatabaseRole("anon");
    const same = await quote("2044-03-01T00:00+08", "2044-03-01T00:30+08", "covered", 1, true, false);
    assert.equal(same.billingMethod, "rounded_24_hour");
    assert.deepEqual([same.days, same.daily, same.percentage, same.departure, same.returning, same.total], [1, "10.05", "0.00", "12.10", null, "22.15"]);
    const midnight = await quote("2044-02-29T15:30Z", "2044-02-29T16:30Z", "covered", 3);
    assert.deepEqual([midnight.days, midnight.parking, midnight.percentage, midnight.discount, midnight.total], [1, "30.15", "0.00", "0.00", "30.15"]);
    const oneDay = await quote("2044-01-01T10:00+08", "2044-01-02T10:00+08");
    const extra = await quote("2044-01-01T10:00+08", "2044-01-02T10:30+08", "covered", 3);
    assert.deepEqual([oneDay.days, oneDay.total, extra.days, extra.discount, extra.total], [1, "10.05", 2, "6.03", "54.27"]);
    const year = await quote("2043-12-31T10:00+08", "2044-01-02T10:00+08", "covered", 1, false, true);
    assert.deepEqual([year.days, year.percentage, year.discount, year.departure, year.returning, year.total], [2, "10.00", "2.01", null, "9.20", "27.29"]);
    const third = await quote("2043-12-31T10:00+08", "2044-01-02T10:30+08", "covered", 1, false, true);
    assert.deepEqual([third.days, third.discount, third.total], [3, "4.52", "34.83"]);
    const leap = await quote("2044-02-28T10:00+08", "2044-03-02T10:00+08", "uncovered", 2, true, true);
    assert.deepEqual([leap.days, leap.daily, leap.discount, leap.total], [3, "7.50", "6.75", "59.55"]);
    const noTier = await quote("2044-01-01T10:00+08", "2044-01-06T10:00+08");
    assert.equal(noTier.discountId, null);
    const free = await quote("2044-01-01T10:00+08", "2044-01-07T10:00+08", "uncovered", 2, true, false);
    assert.equal(free.total, "12.10");
    await assert.rejects(quote("2044-01-02T10:00+08", "2044-01-01T10:00+08"), { code: "22023" });

    const draft = { name: "Quoted guest", phone: "+60123333333", secondaryPhone: "+6581234567", type: "covered",
      start: "2044-07-01T10:00+08", end: "2044-07-02T10:30+08", vehicles: [{ plate: "QUOTE1", model: "Myvi" }] };
    const expected = await quote(draft.start, draft.end);
    await setDatabaseRole("service_role");
    const submit = reviewedQuote => rows("select public.submit_guest_booking($1,$2,'quote-ip','quote-phone') as value",
      [id(900), JSON.stringify({ ...draft, reviewedQuote, total_amount_myr: "0.01" })]);
    await assert.rejects(submit({ ...expected, total: "0.01" }), { code: "PR002" });
    await assert.rejects(rows("select public.submit_guest_booking($1,$2,'quote-ip','quote-phone')",
      [id(901), JSON.stringify({ ...draft, secondaryPhone: draft.phone })]), { code: "PH001" });
    const [{ value: receipt }] = await submit(expected);
    await setDatabaseRole("authenticated", id(1));
    const [booking] = await rows("select id, total_amount_myr::text as total from public.bookings where reference = $1", [receipt.reference]);
    assert.equal(booking.total, expected.total);
    assert.equal((await rows("select secondary_phone from public.bookings where id = $1", [booking.id]))[0].secondary_phone, "+6581234567");
    const snapshots = () => rows("select revision, quote from public.booking_price_snapshots where booking_id = $1 order by revision", [booking.id]);
    assert.deepEqual(await snapshots(), [{ revision: 1, quote: expected }]);
    await assert.rejects(rule(null, null, null, false, expected.discountId, true), { code: "PR003" });
    await rule(2, 3, "20", true, expected.discountId);
    await rows("select public.admin_save_booking_rates('20','7.50')");
    assert.deepEqual(await snapshots(), [{ revision: 1, quote: expected }]);
    const update = data => rows(`select public.admin_save_booking(id, updated_at, $2) from public.bookings where id = $1`,
      [booking.id, JSON.stringify(data)]);
    await update({ ...draft, name: "Name correction" });
    assert.equal((await snapshots()).length, 1);
    const later = { ...draft, end: "2044-07-03T10:30+08" };
    await assert.rejects(update(later), { code: "PR002" });
    const [{ quote: approved }] = await rows(`select public.preview_admin_booking_revision(id, updated_at, $2) as quote
      from public.bookings where id = $1`, [booking.id, JSON.stringify(later)]);
    await update({ ...later, reviewedQuote: approved });
    const revised = await snapshots();
    assert.equal(revised.length, 2);
    assert.deepEqual(revised[0].quote, expected);
    assert.equal(revised[1].quote.total, "51.00");
    assert.equal((await rows("select total_amount_myr::text as total from public.bookings where id = $1", [booking.id]))[0].total, "51.00");
    await update({ ...draft, end: "2044-07-03T10:30+08", phone: draft.secondaryPhone, secondaryPhone: draft.phone });
    await setDatabaseRole("service_role");
    assert.deepEqual((await submit(expected))[0].value, receipt);
    await setDatabaseRole("authenticated", id(1));
    assert.deepEqual(await rows("select guest_phone, secondary_phone from public.bookings where id = $1", [booking.id]),
      [{ guest_phone: draft.secondaryPhone, secondary_phone: draft.phone }]);
    assert.deepEqual(await snapshots(), revised);
    assert.deepEqual(await rows("select total_amount_myr from public.bookings where id = $1", [id(24)]), [{ total_amount_myr: null }]);
    assert.deepEqual(await rows(`select b.secondary_phone, b.total_amount_myr::text as total,
      s.quote->>'days' as days, s.quote->>'billingMethod' as method
      from public.bookings b join public.booking_price_snapshots s on s.booking_id = b.id
      where b.submission_key = $1`, [id(799)]), [{ secondary_phone: null, total: "20.10", days: "2", method: null }]);
    assert.ok((await rows("select id from public.audit_logs where table_name = 'booking_rates' and actor_profile_id = $1", [id(1)])).length);
    assert.ok((await rows("select id from public.audit_logs where table_name = 'long_stay_discounts' and actor_profile_id = $1", [id(1)])).length);
    await assert.rejects(rows("update public.booking_price_snapshots set quote = '{}'"), { code: "42501" });
  });

  await t.test("booking reference, customer, check-in and check-out sort before pagination", async () => {
    await db.exec(`
      reset role;
      insert into public.bookings (guest_name, guest_phone, status, parking_type, parking_start_at, parking_end_at, created_by_staff)
      select case when i % 2 = 0 then 'Sort fixture ' else 'SORT FIXTURE ' end || lpad((31 - i)::text, 2, '0'),
        '+60123456789', 'pending_confirmation', 'covered',
        timestamptz '2046-01-01 00:00+08' + i * interval '1 hour',
        timestamptz '2046-02-01 00:00+08' - i * interval '1 hour', '${id(1)}'
      from generate_series(1, 30) i;
    `);
    await setDatabaseRole("authenticated", id(1));
    const list = async (sort, page) => (await rows(`select public.admin_list_bookings(
      'sort fixture', null, null, 'pending_confirmation', 'covered', null, null, $1, $2) as data`, [sort, page]))[0].data;
    const ascending = (await rows("select reference from public.bookings where guest_name ilike 'sort fixture %' order by parking_start_at"))
      .map(row => row.reference);
    const descending = ascending.toReversed();
    for (const [sort, sequence] of [
      ["reference_asc", ascending], ["reference_desc", descending],
      ["customer_asc", descending], ["customer_desc", ascending],
      ["checkin", ascending], ["checkin_desc", descending],
      ["checkout_asc", descending], ["checkout_desc", ascending],
    ]) {
      const first = await list(sort, 1);
      const second = await list(sort, 2);
      assert.equal(first.total, 30, sort);
      assert.deepEqual(first.rows.map(row => row.reference), sequence.slice(0, 25), sort);
      assert.deepEqual(second.rows.map(row => row.reference), sequence.slice(25), sort);
    }
    await setDatabaseRole("authenticated", id(181));
    await assert.rejects(list("customer_desc", 1), { code: "42501" });
  });

  await t.test("only active admins can link an invitation without changing existing roles", async () => {
    await db.exec(`
      reset role;
      insert into auth.users (id, email, invited_at) values
        ('${id(950)}', 'auth-invite@example.test', now()),
        ('${id(951)}', 'uninvited@example.test', null);
      update auth.users set email = 'guest-a@example.test', invited_at = now() where id = '${id(4)}';
    `);
    const prepare = email => rows("select public.admin_prepare_admin_invite($1) as ready", [email]);
    const link = (target, email) => rows("select public.admin_link_admin_invite($1,$2,'New Admin')", [id(target), email]);
    const pending = target => rows("select * from public.admin_pending_invitations($1)", [id(target)]);
    const canComplete = () => rows("select public.can_complete_admin_invitation() as allowed");
    await setDatabaseRole("anon");
    await assert.rejects(prepare("available@example.test"), { code: "42501" });
    await assert.rejects(pending(950), { code: "42501" });
    await assert.rejects(canComplete(), { code: "42501" });
    await setDatabaseRole("authenticated", id(181));
    await assert.rejects(prepare("available@example.test"), { code: "42501" });
    await assert.rejects(link(950, "auth-invite@example.test"), { code: "42501" });
    await assert.rejects(pending(950), { code: "42501" });
    assert.deepEqual(await canComplete(), [{ allowed: false }]);
    await setDatabaseRole("authenticated", id(1));
    assert.deepEqual(await prepare(" New.Admin@Example.test "), [{ ready: true }]);
    assert.deepEqual(await prepare("AUTH-INVITE@example.test"), [{ ready: false }]);
    assert.deepEqual(await prepare("guest-a@example.test"), [{ ready: false }]);
    await assert.rejects(link(950, "wrong@example.test"), { code: "AI001" });
    await assert.rejects(link(951, "uninvited@example.test"), { code: "AI001" });
    await assert.rejects(link(4, "guest-a@example.test"), { code: "23505" });
    await link(950, "AUTH-INVITE@example.test");
    assert.deepEqual(await pending(950), [{ id: id(950), email: "auth-invite@example.test", email_confirmed: false }]);
    assert.deepEqual(await pending(4), []);
    assert.deepEqual(await canComplete(), [{ allowed: false }]);
    await assert.rejects(link(950, "auth-invite@example.test"), { code: "23505" });
    assert.deepEqual(await rows("select role, is_active from public.user_profiles where id = $1", [id(950)]),
      [{ role: "admin", is_active: true }]);
    assert.deepEqual(await rows("select role from public.user_profiles where id = $1", [id(4)]), [{ role: "customer" }]);
    assert.deepEqual(await rows("select actor_profile_id, action from public.audit_logs where table_name = 'user_profiles' and record_id = $1", [id(950)]),
      [{ actor_profile_id: id(1), action: "insert" }]);
    await setDatabaseRole("authenticated", id(950));
    assert.deepEqual(await rows("select public.is_admin() as admin"), [{ admin: true }]);
    assert.deepEqual(await canComplete(), [{ allowed: false }]);
    await db.exec(`reset role; update auth.users set email_confirmed_at=now() where id='${id(950)}'`);
    await setDatabaseRole("authenticated", id(950));
    assert.deepEqual(await canComplete(), [{ allowed: true }]);
    assert.equal((await pending(950))[0].email_confirmed, true);
    await db.exec(`reset role; update auth.users set encrypted_password='test-credential-present' where id='${id(950)}'`);
    await setDatabaseRole("authenticated", id(950));
    assert.deepEqual(await canComplete(), [{ allowed: false }]);
    assert.deepEqual(await pending(950), []);
  });

  await t.test("removing an administrator revokes access and preserves their account and audit history", async () => {
    const remove = target => rows("select public.admin_remove_administrator($1)", [id(target)]);
    await setDatabaseRole("anon");
    await assert.rejects(remove(950), { code: "42501" });
    await setDatabaseRole("authenticated", id(181));
    await assert.rejects(remove(950), { code: "42501" });
    await setDatabaseRole("authenticated", id(1));
    await assert.rejects(remove(1), { code: "AD001" });
    await assert.rejects(remove(4), { code: "AD003" });
    await remove(950);
    await assert.rejects(remove(950), { code: "AD003" });
    await assert.rejects(remove(1), { code: "AD001" });
    assert.deepEqual(await rows("select role, is_active from public.user_profiles where id = $1", [id(950)]),
      [{ role: "admin", is_active: false }]);
    assert.deepEqual(await rows("select actor_profile_id from public.audit_logs where record_id = $1 and new_data->>'source' = 'admin_removal'", [id(950)]),
      [{ actor_profile_id: id(1) }]);
    await setDatabaseRole("authenticated", id(950));
    assert.deepEqual(await rows("select public.is_admin() as admin"), [{ admin: false }]);
    await assert.rejects(remove(1), { code: "42501" });
    await db.exec("reset role");
    assert.equal((await rows("select id from auth.users where id = $1", [id(950)])).length, 1);
  });

  await t.test("vehicle-based quotes use exact independent fleet capacity and remain separate from dispatch and revisions", async () => {
    await db.exec("reset role; update public.shuttle_vehicles set is_active = false");
    await setDatabaseRole("authenticated", id(1));
    const vehicles = [];
    for (const [index, [seats, large, small]] of [[6, 1, 1], [2, 5, 1], [2, 1, 5]].entries()) {
      const [{ id }] = await rows(`select public.admin_save_shuttle_vehicle(null, 'Quote van', $1, 'Van', $2, $3, true, $4) as id`,
        ["QTE10" + index, seats, large, small]);
      vehicles.push(id);
    }
    const drivers = [];
    for (const licence of ["QUOTE-A", "QUOTE-B"]) {
      const [{ id }] = await rows("select public.admin_save_driver(null,'Quote driver',null,$1,true) as id", [licence]);
      for (let day = 0; day < 7; day++) await rows("select public.admin_save_driver_shift($1,null,$2,'00:00','24:00',null,null,true)", [id, day]);
      drivers.push(id);
    }
    const [{ id: outbound }] = await rows(`select r.id from public.shuttle_routes r
      join public.shuttle_locations o on o.id=r.origin join public.shuttle_locations d on d.id=r.destination
      where o.name='AmanVilla Parking' and d.name='KLIA T1'`);
    const [{ id: inbound }] = await rows(`select r.id from public.shuttle_routes r
      join public.shuttle_locations o on o.id=r.origin join public.shuttle_locations d on d.id=r.destination
      where o.name='KLIA T1' and d.name='AmanVilla Parking'`);
    await rows("update public.shuttle_routes set fare_myr = 30, is_active = true where id = $1", [outbound]);
    await rows("update public.shuttle_routes set fare_myr = 17.55, is_active = true where id = $1", [inbound]);
    const demand = (passengers, suitcases, smallSuitcases) => ({ passengers, suitcases, smallSuitcases });
    const shuttle = async (d, route = outbound) => (await rows("select public.preview_shuttle_vehicle_quote($1,$2) as quote",
      [route, JSON.stringify({ pickup: "2047-02-01T10:00+08", ...d })]))[0].quote;
    await setDatabaseRole("anon");
    for (const [counts, required] of [
      [[5, 1, 1], 1], [[7, 0, 0], 2], [[1, 6, 0], 2], [[1, 0, 6], 2], [[6, 5, 5], 3],
    ]) {
      const line = await shuttle(demand(...counts));
      assert.equal(line.requiredVehicles, required);
      assert.equal(line.quotedVehicles, required);
      assert.equal(line.charge, (30 * required).toFixed(2));
    }
    await assert.rejects(shuttle(demand(1, 0, 8)), { code: "PR006" });
    await assert.rejects(shuttle(demand(1, 0, 101)), { code: "PR007" });

    const start = "2047-01-01T09:00+08";
    const end = "2047-01-03T09:00+08";
    const out = { ...demand(5, 1, 1), pickup: "2047-01-01T10:00+08" };
    const back = { ...demand(1, 5, 5), pickup: "2047-01-03T08:00+08" };
    const quote = async (departure = out, returning = back) => (await rows(`select public.preview_booking_quote('covered',
      $1,$2,1,$3,$4,true,false,$5,$6)->'quote' as quote`,
    [start, end, outbound, inbound, JSON.stringify(departure), JSON.stringify(returning)]))[0].quote;
    const reviewed = await quote();
    assert.equal(reviewed.departureShuttle.requiredVehicles, 1);
    assert.equal(reviewed.returnShuttle.requiredVehicles, 2);
    assert.deepEqual([reviewed.parking, reviewed.discount, reviewed.departure, reviewed.returning, reviewed.total],
      ["40.00", "8.00", "30.00", "35.10", "97.10"]);

    await setDatabaseRole("authenticated", id(1));
    const pickup = "2047-01-01T10:00+08";
    await rows("select public.admin_save_resource_block('vehicle',$1,null,$2,$3,'Maintenance',false)",
      [vehicles[0], pickup, "2047-01-01T12:00+08"]);
    await assert.rejects(quote(), { code: "PR006" });
    const [maintenance] = await rows("select id from public.vehicle_unavailability where vehicle_id=$1", [vehicles[0]]);
    await rows("select public.admin_save_resource_block('vehicle',$1,$2,null,null,null,true)", [vehicles[0], maintenance.id]);
    const draft = { name: "Fleet pricing fixture", phone: "+60123458585", type: "covered", start, end,
      vehicles: [{ plate: "QT9876", model: "Myvi" }],
      departure: { ...out, routeId: outbound, pickup, transferPreference: "together" },
      return: { ...back, routeId: inbound, pickup: "2047-01-03T08:00+08", transferPreference: "together" } };
    const [{ quote: parking }] = await rows(
      "select public.preview_booking_quote('covered',$1,$2,1,null,null,true,false)->'quote' as quote", [start, end]);
    const deferred = { ...parking, shuttlePricingPending: true };
    await rows("select public.admin_save_resource_block('vehicle',$1,null,$2,$3,'Maintenance',false)",
      [vehicles[0], pickup, "2047-01-01T12:00+08"]);
    await setDatabaseRole("service_role");
    const submit = (key, data, reviewedQuote) => rows("select public.submit_guest_booking($1,$2,'vehicle-pricing-ip','vehicle-pricing-phone') as value",
      [id(key), JSON.stringify({ ...data, reviewedQuote })]);
    await assert.rejects(submit(952, { ...draft, departure: { ...draft.departure, smallSuitcases: 101 } }, deferred), { code: "PR007" });
    await assert.rejects(submit(952, draft, { ...deferred, total: "0.01" }), { code: "PR002" });
    const [{ value: receipt }] = await submit(952, draft, deferred);
    assert.deepEqual(await submit(952, draft, deferred), [{ value: receipt }]);

    await setDatabaseRole("authenticated", id(1));
    const [{ id: bookingId, updated_at: version, total_amount_myr: total }] = await rows(
      "select id, updated_at, total_amount_myr::text from public.bookings where reference = $1", [receipt.reference]);
    assert.equal(total, "32.00");
    const snapshots = () => rows("select revision, quote, quoted_at from public.booking_price_snapshots where booking_id=$1 order by revision", [bookingId]);
    const baseline = await snapshots();
    assert.deepEqual(baseline[0].quote, deferred);
    assert.ok(baseline[0].quoted_at);
    const confirmQuote = async (counts = { departure: 1, return: 2 }) => (await rows(
      "select public.admin_preview_vehicle_confirmation(id, updated_at, $2) as quote from public.bookings where id=$1",
      [bookingId, JSON.stringify(counts)]))[0].quote;
    await assert.rejects(confirmQuote({ departure: 1 }), { code: "VC001" });
    await assert.rejects(confirmQuote({ departure: 1.5, return: 2 }), { code: "VC001" });
    assert.deepEqual(await confirmQuote(), reviewed);
    const [pendingMaintenance] = await rows("select id from public.vehicle_unavailability where vehicle_id=$1 and cancelled_at is null", [vehicles[0]]);
    await rows("select public.admin_save_resource_block('vehicle',$1,$2,null,null,null,true)", [vehicles[0], pendingMaintenance.id]);
    assert.deepEqual(await confirmQuote(), reviewed);
    assert.equal((await confirmQuote({ departure: 1, return: 1 })).returnShuttle.requiredVehicles, 1);
    await assert.rejects(rows(`select public.admin_confirm_with_vehicle_quote($1,$2,null,'{"departure":1,"return":2}')`,
      [bookingId, version]), { code: "PR002" });
    const detail = async () => (await rows("select public.admin_booking_detail($1) as detail", [bookingId]))[0].detail;
    const first = await detail();
    const departure = first.jobs.find(job => job.job_type === "departure");
    const returning = first.jobs.find(job => job.job_type === "return");
    assert.deepEqual([departure.requested_small_suitcases, returning.requested_small_suitcases], [1, 5]);
    assert.equal(first.staffing, "unassigned");
    const assign = (job, selected, reason = null) => rows(`select public.admin_save_dispatch(id, updated_at, $2, $3)
      from public.shuttle_jobs where id=$1`, [job, JSON.stringify(selected.map((v, index) => ({ driver_id: drivers[index], vehicle_id: v }))), reason]);
    await rows("select public.admin_save_resource_block('vehicle',$1,null,$2,$3,'Maintenance',false)",
      [vehicles[0], pickup, "2047-01-01T12:00+08"]);
    await assert.rejects(assign(departure.id, [vehicles[0]]), { code: "DS004", detail: "vehicle:unavailable" });
    const [maintenanceAgain] = await rows("select id from public.vehicle_unavailability where vehicle_id=$1 and cancelled_at is null", [vehicles[0]]);
    await rows("select public.admin_save_resource_block('vehicle',$1,$2,null,null,null,true)", [vehicles[0], maintenanceAgain.id]);
    await assert.rejects(assign(returning.id, [vehicles[1]]), { code: "DS005" });
    await assign(returning.id, [vehicles[1]], "Wait for alternate transport");
    assert.equal((await detail()).jobs.find(job => job.id === returning.id).staffing, "partial");
    const [{ data: queue }] = await rows("select public.admin_dispatch_staffing_queue(1) as data");
    assert.equal(queue.jobs.some(job => job.id === returning.id), false);
    const reviewedTrip = async jobId => (await rows("select public.admin_dispatch_job($1) as data",[jobId]))[0].data;
    assert.equal((await reviewedTrip(returning.id)).shortfall_reviewed, true);
    assert.equal((await reviewedTrip(returning.id)).fully_staffed, false);
    await assign(returning.id, [vehicles[1], vehicles[2]]);
    assert.equal((await detail()).jobs.find(job => job.id === returning.id).staffing, "full");
    await assign(departure.id, [vehicles[0], vehicles[1]]);
    assert.deepEqual(await snapshots(), baseline);
    const approved = await confirmQuote({ departure: 2, return: 2 });
    assert.equal(approved.departureShuttle.requiredVehicles, 2);
    await rows(`select public.admin_confirm_with_vehicle_quote(id, updated_at, $2, '{"departure":2,"return":2}') from public.bookings where id=$1`,
      [bookingId, JSON.stringify(approved)]);
    const priced = await snapshots();
    assert.deepEqual(priced.map(row => row.quote), [deferred, approved]);
    assert.deepEqual(await rows("select status, total_amount_myr::text as total from public.bookings where id=$1", [bookingId]),
      [{ status: "confirmed", total: "127.10" }]);

    // Two vehicles were confirmed. One can carry the departure load.
    const fewer = (accept, driver = drivers[0]) => rows(`select public.admin_save_dispatch(id,updated_at,$2,null,$3)
      from public.shuttle_jobs where id=$1`, [departure.id,JSON.stringify([{vehicle_id:vehicles[0],driver_id:driver}]),accept]);
    await fewer(false);
    assert.equal((await reviewedTrip(departure.id)).shortfall_reviewed,false);
    await fewer(true);
    const approvedShortfall = await reviewedTrip(departure.id);
    assert.equal(approvedShortfall.shortfall_reviewed,true);
    assert.equal(approvedShortfall.fully_staffed,false);
    assert.equal(approvedShortfall.confirmed_vehicle_count,2);
    assert.equal(approvedShortfall.assignment_count,1);
    assert.equal((await rows("select public.admin_dispatch_staffing_queue(1) as data"))[0].data.jobs.some(j => j.id===departure.id),false);
    assert.ok((await rows("select id from public.audit_logs where record_id=$1 and new_data->>'staffing_shortfall_accepted'='true'",[departure.id])).length);
    await fewer(true,null);
    assert.equal((await reviewedTrip(departure.id)).shortfall_reviewed,false);
    assert.ok((await rows("select public.admin_dispatch_staffing_queue(1) as data"))[0].data.jobs.some(j => j.id===departure.id));
    await assign(departure.id,[vehicles[0],vehicles[1]]);
    assert.deepEqual(await snapshots(),priced);
    const active = await detail();
    const legs = Object.fromEntries(active.jobs.map(job => [job.job_type, {
      enabled: true, version: job.updated_at, requested: job.requested_pickup_at, origin: job.pickup_location, destination: job.destination,
      passengers: job.requested_passengers, suitcases: job.requested_large_suitcases, smallSuitcases: job.requested_small_suitcases,
    }]));
    const changed = { ...draft, vehicles: [{ ...draft.vehicles[0], id: active.vehicles[0].id }], ...legs,
      departure: { ...legs.departure, smallSuitcases: 5 } };
    const review = async data => (await rows("select public.preview_admin_booking_revision($1,$2,$3) as quote",
      [bookingId, active.booking.updated_at, JSON.stringify(data)]))[0].quote;
    const edit = data => rows("select public.admin_save_booking($1,$2,$3)", [bookingId, active.booking.updated_at, JSON.stringify(data)]);
    await rows("update public.shuttle_routes set fare_myr = 31 where id = $1", [outbound]);
    assert.deepEqual(await snapshots(), priced);
    assert.equal(await review({ ...changed, ...legs }), null);
    const revised = await review(changed);
    assert.equal(revised.departureShuttle.requiredVehicles, 2);
    assert.equal(revised.departure, "62.00");
    assert.equal((await review({ ...changed, departure: { ...legs.departure, passengers: 7 } })).departureShuttle.requiredVehicles, 2);
    await assert.rejects(edit(changed), { code: "PR002" });
    await assert.rejects(edit({ ...changed, reviewedQuote: reviewed }), { code: "PR002" });
    assert.deepEqual(await snapshots(), priced);
    await edit({ ...changed, reviewedQuote: revised });
    assert.deepEqual((await snapshots()).map(row => row.quote), [deferred, approved, revised]);
    assert.equal((await detail()).jobs.find(job => job.id === departure.id).staffing, "partial");

    const [historical] = await rows(`select s.quote->>'departure' as fare, s.quote->'departureShuttle' as breakdown, j.transfer_preference
      from public.bookings b join public.booking_price_snapshots s on s.booking_id=b.id
      join public.shuttle_jobs j on j.booking_id=b.id where b.submission_key=$1`, [id(798)]);
    assert.deepEqual(historical, { fare: "30.00", breakdown: null, transfer_preference: null });
  });
  await t.test("expired trips leave staffing queues and stay visible as read-only history", async () => {
    await db.exec("reset role");
    await rows(`insert into public.bookings(id,customer_profile_id)
      values ($1,$3),($2,$3)`, [id(980), id(981), id(4)]);
    await rows(`insert into public.shuttle_jobs(id, booking_id, job_type, pickup_location, destination,
      requested_pickup_at, scheduled_pickup_at, expected_end_at)
      values ($1,$4,'departure','Parking','Airport', now() - interval '3 days', null, null),
        ($2,$5,'departure','Parking','Airport', now() - interval '30 minutes', now() - interval '30 minutes', now() + interval '30 minutes'),
        ($3,$5,'return','Airport','Parking', now() + interval '2 days', null, null)`,
    [id(982), id(983), id(984), id(980), id(981)]);
    const [boundary] = await rows(`select
      booking_private.dispatch_is_past(j, b, j.expected_end_at - interval '1 microsecond') as before_end,
      booking_private.dispatch_is_past(j, b, j.expected_end_at) as at_end
      from public.shuttle_jobs j join public.bookings b on b.id=j.booking_id where j.id=$1`, [id(983)]);
    assert.deepEqual(boundary, { before_end: false, at_end: true });
    const [{ day, week }] = await rows(`select
      ((requested_pickup_at at time zone 'Asia/Kuala_Lumpur')::date)::text as day,
      date_trunc('week', requested_pickup_at at time zone 'Asia/Kuala_Lumpur')::date::text as week
      from public.shuttle_jobs where id=$1`, [id(982)]);
    await setDatabaseRole("authenticated", id(1));
    const [{ data: queue }] = await rows("select public.admin_dispatch_staffing_queue(1) as data");
    assert.equal(queue.jobs.some(job => job.id === id(982)), false);
    assert.equal(queue.jobs.some(job => job.id === id(983)), true);
    assert.equal(queue.jobs.some(job => job.id === id(984)), true);
    const [{ data: history }] = await rows("select public.admin_dispatch_board($1,$1,null,1) as data", [day]);
    const past = history.jobs.find(job => job.id === id(982));
    assert.deepEqual([past.status, past.past, past.editable], ["draft", true, false]);
    const [{ data: filtered }] = await rows("select public.admin_dispatch_board($1,$1,'unassigned',1) as data", [day]);
    assert.equal(filtered.jobs.some(job => job.id === id(982)), false);
    const [{ data: dashboard }] = await rows("select public.admin_operations_dashboard($1,$1,$2,$1,null,null) as data", [day, week]);
    assert.equal(dashboard.kpis.unassigned, 0);
    assert.equal(dashboard.week.find(item => item.day === day).understaffed, 0);
    const event = dashboard.daily.find(item => item.id === id(982));
    assert.deepEqual([event.past, event.editable], [true, false]);
    const [{ data: detail }] = await rows("select public.admin_booking_detail($1) as data", [id(980)]);
    assert.equal(detail.staffing, "none");
    assert.equal(detail.jobs[0].dispatch_past, true);
    await assert.rejects(rows("select public.admin_save_dispatch(id,updated_at,'[]',null) from public.shuttle_jobs where id=$1", [id(982)]),
      { code: "DS006" });
  });
});
