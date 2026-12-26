import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

test("vehicle-only quoting and reservations work independently of driver staffing", async t => {
  const db = new PGlite({ extensions: { btree_gist, pgcrypto } });
  t.after(() => db.close());
  const admin = "00000000-0000-4000-8000-000000000001";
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
  for (const file of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) {
    await db.exec(await readFile(new URL(file, migrations), "utf8"));
  }
  await db.exec(`
    insert into auth.users(id) values ('${admin}');
    insert into public.user_profiles(id, role, full_name, email) values ('${admin}', 'admin', 'Admin', 'admin@example.test');
    insert into public.booking_rates values (1, 10, 8, 0, 0);
    update public.shuttle_routes set fare_myr = 30, estimated_duration_minutes = 30, buffer_minutes = 10;
  `);
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  const role = async name => {
    await db.exec("reset role; set role " + name);
    await rows("select set_config('request.jwt.claim.sub', $1, false)", [name === "authenticated" ? admin : ""]);
  };
  const route = async (origin, destination) => (await rows(`select r.id from public.shuttle_routes r
    join public.shuttle_locations o on o.id=r.origin join public.shuttle_locations d on d.id=r.destination
    where o.name=$1 and d.name=$2`, [origin, destination]))[0].id;
  const outbound = await route("AmanVilla Parking", "KLIA T1");
  const inbound = await route("KLIA T1", "AmanVilla Parking");
  await role("authenticated");
  const fleet = {};
  for (const [name, large, small] of [["C", 2, 3], ["H", 2, 2], ["A", 4, 2], ["N", 4, 2]]) {
    const [{ id }] = await rows("select public.admin_save_shuttle_vehicle(null,$1,$2,'Van',4,$3,true,$4) as id",
      [name, name + "123", large, small]);
    fleet[name] = id;
    if (name === "A" || name === "N") {
      await rows("select public.admin_save_vehicle_capacity_profile($1,null,'Extended seating',6,2,1,true)", [id]);
    }
  }
  async function activate(names) {
    await db.exec("reset role");
    await rows("update public.shuttle_vehicles set is_active = id = any($1::uuid[])", [names.map(name => fleet[name])]);
    await role("authenticated");
  }
  const request = pickup => ({ passengers: 6, suitcases: 2, smallSuitcases: 1, pickup });
  const at = day => "2049-02-" + day + "T10:00:00+08:00";
  const estimate = async (pickup, extra = {}) => (await rows("select public.preview_shuttle_vehicle_quote($1,$2) as quote",
    [outbound, JSON.stringify({ ...request(pickup), ...extra })]))[0].quote;
  for (const [names, vehicles] of [[["C","H","A","N"], 1], [["C","H"], 2], [["A"], 1], [["N"], 1], [["C"], 0], [[], 0]]) {
    await activate(names);
    if (vehicles) {
      const price = await estimate(at("01"));
      assert.deepEqual([price.requiredVehicles, price.charge], [vehicles, (30 * vehicles).toFixed(2)]);
    } else await assert.rejects(estimate(at("01")), { code: "PR006" });
  }
  await activate(["A"]);
  // Neither mixing both profiles' maxima nor using the physical vehicle twice is allowed.
  await assert.rejects(estimate(at("01"), { suitcases: 4 }), { code: "PR006" });
  const start = day => "2049-02-" + day + "T08:00:00+08:00";
  const end = day => "2049-02-" + day + "T18:00:00+08:00";
  const quote = async (day, returnTrip = null, departureTrip = request(at(day))) => (await rows(`select public.preview_booking_quote('covered',$1,$2,1,$3,$4,true,false,$5,$6)->'quote' as quote`,
    [start(day), end(day), departureTrip.routeId ?? outbound, returnTrip?.routeId ?? null, JSON.stringify(departureTrip), returnTrip && JSON.stringify(returnTrip)]))[0].quote;
  const returnPickup = pickup => ({ ...request(pickup), routeId: inbound });
  await assert.rejects(quote("01", returnPickup(at("01"))), { code: "PR006" });
  const backToBack = await quote("01", returnPickup("2049-02-01T10:40:00+08:00"));
  assert.equal(backToBack.returnShuttle.requiredVehicles, 1);
  await assert.rejects(quote("01", { ...returnPickup("2049-02-01T10:40:00+08:00"), routeId: outbound }), { code: "PR006" });

  async function submit(day, index, departure = { ...request(at(day)), routeId: outbound, transferPreference: "together" }, returning = null) {
    await role("service_role");
    const [{ quote: parking }] = await rows(
      "select public.preview_booking_quote('covered',$1,$2,1,null,null,true,false)->'quote' as quote", [start(day), end(day)]);
    const approved = { ...parking, shuttlePricingPending: true };
    const [{ receipt }] = await rows("select public.submit_guest_booking(gen_random_uuid(),$1,$2,$2) as receipt", [JSON.stringify({
      name: "Vehicle-only fixture", phone: "+6012345600" + index, type: "covered", start: start(day), end: end(day),
      vehicles: [{ plate: "VEH10" + index, model: "Car" }],
      departure, return: returning, reviewedQuote: approved,
    }), "vehicle-only-" + index]);
    assert.equal(receipt.status, "ok");
    await role("authenticated");
    return (await rows("select id, updated_at from public.bookings where reference=$1", [receipt.reference]))[0];
  }
  const confirm = (booking, approved = null, counts = { departure: 1 }) => rows("select public.admin_confirm_with_vehicle_quote($1,$2,$3,$4)",
    [booking.id, booking.updated_at, approved && JSON.stringify(approved), JSON.stringify(counts)]);
  const reviewConfirmation = async (booking, counts) => (await rows(
    "select public.admin_preview_vehicle_confirmation($1,$2,$3) as quote", [booking.id, booking.updated_at, JSON.stringify(counts)]))[0].quote;
  const reviewWithWarnings = async (booking, counts = { departure: 1 }) => (await rows(
    "select public.admin_review_vehicle_confirmation($1,$2,$3) as review", [booking.id, booking.updated_at, JSON.stringify(counts)]))[0].review;
  const confirmWithReview = async (booking, counts = { departure: 1 }) => confirm(booking, await reviewConfirmation(booking, counts), counts);
  const first = await submit("03", 1);
  const second = await submit("03", 2);
  assert.equal((await estimate(at("03"))).charge, "30.00");
  await assert.rejects(confirm(first), { code: "PR002" });
  await confirmWithReview(first);
  await assert.rejects(estimate(at("03")), { code: "PR006" });
  await assert.rejects(confirm(second), { code: "PR006" });
  await assert.rejects(reviewConfirmation(second, { departure: 1, reviewShortfall: true }), { code: "PR006" });
  const [{ detail }] = await rows("select public.admin_booking_detail($1) as detail", [first.id]);
  assert.equal(detail.booking.status, "confirmed");
  assert.equal(detail.staffing, "unassigned");
  const [{ id: extended }] = await rows("select id from public.shuttle_vehicle_capacity_profiles where vehicle_id=$1 and name='Extended seating'", [fleet.A]);
  const job = detail.jobs[0];
  await db.exec("reset role");
  await rows("update public.bookings set status='confirmed' where id=$1", [second.id]);
  await rows("update public.shuttle_jobs set legacy_review_state='unverified' where booking_id=$1", [second.id]);
  await role("authenticated");
  await assert.rejects(estimate(at("03")), { code: "PR006", message: "Unresolved legacy shuttle capacity overlaps the requested interval" });
  const third = await submit("03", 15);
  const nearby = await reviewWithWarnings(third);
  assert.deepEqual(nearby.singleVehicleWarnings, []);
  await confirm(third, nearby.quote);
  await rows("select public.admin_delete_booking(id, updated_at, reference) from public.bookings where id=$1", [third.id]);
  await rows("select public.admin_save_dispatch($1,$2,$3,null)", [job.id, job.updated_at,
    JSON.stringify([{ vehicle_id: fleet.A, profile_id: extended, driver_id: null }])]);
  await db.exec("reset role");
  const [{ id: overlappingJob, updated_at: overlappingVersion }] = await rows(
    "update public.shuttle_jobs set legacy_review_state=null where booking_id=$1 returning id, updated_at", [second.id]);
  await role("authenticated");
  await assert.rejects(rows("select public.admin_save_dispatch($1,$2,$3,null)", [overlappingJob, overlappingVersion,
    JSON.stringify([{ vehicle_id: fleet.A, profile_id: extended, driver_id: null }])]), { code: "DS004", detail: "vehicle:assigned" });
  await db.exec("reset role");
  await rows("update public.bookings set status='pending_confirmation' where id=$1", [second.id]);
  await role("authenticated");
  // Undo must reacquire the original assignment with its precise capacity profile.
  for (const op of ["cancel", "delete"]) {
    await rows("select public.admin_perform_booking_action(id,updated_at,$2,null,'Test',null,null,reference) from public.bookings where id=$1",
      [first.id, op]);
    const [{ token }] = await rows("select public.admin_booking_undo_options($1)->0->>'token' as token",
      [op === "delete" ? null : first.id]);
    await rows("select public.admin_undo_booking_action($1)", [token]);
    assert.equal((await rows("select status from public.bookings where id=$1", [first.id]))[0].status, "confirmed");
    assert.equal((await rows("select capacity_profile_id from public.shuttle_assignments where job_id=$1 and released_at is null", [job.id]))[0].capacity_profile_id, extended);
  }
  const [{ job: assigned }] = await rows("select public.admin_dispatch_job($1) as job", [job.id]);
  assert.equal(assigned.vehicle_plan[0].profile, "Extended seating");
  assert.equal(assigned.fully_staffed, false);
  assert.equal(assigned.pairs[0].driver_id, null);
  await rows("select public.admin_save_resource_block('vehicle',$1,null,$2,$3,'Maintenance',false)", [fleet.A, start("03"), end("03")]);
  const [{ alerts }] = await rows("select public.admin_vehicle_commitment_alerts('2049-02-03','2049-02-03') as alerts");
  assert.equal(alerts[0].job_id, job.id);
  assert.equal((await rows("select status from public.bookings where id=$1", [first.id]))[0].status, "confirmed");

  // Driver management and staffing changes never touch the customer quote.
  await rows("select public.admin_save_driver(null,'Inactive fixture',null,'INACTIVE',false)");
  await submit("04", 3);
  const [{ id: driver }] = await rows("select public.admin_save_driver(null,'Unavailable fixture',null,'LEAVE',true) as id");
  const noHours = await estimate(at("05"));
  for (let day = 0; day < 7; day++) {
    await rows("select public.admin_save_driver_shift($1,null,$2,'00:00','24:00',null,null,true)", [driver, day]);
  }
  assert.deepEqual(await estimate(at("05")), noHours);
  await rows("select public.admin_save_resource_block('driver',$1,null,$2,$3,'Leave',false)", [driver, start("05"), end("05")]);
  assert.deepEqual(await estimate(at("05")), noHours);
  await confirmWithReview(await submit("05", 4));
  const [{ total }] = await rows("select total_amount_myr::text as total from public.bookings where id=$1", [first.id]);
  assert.equal(total, "40.00");

  await activate(["C","H","A","N"]);
  const changed = await submit("06", 5);
  await rows("select public.admin_save_resource_block('vehicle',$1,null,$2,$3,'Maintenance',false)", [fleet.A, start("06"), end("06")]);
  await rows("select public.admin_save_resource_block('vehicle',$1,null,$2,$3,'Unavailable',false)", [fleet.N, start("06"), end("06")]);
  assert.equal((await estimate(at("06"))).charge, "60.00");
  await assert.rejects(confirm(changed), { code: "PR006" });
  const reduced = { departure: 1, reviewShortfall: true };
  const shortage = await reviewConfirmation(changed, reduced);
  assert.deepEqual(shortage.capacityReview, { departure: 2 });
  assert.equal(shortage.departureShuttle.quotedVehicles, 1);
  assert.equal(shortage.departureShuttle.requiredVehicles, 2);
  assert.equal(shortage.departure, "30.00");
  await assert.rejects(confirm(changed, shortage), { code: "PR006" });
  await assert.rejects(confirm(changed, { ...shortage, capacityReview: {} }, reduced), { code: "PR002" });
  const amendment = await reviewConfirmation(changed, { departure: 2 });
  assert.equal(amendment.departure, "60.00");
  await confirm(changed, amendment, { departure: 2 });
  assert.equal((await rows("select count(*)::integer as n from public.booking_price_snapshots where booking_id=$1", [changed.id]))[0].n, 2);

  const oversize = await submit("07", 16, { ...request(at("07")), suitcases: 5, routeId: outbound, transferPreference: "together" });
  const oversizeReview = await reviewWithWarnings(oversize);
  assert.deepEqual(oversizeReview.singleVehicleWarnings, ["departure"]);
  assert.equal(oversizeReview.quote.departure, "30.00");
  await confirm(oversize, oversizeReview.quote);
  assert.deepEqual(await rows("select b.status, j.confirmed_vehicle_count from public.bookings b join public.shuttle_jobs j on j.booking_id=b.id where b.id=$1", [oversize.id]),
    [{ status: "confirmed", confirmed_vehicle_count: 1 }]);

  const group = { ...request(at("08")), routeId: outbound, suitcases: 4, smallSuitcases: 2, transferPreference: "together" };
  const separate = { ...group, passengers: 1, suitcases: 0, smallSuitcases: 0, transferPreference: "airport_dropoff_first" };
  assert.equal((await quote("08", null, group)).departure, "60.00");
  assert.equal((await quote("08", null, separate)).departure, "30.00");
  assert.equal((await quote("08", null, { ...separate, passengers: 3 })).departureShuttle.requiredVehicles, 1);
  const collectCar = { ...separate, routeId: inbound, pickup: "2049-02-08T15:00:00+08:00", transferPreference: "car_collection_first" };
  const bothSeparate = await quote("08", collectCar, separate);
  assert.deepEqual([bothSeparate.departure, bothSeparate.returning, bothSeparate.total], ["30.00", "30.00", "70.00"]);
  const togetherReturn = { ...group, routeId: inbound, pickup: collectCar.pickup };
  assert.equal((await quote("08", togetherReturn, separate)).returning, "60.00");
  await assert.rejects(submit("08", 6, { ...group, transferPreference: "car_collection_first" }), { code: "TR001" });
  await assert.rejects(submit("08", 6, { ...group, transferPreference: undefined }), { code: "TR001" });
  const separateBooking = await submit("08", 6, separate, collectCar);
  const [{ detail: pending }] = await rows("select public.admin_booking_detail($1) as detail", [separateBooking.id]);
  assert.equal(pending.booking.status, "pending_confirmation");
  assert.deepEqual(pending.jobs.map(job => job.transfer_preference), ["airport_dropoff_first", "car_collection_first"]);
  assert.equal((await quote("08", collectCar, separate)).total, "70.00");
  const [{ job: dispatched }] = await rows("select public.admin_dispatch_job($1) as job", [pending.jobs[0].id]);
  assert.equal(dispatched.transfer_preference, "airport_dropoff_first");
  assert.equal(dispatched.passengers, 1);
  const selectedCounts = { departure: 2, return: 1 };
  const selectedQuote = await reviewConfirmation(separateBooking, selectedCounts);
  assert.equal(selectedQuote.total, "100.00");
  await assert.rejects(confirm(separateBooking, selectedQuote, { departure: 1, return: 1 }), { code: "PR002" });
  await rows("select public.admin_perform_booking_action($1,$2,'confirm',null,null,$3,$4)",
    [separateBooking.id, separateBooking.updated_at, JSON.stringify(selectedQuote), JSON.stringify(selectedCounts)]);
  await rows("select public.admin_undo_booking_action((public.admin_booking_undo_options($1)->0->>'token')::uuid)", [separateBooking.id]);
  const [{ detail: reverted }] = await rows("select public.admin_booking_detail($1) as detail", [separateBooking.id]);
  assert.equal(reverted.booking.status, "pending_confirmation");
  assert.equal(reverted.booking.total_amount_myr, pending.booking.total_amount_myr);
  assert.deepEqual(reverted.jobs.map(j => j.confirmed_vehicle_count), pending.jobs.map(j => j.confirmed_vehicle_count));
  separateBooking.updated_at = reverted.booking.updated_at;
  await confirm(separateBooking, selectedQuote, selectedCounts);
  const [{ job: dispatchPlan }] = await rows("select public.admin_dispatch_job($1) as job", [dispatched.id]);
  assert.equal(dispatchPlan.confirmed_vehicle_count, 2);
  assert.equal(dispatchPlan.vehicle_plan.length, 2);
  await rows("select public.admin_save_dispatch($1,$2,$3,null)", [dispatchPlan.id, dispatchPlan.version,
    JSON.stringify([{ vehicle_id: fleet.A, driver_id: driver }])]);
  const [{ job: partiallyStaffed }] = await rows("select public.admin_dispatch_job_core($1) as job", [dispatched.id]);
  assert.equal(partiallyStaffed.assignment_count, 1);
  assert.equal(partiallyStaffed.fully_staffed, false);

  // Finished jobs can retain their original assignment after the driver ends a trip.
  await db.exec("reset role");
  await rows("update public.shuttle_jobs set status='completed' where id=$1", [dispatched.id]);
  await role("authenticated");
  for (const operation of ["cancel", "delete"]) {
    await rows("select public.admin_perform_booking_action(id,updated_at,$2,null,'Test',null,null,reference) from public.bookings where id=$1",
      [separateBooking.id, operation]);
    await rows("select public.admin_undo_booking_action((public.admin_booking_undo_options($1)->0->>'token')::uuid)",
      [operation === "delete" ? null : separateBooking.id]);
    const restored = await rows("select j.status, a.driver_id from public.shuttle_jobs j join public.shuttle_assignments a on j.id=a.job_id where j.id=$1 and a.released_at is null", [dispatched.id]);
    assert.deepEqual(restored, [{ status: "completed", driver_id: driver }]);
  }

  const groupLater = { ...group, pickup: at("09") };
  const amendable = await submit("09", 7, groupLater);
  await confirmWithReview(amendable, { departure: 2 });
  const [{ detail: confirmed }] = await rows("select public.admin_booking_detail($1) as detail", [amendable.id]);
  const edit = {
    name: "Vehicle-only fixture", phone: "+60123456007", type: "covered", start: start("09"), end: end("09"),
    vehicles: confirmed.vehicles.map(vehicle => ({ id: vehicle.id, plate: vehicle.registration_number, model: vehicle.model })),
    departure: { ...separate, enabled: true, version: confirmed.jobs[0].updated_at, requested: at("09"),
      origin: "AmanVilla Parking", destination: "KLIA T1" },
  };
  const revision = (await rows("select public.preview_admin_booking_revision($1,$2,$3) as quote",
    [amendable.id, confirmed.booking.updated_at, JSON.stringify(edit)]))[0].quote;
  assert.equal(revision.departure, "60.00");
  const amend = data => rows("select public.admin_save_booking($1,$2,$3)", [amendable.id, confirmed.booking.updated_at, JSON.stringify(data)]);
  await assert.rejects(amend(edit), { code: "PR002" });
  const snapshots = () => rows("select quote->>'departure' as charge from public.booking_price_snapshots where booking_id=$1 order by revision", [amendable.id]);
  assert.deepEqual(await snapshots(), [{ charge: null }, { charge: "60.00" }]);
  await amend({ ...edit, reviewedQuote: revision });
  assert.deepEqual(await snapshots(), [{ charge: null }, { charge: "60.00" }, { charge: "60.00" }]);
  const [{ detail: amended }] = await rows("select public.admin_booking_detail($1) as detail", [amendable.id]);
  assert.equal(amended.jobs[0].transfer_preference, "airport_dropoff_first");
  assert.equal(amended.jobs[0].requested_passengers, 1);
  assert.equal(amended.booking.status, "confirmed");

  // An admin can reduce the confirmed fare, then keep a single suitable
  // vehicle when the party grows from four passengers to five.
  const latest = async () => (await rows("select public.admin_booking_detail($1) as d", [amendable.id]))[0].d;
  const revise = (detail, data) => rows("select public.preview_admin_booking_revision($1,$2,$3) as quote",
    [amendable.id, detail.booking.updated_at, JSON.stringify(data)]).then(r => r[0].quote);
  const persist = (detail, data) => rows("select public.admin_save_booking($1,$2,$3)",
    [amendable.id, detail.booking.updated_at, JSON.stringify(data)]);
  const four = { ...edit, departure: { ...edit.departure, version: amended.jobs[0].updated_at,
    passengers: 4, suitcases: 2, vehicleCount: 1, transferPreference: "together" } };
  for (const vehicleCount of [0, -1, 1.5, "1", null, 101]) {
    await assert.rejects(revise(amended, { ...four, departure: { ...four.departure, vehicleCount } }), { code: "VC001" });
  }
  const fourQuote = await revise(amended, four);
  assert.equal(fourQuote.departure, "30.00");
  assert.equal(fourQuote.departureShuttle.quotedVehicles, 1);
  await assert.rejects(persist(amended, { ...four, reviewedQuote: revision }), { code: "PR002" });
  assert.equal((await latest()).jobs[0].confirmed_vehicle_count, 2);
  await persist(amended, { ...four, reviewedQuote: fourQuote });
  const oneCar = await latest();
  assert.equal(oneCar.jobs[0].confirmed_vehicle_count, 1);
  assert.equal(Number(oneCar.booking.total_amount_myr), Number(fourQuote.total));
  const five = { ...four, departure: { ...four.departure, passengers: 5, version: oneCar.jobs[0].updated_at } };
  await assert.rejects(revise(oneCar, { ...five, departure: { ...five.departure, passengers: 7 } }), { code: "PR006" });
  await assert.rejects(revise(oneCar, four), { code: "AV005" });
  const largerGroup = { ...five, departure: { ...five.departure, passengers: 7 }, reviewShortfall: true };
  const reviewedShortfall = await revise(oneCar, largerGroup);
  assert.deepEqual(reviewedShortfall.capacityReview, { departure: 2 });
  assert.equal(reviewedShortfall.departure, "30.00");
  await assert.rejects(persist(oneCar, { ...largerGroup, reviewShortfall: false, reviewedQuote: reviewedShortfall }), { code: "PR006" });
  const fiveQuote = await revise(oneCar, five);
  assert.equal(fiveQuote.departure, "30.00");
  assert.equal(fiveQuote.departureShuttle.passengers, 5);
  await persist(oneCar, { ...five, reviewedQuote: fiveQuote });
  const grown = await latest();
  const [{ d: updatedDispatch }] = await rows("select public.admin_dispatch_job($1) d", [grown.jobs[0].id]);
  assert.equal(updatedDispatch.confirmed_vehicle_count, 1);
  assert.equal(updatedDispatch.vehicle_plan.length, 1);
  assert.equal(grown.jobs[0].requested_passengers, 5);
  const both = { ...five, departure: { ...five.departure, version: grown.jobs[0].updated_at },
    return: { enabled: true, requested: "2049-02-09T15:00:00+08:00", origin: "KLIA T1",
      destination: "AmanVilla Parking", passengers: 4, suitcases: 0, vehicleCount: 2, transferPreference: "together" } };
  const bothQuote = await revise(grown, both);
  assert.deepEqual([bothQuote.departure, bothQuote.returning], ["30.00", "60.00"]);
  await persist(grown, { ...both, reviewedQuote: bothQuote });
  const roundTrip = await latest();
  const less = { ...both, departure: { ...both.departure, version: roundTrip.jobs[0].updated_at },
    return: { ...both.return, version: roundTrip.jobs[1].updated_at, vehicleCount: 1 } };
  const lessQuote = await revise(roundTrip, less);
  assert.deepEqual([lessQuote.departure, lessQuote.returning], ["30.00", "30.00"]);
  await persist(roundTrip, { ...less, reviewedQuote: lessQuote });
  assert.deepEqual((await latest()).jobs.map(j => j.confirmed_vehicle_count), [1, 1]);

  await rows("select public.admin_save_long_stay_discount(null,1,null,'10',true,false,'all_time',null,null,'save','percentage',true)");
  const [{ id: manualTier }] = await rows("select id from public.long_stay_discounts where manual_only");
  const roundTripEdit = await latest();
  const selectedDiscount = { ...less, discountChoice: manualTier,
    departure: { ...less.departure, version: roundTripEdit.jobs[0].updated_at },
    return: { ...less.return, version: roundTripEdit.jobs[1].updated_at } };
  const withDiscount = await revise(roundTripEdit, selectedDiscount);
  assert.deepEqual([withDiscount.departure, withDiscount.returning, withDiscount.total], ["30.00", "30.00", "69.00"]);
  await persist(roundTripEdit, { ...selectedDiscount, reviewedQuote: withDiscount, discountApproved: true });
  assert.deepEqual((await latest()).jobs.map(j => j.confirmed_vehicle_count), [1, 1]);

  const reducedTrip = await submit("14", 14, { ...group, pickup: at("14") },
    { ...togetherReturn, pickup: "2049-02-14T15:00:00+08:00" });
  const reducedCounts = { departure: 1, return: 1, reviewShortfall: true };
  const reviewed = await reviewConfirmation(reducedTrip, reducedCounts);
  assert.deepEqual(reviewed.capacityReview, { departure: 2, return: 2 });
  assert.equal(reviewed.total, "70.00");
  await rows("select public.admin_perform_booking_action($1,$2,'confirm',null,null,$3,$4)",
    [reducedTrip.id, reducedTrip.updated_at, JSON.stringify(reviewed), JSON.stringify(reducedCounts)]);
  const [{ d: exception }] = await rows("select public.admin_booking_detail($1) d", [reducedTrip.id]);
  assert.deepEqual(exception.jobs.map(j => [j.confirmed_vehicle_count, j.requested_passengers]), [[1,6],[1,6]]);
  assert.equal(exception.staffing, "unassigned");
  const [{ q: pendingTrips }] = await rows("select public.admin_dispatch_staffing_queue(1) q");
  for (const leg of exception.jobs) {
    assert.ok(pendingTrips.jobs.some(job => job.id === leg.id && job.assignment_count === 0 && !job.shortfall_reviewed));
  }
  await rows("select public.admin_undo_booking_action((public.admin_booking_undo_options($1)->0->>'token')::uuid)", [reducedTrip.id]);
  assert.equal((await rows("select status from public.bookings where id=$1",[reducedTrip.id]))[0].status,"pending_confirmation");

  const erl = await route("AmanVilla Parking", "ERL Salak Tinggi");
  await rows("update public.shuttle_routes set estimated_duration_minutes=15, buffer_minutes=5 where id=$1", [erl]);
  const erlBooking = await submit("11", 8, { ...separate, routeId: erl, pickup: at("11") });
  const [{ detail: erlDetail }] = await rows("select public.admin_booking_detail($1) as detail", [erlBooking.id]);
  assert.equal(erlDetail.jobs[0].transfer_preference, "airport_dropoff_first");
  const erlJob = erlDetail.jobs[0];
  const readDispatch = async () => (await rows("select public.admin_dispatch_job($1) as job", [erlJob.id]))[0].job;
  const minutes = (from, to) => (Date.parse(to) - Date.parse(from)) / 60_000;
  const beforeRouteEdit = await readDispatch();
  assert.equal(minutes(beforeRouteEdit.dispatch_start, beforeRouteEdit.dispatch_end), 20);
  await rows("update public.shuttle_routes set buffer_minutes=30 where id=$1", [erl]);
  const proposed = await readDispatch();
  assert.equal(minutes(proposed.dispatch_start, proposed.dispatch_end), 45);
  const [{ job: core }] = await rows("select public.admin_dispatch_job_core($1) as job", [erlJob.id]);
  assert.equal(core.dispatch_start, proposed.dispatch_start);
  assert.equal(core.dispatch_end, proposed.dispatch_end);
  assert.equal(core.legacy_review_state, null);
  assert.equal(Object.hasOwn(core, "vehicle_plan"), false);
  const saveErl = (version, vehicle) => rows("select public.admin_save_dispatch($1,$2,$3,null)", [erlJob.id, version,
    JSON.stringify([{ vehicle_id: vehicle, driver_id: null }])]);
  await rows("select public.admin_save_resource_block('vehicle',$1,null,'2049-02-11 10:25+08','2049-02-11 10:35+08','Maintenance',false)", [fleet.A]);
  await assert.rejects(saveErl(proposed.version, fleet.A), { code: "DS004" });
  await saveErl(proposed.version, fleet.C);
  const savedErl = await readDispatch();
  assert.equal(minutes(savedErl.scheduled_pickup_at, savedErl.expected_end_at), 45);
  await rows("update public.shuttle_routes set buffer_minutes=10 where id=$1", [erl]);
  const shorter = await readDispatch();
  assert.equal(minutes(shorter.scheduled_pickup_at, shorter.expected_end_at), 45);
  assert.equal(minutes(shorter.dispatch_start, shorter.dispatch_end), 25);
  await saveErl(shorter.version, fleet.C);
  const resaved = await readDispatch();
  assert.equal(minutes(resaved.scheduled_pickup_at, resaved.expected_end_at), 25);
  assert.deepEqual(await rows("select route_duration_minutes,route_buffer_minutes from public.shuttle_jobs where id=$1", [erlJob.id]),
    [{ route_duration_minutes: 15, route_buffer_minutes: 5 }]);
  await activate(["A"]);
  const alternate = { ...separate, pickup: at("10") };
  assert.equal((await estimate(at("10"), alternate)).charge, "30.00");
  await assert.rejects(estimate(at("10"), { ...group, pickup: at("10") }), { code: "PR006" });
  await assert.rejects(quote("10", { ...collectCar, pickup: at("10") }, alternate), { code: "PR006" });
  await activate([]);
  await assert.rejects(estimate(at("10"), alternate), { code: "PR006" });
});
