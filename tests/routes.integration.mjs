import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { encodeReply } from "next/dist/compiled/react-server-dom-turbopack/client.node.js";

const profiles = {
  admin: { role: "admin", is_active: true },
  driver: { role: "driver", is_active: true },
};

const managedBooking = "126597e9-7a4e-47d7-9dc1-d50aa57f9fa0";
const managedRecord = {
  id: managedBooking, reference: "AV-2611-001234", customer_name: "Admin-only booking fixture",
  customer_phone: "+60123456789", status: "pending_confirmation", created_at: "2026-11-22T02:00:00Z",
  updated_at: "2026-11-22T02:00:00Z", parking_start_at: "2026-11-24T02:00:00Z",
  parking_end_at: "2026-11-25T02:00:00Z", parking_type: "covered", spaces: 1, payment_status: "pending", staffing: "none",
};
const paymentRecord = {
  id: "00000000-0000-4000-8000-000000000333", booking_id: managedBooking, booking_reference: managedRecord.reference,
  amount: "20.30", kind: "deposit", method: "cash", payment_date: "2026-11-20", verification_status: "verified",
  verified_at: "2026-11-20T13:30:00Z", verifier_name: "Payment verifier fixture",
};
const fleetDriver = { id: "00000000-0000-4000-8000-000000000441", full_name: "Roster fixture", licence_number: "NIGHT-1", is_active: true, profile_id: null };
const fleetVehicle = { id: "00000000-0000-4000-8000-000000000442", name: "Fleet fixture", registration_number: "VAN442",
  vehicle_type: "Van", passenger_capacity: 8, large_suitcase_capacity: 4, is_active: true };
const driverTrip = { id: "assigned", assignment_id: "00000000-0000-4000-8000-000000000560", state: "active", progress: "assigned",
  scheduled_pickup_at: "2033-01-03T23:00:00+08:00", expected_end_at: "2033-01-04T02:00:00+08:00",
  pickup_location: "Driver portal lobby", destination: "KLIA Terminal 2", customer_name: "Private rider", customer_phone: "+60123456789",
  passengers: 3, suitcases: 2, flight: "MH 123", vehicle_name: fleetVehicle.name, vehicle_plate: fleetVehicle.registration_number,
  other_drivers: ["Partner Driver Fixture"] };
const dispatchTrip = {
  id: "00000000-0000-4000-8000-000000000550", version: "2026-11-22T02:00:00Z", kind: "departure", status: "draft",
  booking_id: managedBooking, reference: managedRecord.reference, customer: "Dispatch customer fixture", pickup_location: "Lobby", destination: "KLIA Terminal 2",
  passengers: 4, suitcases: 2, flight: "MH 200", assignment_count: 0, pair_count: 0, seats: 0, luggage: 0, editable: true, pairs: [],
};

const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const expires = Math.floor(Date.now() / 1000) + 3600;
const tokens = Object.fromEntries(Object.keys(profiles).map(role => [
  role, `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: role, exp: expires })}.c2ln`,
]));

function sessionCookie(role) {
  return `sb-127-auth-token=base64-${encode({
    access_token: tokens[role], refresh_token: "test-refresh", expires_at: expires, user: { id: role },
  })}`;
}

test("production routes enforce authorization and private caching", { timeout: 30000 }, async t => {
  // Only Auth and HTTP responses are mocked here. The database suite runs real RLS.
  let loginRequests = 0;
  let jobsAvailable = true;
  let driverProgress = "assigned";
  const driverUpdates = [];
  const bookingRequests = [];
  const paymentRequests = [];
  const dispatchRequests = [];
  const operationsRequests = [];
  const auth = createServer(async (request, response) => {
    const role = Object.keys(tokens).find(key => request.headers.authorization === `Bearer ${tokens[key]}`);
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/rest/v1/rpc/check_guest_parking" || request.url === "/rest/v1/rpc/submit_guest_booking") {
      if (request.headers.apikey !== "sb_secret_booking_test") return response.writeHead(401).end("{}");
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      bookingRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end(JSON.stringify(request.url.endsWith("check_guest_parking")
        ? { status: "ok", available: true } : { status: "ok", reference: "AV-2611-001234" }));
    } else if (request.url === "/auth/v1/token?grant_type=password") {
      loginRequests++;
      response.end(JSON.stringify({
        access_token: tokens.admin, refresh_token: "test-refresh", expires_in: 3600,
        expires_at: expires, token_type: "bearer", user: { id: "admin", aud: "authenticated" },
      }));
    } else if (!role) {
      response.writeHead(401).end("{}");
    } else if (request.url === "/auth/v1/user") {
      response.end(JSON.stringify({ id: role, aud: "authenticated" }));
    } else if (request.url.startsWith("/rest/v1/user_profiles?")) {
      response.end(JSON.stringify([profiles[role]]));
    } else if (request.url.startsWith("/rest/v1/drivers?") && role === "admin") {
      response.end(JSON.stringify([fleetDriver]));
    } else if (request.url.startsWith("/rest/v1/shuttle_vehicles?") && role === "admin") {
      response.end(JSON.stringify([fleetVehicle]));
    } else if (request.url === "/rest/v1/rpc/admin_resource_detail" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { p_kind: kind } = JSON.parse(Buffer.concat(chunks).toString());
      response.end(JSON.stringify({ resource: kind === "driver" ? fleetDriver : fleetVehicle, shifts: [], blocks: [], upcoming: [], history: [] }));
    } else if (request.url === "/rest/v1/rpc/admin_dispatch_resources" && role === "admin") {
      response.end(JSON.stringify({ drivers: [{ id: fleetDriver.id, name: fleetDriver.full_name, issue: null }],
        vehicles: [{ id: fleetVehicle.id, name: fleetVehicle.name, passenger_capacity: 8, large_suitcase_capacity: 4, issue: null }] }));
    } else if (request.url === "/rest/v1/rpc/admin_dispatch_board" && role === "admin") {
      response.end(JSON.stringify({ total: 1, jobs: [dispatchTrip] }));
    } else if (request.url === "/rest/v1/rpc/admin_dispatch_job" && role === "admin") {
      response.end(JSON.stringify(dispatchTrip));
    } else if (request.url === "/rest/v1/rpc/admin_save_dispatch" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      dispatchRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end("null");
    } else if (request.url === "/rest/v1/rpc/admin_list_bookings" && role === "admin") {
      response.end(JSON.stringify({ total: 26, rows: [managedRecord] }));
    } else if (request.url === "/rest/v1/rpc/admin_booking_detail" && role === "admin") {
      response.end(JSON.stringify({ booking: managedRecord, staffing: "none", vehicles: [], jobs: [], history: [] }));
    } else if (request.url === "/rest/v1/rpc/admin_booking_payments" && role === "admin") {
      response.end(JSON.stringify({ total: "85.00", received: "20.30", refunded: "0.00", net: "20.30", balance: "64.70", credit: "0.00",
        state: "partially_paid", records: [paymentRecord] }));
    } else if (request.url === "/rest/v1/rpc/admin_list_payments" && role === "admin") {
      response.end(JSON.stringify({ total: 1, records: [paymentRecord] }));
    } else if (request.url === "/rest/v1/rpc/admin_outstanding_balances" && role === "admin") {
      response.end(JSON.stringify({ total: "64.70", count: 1, records: [{ ...managedRecord, balance: "64.70" }] }));
    } else if (request.url === "/rest/v1/rpc/admin_operations_dashboard" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      operationsRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end(JSON.stringify({
        today: "2033-01-03", parking: [{ parking_type: "covered", occupied: 7, capacity: 10, available: 3 },
          { parking_type: "uncovered", occupied: 2, capacity: 12, available: 10 }],
        kpis: { occupied: 9, check_ins: 1, check_outs: 0, pending_bookings: 2, pending_payments: 1,
          unassigned: 1, partial: 0, conflicts: 0, available_drivers: 1, active_drivers: 2 },
        week: [{ day: "2033-01-03", available_drivers: 1, check_ins: 1, check_outs: 0, jobs: 1, understaffed: 1,
          scheduled_drivers: 0, assignments: 0, parking: [] }],
        daily_count: 1, daily: [{ kind: "shuttle", id: dispatchTrip.id, reference: dispatchTrip.reference,
          detail: "Planner airport fixture", at: "2033-01-03T12:00:00Z", editable: true, fully_staffed: false }], timeline: [], high_demand: [],
      }));
    } else if (request.url === "/rest/v1/rpc/admin_record_payment" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      paymentRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end(JSON.stringify(paymentRecord.id));
    } else if (request.url === "/rest/v1/rpc/admin_parking_overview" && role === "admin") {
      response.end(JSON.stringify({
        calendar: [{ day: "2026-11-24", parking_type: "covered", peak_occupied: 90, peak_pending: 5,
          minimum_available: 10, peak_percent: 90, minimum_capacity: 100, maximum_capacity: 100, fully_configured: true }],
        segments: [], rules: [], changes: [], bookings: [{ ...managedRecord, occupying: true, checks_in: true }],
      }));
    } else if (request.url === "/rest/v1/rpc/driver_portal_schedule" && role === "driver") {
      if (jobsAvailable) {
        response.end(JSON.stringify({ today: "2033-01-03", jobs: [{ ...driverTrip, progress: driverProgress }] }));
      } else {
        response.writeHead(404).end(JSON.stringify({ code: "PGRST202", message: "Missing fixture RPC" }));
      }
    } else if (["/rest/v1/rpc/driver_report_issue", "/rest/v1/rpc/driver_update_progress"].includes(request.url) && role === "driver") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      driverUpdates.push(body);
      if (body.p_progress) driverProgress = body.p_progress;
      response.end("null");
    } else {
      response.writeHead(404).end("{}");
    }
  });
  auth.listen(0, "127.0.0.1");
  await once(auth, "listening");
  t.after(() => auth.close());

  const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "0"], {
    env: {
      ...process.env,
      SUPABASE_URL: `http://127.0.0.1:${auth.address().port}`,
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_route_test",
      SUPABASE_SECRET_KEY: "sb_secret_booking_test",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) {
      const exited = once(app, "exit");
      app.kill();
      await exited;
    }
  });

  let output = "";
  app.stdout.on("data", chunk => { output += chunk; });
  app.stderr.on("data", chunk => { output += chunk; });
  let origin;
  for (let attempt = 0; attempt < 100; attempt++) {
    origin = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (origin && output.includes("Ready")) break;
    if (app.exitCode !== null) assert.fail(output);
    await delay(100);
  }
  assert.ok(origin && output.includes("Ready"), output);

  function get(path, role) {
    return fetch(origin + path, { redirect: "manual", headers: role ? { cookie: sessionCookie(role) } : {} });
  }

  for (const path of ["/admin", "/admin/payments", "/driver"]) {
    const response = await get(path);
    assert.equal(response.status, 307);
    assert.equal(new URL(response.headers.get("location"), origin).pathname, "/login");
    assert.match(response.headers.get("cache-control"), /no-store/);
  }
  assert.equal((await get("/book")).status, 200);
  const manifest = JSON.parse(await readFile(".next/server/app/book/page/server-reference-manifest.json", "utf8"));
  const form = new FormData();
  const start = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
  const end = new Date(Date.now() + 172800000).toISOString().slice(0, 16);
  for (const [key, value] of Object.entries({
    name: "Test Guest", phone: "+60123456789", parkingType: "covered", spaces: "1",
    start, end, plate: "ABC123", model: "Myvi", departure: "no", return: "no",
    submissionKey: "00000000-0000-4000-8000-000000000099", language: "ms", paymentStatus: "paid",
  })) form.set(key, value);

  async function bookingAction(name) {
    const [action] = Object.entries(manifest.node).find(([, item]) => item.exportedName === name);
    return fetch(origin + "/book", {
      method: "POST", redirect: "manual", body: await encodeReply([form]),
      headers: { Origin: origin, "Next-Action": action, Accept: "text/x-component" },
    });
  }

  form.set("website", "spam");
  assert.match(await (await bookingAction("reviewBooking")).text(), /"error":"invalid"/);
  form.delete("website");
  assert.match(await (await bookingAction("reviewBooking")).text(), /"available":true/);
  assert.equal(bookingRequests[0].p_spaces, 1);
  assert.match(await (await bookingAction("submitBooking")).text(), /"error":"terms"/);
  assert.equal(bookingRequests.length, 1);
  form.set("accept", "on");
  const submitted = await bookingAction("submitBooking");
  assert.match(submitted.headers.get("x-action-redirect"), /\/book\/confirmation/);
  assert.equal(bookingRequests[1].p_data.phone, "+60123456789");
  assert.equal(Object.hasOwn(bookingRequests[1].p_data, "paymentStatus"), false);
  const cookie = submitted.headers.getSetCookie().find(value => value.startsWith("amanvilla-booking-receipt="));
  const receipt = await fetch(origin + "/book/confirmation", { headers: { cookie: cookie.split(";")[0] } });
  assert.match(receipt.headers.get("cache-control"), /private.*no-store/);
  assert.match(await receipt.text(), /Menunggu Semakan.*AV-2611-001234/s);
  const otherVisitor = await get("/book/confirmation?reference=AV-2611-001234");
  assert.doesNotMatch(await otherVisitor.text(), /<strong[^>]*>AV-2611-001234<\/strong>/);

  const login = await get("/login");
  assert.equal(login.headers.get("referrer-policy"), "strict-origin");
  const loginHtml = await login.text();
  const fields = [...loginHtml.matchAll(/<input type="hidden" name="(\$ACTION_[^"]+)"(?: value="([^"]*)")?[^>]*>/g)];
  assert.ok(fields.length > 0, "Expected native Server Action form fields");

  function submitLogin(requestOrigin) {
    const form = new FormData();
    for (const [, name, value] of fields) {
      form.append(name, (value ?? "").replaceAll("&quot;", '"'));
    }
    form.append("email", "admin@example.test");
    form.append("password", "fixture-password");
    return fetch(origin + "/login", {
      method: "POST", body: form, headers: { Origin: requestOrigin }, redirect: "manual",
    });
  }

  assert.equal((await submitLogin("null")).status, 500);
  assert.equal(loginRequests, 0);
  const signedIn = await submitLogin(origin);
  assert.equal(signedIn.status, 303, (await signedIn.text()).slice(0, 300));
  assert.equal(new URL(signedIn.headers.get("location"), origin).pathname, "/admin");
  assert.match(signedIn.headers.get("set-cookie"), /sb-127-auth-token=/);
  assert.equal(loginRequests, 1);

  const anonymous = await get("/api/driver/jobs");
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get("cache-control"), /no-store/);
  assert.equal((await get("/api/driver/jobs", "admin")).status, 403);

  const driverApi = await get("/api/driver/jobs", "driver");
  assert.equal(driverApi.status, 200);
  assert.match(driverApi.headers.get("cache-control"), /private.*no-store/);
  assert.equal((await driverApi.json()).jobs[0].id, "assigned");

  jobsAvailable = false;
  const unavailable = await get("/api/driver/jobs", "driver");
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: "Could not load the driver schedule." });
  const dashboard = await get("/driver", "driver");
  const dashboardHtml = await dashboard.text();
  assert.match(dashboardHtml, /The schedule could not be loaded/);
  assert.doesNotMatch(dashboardHtml, /No assigned trips in this view|Missing fixture RPC/);
  jobsAvailable = true;
  const portalHtml = await (await get("/driver", "driver")).text();
  for (const value of ["Driver portal", "Next 7 days", "Mark On the Way", "Partner Driver Fixture", "https://wa.me/60123456789", "Report a problem or delay"]) {
    assert.ok(portalHtml.includes(value), "Driver portal is missing: " + value);
  }

  for (const [path, role, destination, protectedText] of [
    ["/admin/payments", "driver", "/driver", "Review the MYR transaction ledger"],
    ["/driver", "admin", "/admin", "Private rider"],
  ]) {
    const response = await get(path, role);
    const body = await response.text();
    const redirect = response.headers.get("location") ?? body;
    assert.ok(redirect.includes(destination), `Expected ${path} to send ${role} to ${destination}`);
    assert.ok(!body.includes(protectedText));
    assert.match(response.headers.get("cache-control"), /no-store/);
  }

  const admin = await get("/admin/payments", "admin");
  assert.equal(admin.status, 200);
  assert.match(admin.headers.get("cache-control"), /private.*no-store/);
  assert.match(await admin.text(), /Review the MYR transaction ledger.*RM 20\.30/s);

  const bookings = await get("/admin/bookings?sort=checkin", "admin");
  assert.equal(bookings.status, 200);
  assert.match(bookings.headers.get("cache-control"), /private.*no-store/);
  const listHtml = await bookings.text();
  assert.match(listHtml, /Admin-only booking fixture/);
  assert.match(listHtml, /page=2/);
  const booking = await get("/admin/bookings/" + managedBooking, "admin");
  const bookingHtml = await booking.text();
  assert.match(bookingHtml, /Edit booking details/);
  assert.match(bookingHtml, /Activity history/);
  assert.match(bookingHtml, /Partially Paid/);
  assert.match(bookingHtml, /Payment verifier fixture/);
  const adminDashboardHtml = await (await get("/admin", "admin")).text();
  assert.match(adminDashboardHtml, /Outstanding balances.*RM 64\.70/s);
  assert.match(adminDashboardHtml, /Operations dashboard/);
  assert.doesNotMatch(adminDashboardHtml, /Example booking activity|Operations preview/);
  const operationsPath = "/admin?period=custom&from=2033-01-03&to=2033-01-06&driverStart=22%3A00&driverEnd=01%3A00&job=" + dispatchTrip.id;
  const operations = await get(operationsPath, "admin");
  assert.match(operations.headers.get("cache-control"), /private.*no-store/);
  const operationsHtml = await operations.text();
  for (const text of ["Weekly Operations Planner", "Weekly driver timeline", "Planner airport fixture", "Quick assignment", "Quick assign", "Check availability and recommend vehicles"]) {
    assert.ok(operationsHtml.includes(text), "Operations dashboard is missing: " + text);
  }
  assert.deepEqual(operationsRequests.at(-1), { p_from: "2033-01-03", p_to: "2033-01-06", p_week: "2033-01-03", p_day: "2033-01-03", p_driver_start: "22:00", p_driver_end: "01:00" });
  assert.doesNotMatch(await (await get(operationsPath, "driver")).text(), /Planner airport fixture/);
  assert.match(await (await get("/admin/bookings/new", "admin")).text(), /Create pending booking/);
  const driverBooking = await get("/admin/bookings/" + managedBooking, "driver");
  assert.doesNotMatch(await driverBooking.text(), /Admin-only booking fixture/);

  const references = JSON.parse(await readFile(".next/server/server-reference-manifest.json", "utf8"));
  const [driverAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "saveTripUpdate");
  const progressForm = new FormData();
  progressForm.set("operation", "progress");
  progressForm.set("progress", "on_the_way");
  async function submitTripUpdate(role, form) {
    return (await fetch(origin + "/driver", { method: "POST", redirect: "manual", body: await encodeReply([driverTrip.assignment_id, form]),
      headers: { Origin: origin, "Next-Action": driverAction, Accept: "text/x-component", cookie: sessionCookie(role) },
    })).text();
  }
  assert.match(await submitTripUpdate("admin", progressForm), /This assignment is unavailable/);
  assert.deepEqual(driverUpdates, []);
  assert.match(await submitTripUpdate("driver", progressForm), /Trip progress updated/);
  assert.equal((await (await get("/api/driver/jobs", "driver")).json()).jobs[0].progress, "on_the_way");
  const reportForm = new FormData();
  reportForm.set("operation", "issue");
  reportForm.set("kind", "delay");
  reportForm.set("description", "  Traffic at the terminal  ");
  assert.match(await submitTripUpdate("driver", reportForm), /Issue sent to dispatch/);
  assert.deepEqual(driverUpdates, [
    { p_assignment: driverTrip.assignment_id, p_progress: "on_the_way" },
    { p_assignment: driverTrip.assignment_id, p_kind: "delay", p_description: "Traffic at the terminal" },
  ]);
  const [paymentActionId] = Object.entries(references.node).find(([, record]) => record.exportedName === "managePayment");
  const paymentForm = new FormData();
  for (const [key, value] of Object.entries({ operation: "record", entryId: paymentRecord.id, kind: "deposit",
    method: "cash", date: "2026-01-01", amount: "20.300", verified_by: "spoofed" })) paymentForm.set(key, value);
  async function submitPayment(role) {
    return fetch(origin + "/admin/bookings/" + managedBooking, {
      method: "POST", redirect: "manual", body: await encodeReply([managedBooking, { ok: false, message: "" }, paymentForm]),
      headers: { Origin: origin, "Next-Action": paymentActionId, Accept: "text/x-component", cookie: sessionCookie(role) },
    });
  }
  assert.match(await (await submitPayment("admin")).text(), /Check the amount/);
  paymentForm.set("amount", "20.30");
  assert.match(await (await submitPayment("driver")).text(), /Active admin access is required/);
  assert.equal(paymentRequests.length, 0);
  assert.match(await (await submitPayment("admin")).text(), /Entry recorded and awaiting verification/);
  assert.deepEqual(paymentRequests, [{ p_booking: managedBooking, p_id: paymentRecord.id, p_kind: "deposit", p_amount: "20.30",
    p_method: "cash", p_date: "2026-01-01", p_reference: null, p_remarks: null }]);

  const parking = await get("/admin/parking?month=2026-11&day=2026-11-24", "admin");
  assert.equal(parking.status, 200);
  assert.match(parking.headers.get("cache-control"), /private.*no-store/);
  const parkingHtml = await parking.text();
  assert.match(parkingHtml, /High occupancy/);
  assert.match(parkingHtml, /Peak pending demand/);
  assert.match(parkingHtml, new RegExp("/admin/bookings/" + managedBooking));
  const driverParking = await get("/admin/parking?month=2026-11&day=2026-11-24", "driver");
  assert.doesNotMatch(await driverParking.text(), /Peak pending demand/);

  assert.match(await (await get("/admin/drivers", "admin")).text(), /Roster fixture/);
  const driverDetailPath = "/admin/drivers/" + fleetDriver.id + "?start=2033-01-03T08%3A00&end=2033-01-03T13%3A00";
  const driverDetail = await get(driverDetailPath, "admin");
  assert.match(driverDetail.headers.get("cache-control"), /private.*no-store/);
  const driverDetailHtml = await driverDetail.text();
  for (const text of ["Roster fixture", "Send secure invitation", "Available for the complete interval"]) {
    assert.ok(driverDetailHtml.includes(text), "Driver detail is missing: " + text);
  }
  assert.doesNotMatch(await (await get(driverDetailPath, "driver")).text(), /Roster fixture/);
  const fleet = await get("/admin/vehicles?vehicle=" + fleetVehicle.id, "admin");
  assert.match(await fleet.text(), /Fleet fixture.*Maintenance and unavailability/s);

  const dispatchPath = "/admin/dispatch?view=week&from=2033-01-03&job=" + dispatchTrip.id;
  const dispatch = await get(dispatchPath, "admin");
  assert.match(dispatch.headers.get("cache-control"), /private.*no-store/);
  const dispatchHtml = await dispatch.text();
  for (const text of ["Shuttle dispatch", "Dispatch customer fixture", "Check availability and recommend vehicles", "MH 200"]) {
    assert.ok(dispatchHtml.includes(text), "Dispatch detail is missing: " + text);
  }
  assert.doesNotMatch(await (await get(dispatchPath, "driver")).text(), /Dispatch customer fixture/);

  async function sendDispatchAction(name, args, role, requestPath = dispatchPath) {
    const [action] = Object.entries(references.node).find(([, record]) => record.exportedName === name);
    return (await fetch(origin + requestPath, {
      method: "POST", redirect: "manual", body: await encodeReply(args),
      headers: { Origin: origin, "Next-Action": action, Accept: "text/x-component", cookie: sessionCookie(role) },
    })).text();
  }
  assert.match(await sendDispatchAction("checkDispatch", [dispatchTrip.id, "2033-01-03T23:00", "2033-01-04T01:00"], "admin"), /"choices":\[\{"id":"00000000-0000-4000-8000-000000000442"/);
  const dispatchForm = new FormData();
  for (const [key, value] of Object.entries({ start: "2033-01-03T23:00", end: "2033-01-04T01:00", driverId: fleetDriver.id,
    vehicleId: fleetVehicle.id })) dispatchForm.set(key, value);
  const dispatchArgs = [dispatchTrip.id, dispatchTrip.version, dispatchForm];
  assert.match(await sendDispatchAction("saveDispatch", dispatchArgs, "driver"), /Active admin access is required/);
  assert.equal(dispatchRequests.length, 0);
  assert.match(await sendDispatchAction("saveDispatch", dispatchArgs, "admin"), /Dispatch saved/);
  assert.deepEqual(dispatchRequests[0].p_pairs, [{ driver_id: fleetDriver.id, vehicle_id: fleetVehicle.id }]);
  assert.equal(dispatchRequests[0].p_end, "2033-01-03T17:00:00.000Z");
  assert.match(await sendDispatchAction("saveDispatch", dispatchArgs, "admin", operationsPath), /Dispatch saved/);
  assert.deepEqual(dispatchRequests[1], dispatchRequests[0]);
});
