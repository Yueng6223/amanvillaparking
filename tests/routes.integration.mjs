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
const routeFixture = {
  id: "00000000-0000-4000-8000-000000000450", origin: "fixture-origin", destination: "fixture-destination",
  estimated_duration_minutes: 25, buffer_minutes: 10, is_active: true,
};
const driverTrip = { id: "assigned", assignment_id: "00000000-0000-4000-8000-000000000560", state: "active", progress: "assigned",
  scheduled_pickup_at: "2033-01-03T23:00:00+08:00", expected_end_at: "2033-01-04T02:00:00+08:00",
  pickup_location: "Driver portal lobby", destination: "KLIA Terminal 2", customer_name: "Private rider", customer_phone: "+60123456789",
  passengers: 3, suitcases: 2, flight: "MH 123", vehicle_name: fleetVehicle.name, vehicle_plate: fleetVehicle.registration_number,
  other_drivers: ["Partner Driver Fixture"] };
const dispatchTrip = {
  id: "00000000-0000-4000-8000-000000000550", version: "2026-11-22T02:00:00Z", kind: "departure", status: "draft",
  booking_id: managedBooking, reference: managedRecord.reference, customer: "Dispatch customer fixture", pickup_location: "Lobby", destination: "KLIA Terminal 2",
  dispatch_start: "2033-01-03T15:00:00Z", dispatch_end: "2033-01-03T17:00:00Z",
  requested_pickup_at: "2033-01-03T15:00:00Z",
  passengers: 4, suitcases: 2, flight: "MH 200", assignment_count: 0, pair_count: 0, seats: 0, luggage: 0, editable: true, pairs: [],
};
const assignedPair = {
  id: "00000000-0000-4000-8000-000000000553",
  driver_id: fleetDriver.id, driver_name: fleetDriver.full_name, vehicle_id: fleetVehicle.id,
  vehicle_name: fleetVehicle.name, plate: fleetVehicle.registration_number, driver_issue: null, vehicle_issue: null,
};
const upcomingDispatchTrip = {
  ...dispatchTrip, id: "00000000-0000-4000-8000-000000000551", pickup_location: "Upcoming pickup fixture",
  status: "scheduled", assignment_count: 1, fully_staffed: true, pairs: [{ ...assignedPair, id: "00000000-0000-4000-8000-000000000552" }],
};
const delayedDispatchTrip = {
  ...upcomingDispatchTrip, id: "00000000-0000-4000-8000-000000000554", pickup_location: "Delayed pickup fixture", pairs: [assignedPair],
};
const unconfiguredDispatchTrip = {
  ...dispatchTrip, id: "00000000-0000-4000-8000-000000000555",
  requested_pickup_at: dispatchTrip.dispatch_start, dispatch_start: null, dispatch_end: null,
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
  const adminBookingRequests = [];
  const paymentRequests = [];
  const dispatchRequests = [];
  const routeUpdates = [];
  const boardRequests = [];
  const dispatchResourceRequests = [];
  const operationsRequests = [];
  const parkingRequests = [];
  const quote = { type: "covered", days: 2, spaces: 1, currency: "MYR", daily: "10.05", parking: "20.10",
    discountId: null, minDays: null, maxDays: null, percentage: "0", discount: "0.00",
    departure: null, returning: null, total: "20.10" };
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
    } else if (request.url === "/rest/v1/rpc/preview_booking_quote") {
      response.end(JSON.stringify({ quote, available: true }));
    } else if (request.url === "/rest/v1/rpc/booking_calendar") {
      response.end(JSON.stringify([{ day: "2033-01-01", remaining: 97, percent: 3, closed: false }]));
    } else if (request.url.startsWith("/rest/v1/shuttle_routes?") && request.headers.apikey === "sb_secret_booking_test") {
      response.end(JSON.stringify([{ ...routeFixture,
        origin: { id: routeFixture.origin, name: "AmanVilla Parking", is_airport: false },
        destination: { id: routeFixture.destination, name: "KLIA T2", is_airport: true },
      }]));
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
    } else if (request.url.startsWith("/rest/v1/shuttle_locations?") && role === "admin") {
      response.end(JSON.stringify([{ id: routeFixture.origin, name: "Route origin fixture" },
        { id: routeFixture.destination, name: "Route destination fixture" }]));
    } else if (request.url.startsWith("/rest/v1/shuttle_routes?") && role === "admin") {
      if (request.method === "PATCH") {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        routeUpdates.push(JSON.parse(Buffer.concat(chunks).toString()));
        response.end(JSON.stringify({ id: routeFixture.id }));
      } else response.end(JSON.stringify([routeFixture]));
    } else if (request.url === "/rest/v1/rpc/admin_resource_detail" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { p_kind: kind } = JSON.parse(Buffer.concat(chunks).toString());
      response.end(JSON.stringify({ resource: kind === "driver" ? fleetDriver : fleetVehicle, shifts: [], blocks: [], upcoming: [], history: [] }));
    } else if (request.url === "/rest/v1/rpc/admin_dispatch_resources" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      dispatchResourceRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end(JSON.stringify({ drivers: [{ id: fleetDriver.id, name: fleetDriver.full_name, issue: null },
        { id: "00000000-0000-4000-8000-000000000443", name: "Off-shift driver fixture", issue: "working_hours" }],
        vehicles: [{ id: fleetVehicle.id, name: fleetVehicle.name, passenger_capacity: 8, large_suitcase_capacity: 4, issue: null }] }));
    } else if (request.url === "/rest/v1/rpc/admin_dispatch_board" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      boardRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end(JSON.stringify({ total: 3, jobs: [upcomingDispatchTrip, dispatchTrip, delayedDispatchTrip] }));
    } else if (request.url.startsWith("/rest/v1/shuttle_issues?") && role === "admin") {
      response.end(JSON.stringify([{ assignment_id: assignedPair.id, kind: "delay",
        description: "Driver reported congestion at pickup", created_at: "2033-01-03T15:00:00Z" }]));
    } else if (request.url === "/rest/v1/rpc/admin_dispatch_job" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { p_job: id } = JSON.parse(Buffer.concat(chunks).toString());
      response.end(JSON.stringify(id === unconfiguredDispatchTrip.id ? unconfiguredDispatchTrip : dispatchTrip));
    } else if (request.url === "/rest/v1/rpc/admin_save_dispatch" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      dispatchRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end("null");
    } else if (request.url === "/rest/v1/rpc/admin_list_bookings" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { p_page: page } = JSON.parse(Buffer.concat(chunks).toString());
      const rows = page === 1 ? Array.from({ length: 25 }, (_, index) => index === 0 ? managedRecord : {
        ...managedRecord, id: "fixture-" + index, reference: "AV-TEST-" + index,
      }) : [{
        ...managedRecord, id: "fixture-25", reference: "AV-TEST-25", customer_name: '=1+1, "CSV fixture"',
      }];
      response.end(JSON.stringify({ total: 26, rows }));
    } else if (request.url === "/rest/v1/rpc/admin_booking_detail" && role === "admin") {
      response.end(JSON.stringify({ booking: managedRecord, staffing: "none", vehicles: [], jobs: [], history: [] }));
    } else if (request.url === "/rest/v1/rpc/admin_save_booking" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      adminBookingRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end(JSON.stringify(managedBooking));
    } else if (request.url === "/rest/v1/rpc/admin_booking_payments" && role === "admin") {
      response.end(JSON.stringify({ total: "85.00", received: "20.30", refunded: "0.00", net: "20.30", balance: "64.70", credit: "0.00",
        state: "partially_paid", records: [paymentRecord] }));
    } else if (request.url === "/rest/v1/rpc/admin_list_payments" && role === "admin") {
      response.end(JSON.stringify({ total: 1, records: [paymentRecord] }));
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
          scheduled_drivers: 2, assignments: 2, parking: [] }],
        daily_count: 1, daily: [{ kind: "shuttle", id: dispatchTrip.id, reference: dispatchTrip.reference,
          detail: "Planner airport fixture", at: "2033-01-03T12:00:00Z", editable: true, fully_staffed: false }],
        timeline: [fleetDriver.id, "00000000-0000-4000-8000-000000000443"].map((driver_id, index) => ({
          id: "timeline-" + index, job_id: dispatchTrip.id, driver_id, driver: "Driver " + index,
          starts: dispatchTrip.dispatch_start, ends: dispatchTrip.dispatch_end, driver_issue: null, vehicle_issue: null,
        })), high_demand: [],
      }));
    } else if (request.url === "/rest/v1/rpc/admin_record_payment" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      paymentRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end(JSON.stringify(paymentRecord.id));
    } else if (request.url.startsWith("/rest/v1/bookings?") && role === "admin") {
      const params = new URL(request.url, "http://localhost").searchParams;
      if (params.get("status") === "eq.confirmed") {
        response.end(JSON.stringify([
          { parking_start_at: "2026-11-24T02:00:00Z", parking_end_at: "2026-11-30T16:00:00Z" },
          { parking_start_at: "2026-11-23T02:00:00Z", parking_end_at: "2026-11-23T16:00:00Z" },
        ]));
      } else {
        response.end(JSON.stringify([{ id: managedBooking, booking_vehicles: [{ registration_number: "WXY1234" },
          { registration_number: "ABC5678" }] }]));
      }
    } else if (request.url === "/rest/v1/rpc/admin_parking_overview" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { p_month: month } = JSON.parse(Buffer.concat(chunks).toString());
      parkingRequests.push(month);
      const calendar = month === "2033-01-01"
        ? [{ day: "2033-01-31", parking_type: "covered", minimum_available: 16, fully_configured: true }]
        : month === "2033-02-01"
          ? [{ day: "2033-02-01", parking_type: "uncovered", minimum_available: 27, fully_configured: true }]
          : [{ day: "2026-11-24", parking_type: "covered", peak_occupied: 90, peak_pending: 5,
            minimum_available: 10, peak_percent: 90, minimum_capacity: 100, maximum_capacity: 100, fully_configured: true }];
      response.end(JSON.stringify({
        calendar,
        segments: [], rules: [], changes: [], bookings: [{ ...managedRecord, occupying: true, checks_in: true }],
      }));
    } else if (request.url === "/rest/v1/rpc/driver_portal_schedule" && role === "driver") {
      if (jobsAvailable) {
        response.end(JSON.stringify({ today: "2033-01-03", jobs: [{ ...driverTrip, progress: driverProgress,
          state: driverProgress === "completed" ? "completed" : driverTrip.state }] }));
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
  const publicBook = await get("/book");
  assert.equal(publicBook.status, 200);
  const bookingHtmlPublic = await publicBook.text();
  function assertParkingReservation(html) {
    assert.match(html, /Parking availability/);
    assert.match(html, /Select your check-in date/);
    assert.match(html, /Parking dates and times/);
    assert.match(html, /Billable parking days/);
    for (const name of ["startDate", "startTime", "endDate", "endTime"]) {
      assert.equal([...html.matchAll(new RegExp(`<(?:input|select)[^>]*name="${name}"`, "g"))].length, 1, name);
    }
  }
  assertParkingReservation(bookingHtmlPublic);
  assert.match(bookingHtmlPublic, /<dialog[^>]*aria-labelledby="booking-review-heading"/);
  assert.doesNotMatch(bookingHtmlPublic, /Availability is subject to staff confirmation/);
  const aggregate = await get("/api/book/availability?type=covered&month=2033-01");
  assert.equal(aggregate.headers.get("cache-control"), "no-store");
  assert.deepEqual(await aggregate.json(), [{ day: "2033-01-01", remaining: 97, percent: 3, closed: false }]);
  assert.match(bookingHtmlPublic, /<select[^>]*name="startTime"/);
  assert.match(bookingHtmlPublic, /<option value="10:30">10:30<\/option>/);
  assert.doesNotMatch(bookingHtmlPublic, /<option value="10:15">/);
  const manifest = JSON.parse(await readFile(".next/server/app/book/page/server-reference-manifest.json", "utf8"));
  const form = new FormData();
  const startDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const endDate = new Date(Date.now() + 172800000).toISOString().slice(0, 10);
  for (const [key, value] of Object.entries({
    name: "Test Guest", phone: "+60123456789", parkingType: "covered", spaces: "1",
    startDate, startTime: "09:00", endDate, endTime: "09:30", plate: "ABC123", model: "Myvi", departure: "no", return: "no",
    submissionKey: "00000000-0000-4000-8000-000000000099", language: "ms", paymentStatus: "paid",
  })) form.set(key, value);

  async function bookingAction(name) {
    const [action] = Object.entries(manifest.node).find(([, item]) => item.exportedName === name);
    return fetch(origin + "/book", {
      method: "POST", redirect: "manual", body: await encodeReply(name === "submitBooking" ? [form, quote] : [form]),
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
  for (const value of ["Driver portal", "Next 7 days", "Start trip", "Partner Driver Fixture", "https://wa.me/60123456789", "Report a problem or delay"]) {
    assert.ok(portalHtml.includes(value), "Driver portal is missing: " + value);
  }
  assert.match(portalHtml, /href="\/driver\?lang=ms"/);
  const malayPortal = await (await get("/driver?lang=ms", "driver")).text();
  assert.match(malayPortal, /<main[^>]*lang="ms"/);
  for (const value of ["Portal pemandu", "Hari ini", "Esok", "7 hari akan datang", "Mula perjalanan",
    "Log keluar", "Laporkan masalah atau kelewatan", "https://wa.me/60123456789"]) {
    assert.ok(malayPortal.includes(value), "Malay driver portal is missing: " + value);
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
  const exportPath = "/api/admin/bookings/export";
  assert.match(listHtml, /href="\/api\/admin\/bookings\/export"/);
  assert.equal((await get(exportPath)).status, 401);
  assert.equal((await get(exportPath, "driver")).status, 403);
  const exported = await get(exportPath + "?status=cancelled", "admin");
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get("cache-control"), /private.*no-store/);
  assert.match(exported.headers.get("content-type"), /text\/csv/);
  assert.match(exported.headers.get("content-disposition"), /attachment; filename="amanvilla-bookings-\d{4}-\d{2}-\d{2}\.csv"/);
  const csv = await exported.text();
  assert.equal(csv.trimEnd().split("\r\n").length, 27);
  assert.match(csv, /"Booking reference","Customer name","Phone"/);
  assert.ok(csv.includes('"AV-TEST-25","\'=1+1, ""CSV fixture"""'));
  const booking = await get("/admin/bookings/" + managedBooking, "admin");
  const bookingHtml = await booking.text();
  assert.match(bookingHtml, /Edit booking details/);
  assert.match(bookingHtml, /Activity history/);
  assert.match(bookingHtml, /Partially Paid/);
  assert.match(bookingHtml, /Payment verifier fixture/);
  const printPath = "/admin/bookings/" + managedBooking + "/print";
  assert.ok(bookingHtml.includes(printPath));
  assert.equal((await get(printPath)).status, 307);
  assert.doesNotMatch(await (await get(printPath, "driver")).text(), /Admin-only booking fixture/);
  const printable = await get(printPath, "admin");
  assert.match(printable.headers.get("cache-control"), /private.*no-store/);
  const printHtml = await printable.text();
  assert.match(printHtml, /Booking summary/);
  assert.match(printHtml, /Print \/ Save as PDF/);
  assert.match(printHtml, /Admin-only booking fixture/);
  assert.match(printHtml, /RM 64\.70/);
  assert.doesNotMatch(printHtml, /Activity history|Open navigation|Payment verifier fixture/);
  const adminDashboardHtml = await (await get("/admin", "admin")).text();
  for (const text of ["Operations dashboard", "Malaysia today", "Needs Attention", "Operations Planner",
    "Pending bookings", "Unassigned shuttle jobs", "Available parking spaces", "Pending payment verification", "Planner airport fixture"]) {
    assert.ok(adminDashboardHtml.includes(text), "Dashboard is missing: " + text);
  }
  assert.match(adminDashboardHtml, /<a[^>]*aria-current="page"[^>]*>Today<\/a>/);
  assert.match(adminDashboardHtml, /<a[^>]*class="[^"]*bg-teal-800[^"]*"[^>]*>Today<\/a>/);
  assert.match(adminDashboardHtml, /As of .* MYT/);
  for (const text of ["Next 7 Days", "Custom Range", "Unverified payment records across all dates"]) {
    assert.ok(adminDashboardHtml.includes(text));
  }
  assert.match(adminDashboardHtml, />covered<\/dt><dd[^>]*>3<\/dd>/);
  assert.match(adminDashboardHtml, />uncovered<\/dt><dd[^>]*>10<\/dd>/);
  assert.doesNotMatch(adminDashboardHtml, /Apply custom range|Outstanding balances|Driver availability window|Weekly driver timeline|Partially staffed shuttle jobs/);
  assert.equal(operationsRequests.at(-1).p_from, operationsRequests.at(-1).p_day);
  assert.equal(operationsRequests.at(-1).p_from, operationsRequests.at(-1).p_to);
  const operationsPath = "/admin?view=week&date=2033-01-06";
  const operations = await get(operationsPath, "admin");
  assert.match(operations.headers.get("cache-control"), /private.*no-store/);
  const operationsHtml = await operations.text();
  assert.match(operationsHtml, /Back to Today/);
  assert.doesNotMatch(operationsHtml, /Fewest spaces available during each day|>All dates<|>Selected day</);
  assert.match(operationsHtml, /href="\/admin\?date=2033-01-03"/);
  assert.doesNotMatch(operationsHtml, /As of .* MYT|Weekly driver timeline/);
  assert.deepEqual(operationsRequests.at(-1), { p_from: "2033-01-03", p_to: "2033-01-09", p_week: "2033-01-03", p_day: "2033-01-06", p_driver_start: null, p_driver_end: null });
  const custom = await (await get("/admin?view=custom&from=2033-01-31&to=2033-02-02", "admin")).text();
  assert.deepEqual(parkingRequests.slice(-2).sort(), ["2033-01-01", "2033-02-01"]);
  assert.match(custom, /day=2033-01-31[^>]*>.*?<td[^>]*>16<\/td>/s);
  assert.match(custom, /day=2033-02-01[^>]*>.*?<td[^>]*>27<\/td>/s);
  const selectedDay = await (await get("/admin?date=2033-01-04", "admin")).text();
  assert.match(selectedDay, /Planner airport fixture/);
  assert.equal(operationsRequests.at(-1).p_day, "2033-01-04");
  assert.doesNotMatch(await (await get(operationsPath, "driver")).text(), /Planner airport fixture/);
  const newBooking = await (await get("/admin/bookings/new", "admin")).text();
  assertParkingReservation(newBooking);
  assert.match(newBooking, />Review<\/button>/);
  assert.match(newBooking, /<select[^>]*name="spaces"/);
  assert.doesNotMatch(newBooking, /name="(?:departure|return)\.(?:scheduled|expectedEnd)"/);
  const driverBooking = await get("/admin/bookings/" + managedBooking, "driver");
  assert.doesNotMatch(await driverBooking.text(), /Admin-only booking fixture/);

  const references = JSON.parse(await readFile(".next/server/server-reference-manifest.json", "utf8"));
  const [adminBookingAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "saveBooking");
  const adminBookingForm = new FormData();
  for (const [key, value] of Object.entries({
    type: "covered", start: "2033-01-03T08:00", end: "2033-01-04T08:00", name: "Two car booking",
    phone: "+60123456789", spaces: "2", plate: "ABC123", model: "Myvi",
  })) adminBookingForm.set(key, value);
  const postAdminBooking = async () => fetch(origin + "/admin/bookings/new", {
    method: "POST", redirect: "manual", body: await encodeReply([null, null, "", adminBookingForm]),
    headers: { Origin: origin, "Next-Action": adminBookingAction, Accept: "text/x-component", cookie: sessionCookie("admin") },
  });
  assert.match(await (await postAdminBooking()).text(), /Enter one vehicle for each selected parking space/);
  assert.deepEqual(adminBookingRequests, []);
  adminBookingForm.append("plate", "XYZ456");
  adminBookingForm.append("model", "Vios");
  const [reviewAdminAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "reviewAdminBooking");
  for (const [key, value] of Object.entries({
    "departure.enabled": "on", "departure.origin": "KLIA T1", "departure.destination": "KLIA T2",
    "departure.requested": "2033-01-03T08:00", "departure.passengers": "1", "departure.suitcases": "0",
  })) adminBookingForm.set(key, value);
  const postAdminReview = async role => fetch(origin + "/admin/bookings/new", {
    method: "POST", redirect: "manual", body: await encodeReply([adminBookingForm]),
    headers: { Origin: origin, "Next-Action": reviewAdminAction, Accept: "text/x-component", cookie: sessionCookie(role) },
  });
  assert.match(await (await postAdminReview("driver")).text(), /Active admin access is required/);
  assert.match(await (await postAdminReview("admin")).text(), /"total":"20.10"/);
  adminBookingForm.set("reviewedQuote", JSON.stringify(quote));
  assert.match((await postAdminBooking()).headers.get("x-action-redirect"), /\/admin\/bookings\//);
  assert.deepEqual(adminBookingRequests[0].p_data.vehicles, [
    { id: null, plate: "ABC123", model: "Myvi" }, { id: null, plate: "XYZ456", model: "Vios" },
  ]);
  const [driverAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "saveTripUpdate");
  assert.equal(adminBookingRequests[0].p_data.departure.origin, "AmanVilla Parking");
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
  assert.match(await (await get("/driver", "driver")).text(), /End trip/);
  const reportForm = new FormData();
  reportForm.set("operation", "issue");
  reportForm.set("kind", "delay");
  reportForm.set("description", "  Traffic at the terminal  ");
  reportForm.set("language", "ms");
  assert.match(await submitTripUpdate("driver", reportForm), /Laporan dihantar kepada penyelaras/);
  progressForm.set("progress", "completed");
  assert.match(await submitTripUpdate("driver", progressForm), /Trip progress updated/);
  assert.doesNotMatch(await (await get("/driver", "driver")).text(), /Start trip|End trip/);
  assert.deepEqual(driverUpdates, [
    { p_assignment: driverTrip.assignment_id, p_progress: "on_the_way" },
    { p_assignment: driverTrip.assignment_id, p_kind: "delay", p_description: "Traffic at the terminal" },
    { p_assignment: driverTrip.assignment_id, p_progress: "completed" },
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
  assert.doesNotMatch(parkingHtml, /Peak pending demand|occupancy by time|Calendar months/);
  assert.match(parkingHtml, /<a[^>]*bg-red-50[^>]*>/);
  assert.match(parkingHtml, /Change Capacity/);
  assert.match(parkingHtml, /<dialog[^>]*>.*Capacity history and scheduled changes.*<\/dialog>/s);
  assert.match(parkingHtml, /Number Plate/);
  assert.match(parkingHtml, /ABC5678, WXY1234/);
  assert.match(parkingHtml, /aria-label="[^"]*1 scheduled check-ins, 1 scheduled check-outs"/);
  assert.match(parkingHtml, /Upcoming high-demand dates/);
  assert.match(parkingHtml, new RegExp("/admin/bookings/" + managedBooking));
  const driverParking = await get("/admin/parking?month=2026-11&day=2026-11-24", "driver");
  assert.doesNotMatch(await driverParking.text(), /Number Plate|WXY1234/);

  assert.match(await (await get("/admin/drivers", "admin")).text(), /Roster fixture/);
  const driverDetailPath = "/admin/drivers/" + fleetDriver.id + "?startDate=2033-01-03&startTime=08%3A00&endDate=2033-01-03&endTime=13%3A00";
  const driverDetail = await get(driverDetailPath, "admin");
  assert.match(driverDetail.headers.get("cache-control"), /private.*no-store/);
  const driverDetailHtml = await driverDetail.text();
  for (const text of ["Roster fixture", "Send secure invitation", "Available for the complete interval"]) {
    assert.ok(driverDetailHtml.includes(text), "Driver detail is missing: " + text);
  }
  assert.doesNotMatch(await (await get(driverDetailPath, "driver")).text(), /Roster fixture/);
  const fleet = await get("/admin/vehicles?vehicle=" + fleetVehicle.id, "admin");
  assert.match(await fleet.text(), /Fleet fixture.*Maintenance and unavailability/s);

  const dispatchPath = "/admin/dispatch?view=week&from=2033-01-03&driverStart=22%3A00&driverEnd=01%3A00&job=" + dispatchTrip.id;
  const defaultDispatch = await (await get("/admin/dispatch", "admin")).text();
  assert.match(defaultDispatch, /<a[^>]*aria-current="page"[^>]*>Today<\/a>/);
  assert.match(defaultDispatch, /Tomorrow/);
  assert.doesNotMatch(defaultDispatch, /Previous day|Next day|Apply filter|Advanced date range/);
  assert.equal(boardRequests.at(-1).p_from, boardRequests.at(-1).p_to);
  const dispatch = await get(dispatchPath, "admin");
  assert.match(dispatch.headers.get("cache-control"), /private.*no-store/);
  const dispatchHtml = await dispatch.text();
  for (const text of ["Shuttle dispatch", "Dispatch customer fixture", "Refresh availability", "MH 200",
    "Week overview", "Assign Driver", "Custom Range", "Upcoming trips", "Week", "Trips requiring action"]) {
    assert.ok(dispatchHtml.includes(text), "Dispatch detail is missing: " + text);
  }
  assert.doesNotMatch(dispatchHtml, /Driver availability window|name="driverStart"|name="driverEnd"/);
  assert.match(dispatchHtml, /<optgroup label="Available">.*?<optgroup label="Unavailable">.*?Outside working hours/s);
  assert.match(dispatchHtml, /Driver reported congestion at pickup/);
  assert.match(dispatchHtml, /<time[^>]*><span[^>]*>3 Jan 2033<\/span><span[^>]*>11:00\s*pm<\/span><\/time>/);
  const selectedTripPosition = dispatchHtml.indexOf('id="trip-' + dispatchTrip.id + '"');
  assert.ok(selectedTripPosition > dispatchHtml.indexOf('id="dispatch-attention"'));
  const editorPosition = dispatchHtml.indexOf('id="dispatch-editor"');
  assert.ok(editorPosition > selectedTripPosition && editorPosition < dispatchHtml.indexOf('id="dispatch-upcoming"'));
  assert.ok(dispatchHtml.indexOf("Delayed pickup fixture") < dispatchHtml.indexOf("Upcoming pickup fixture"));
  assert.match(dispatchHtml, /Driver Schedule/);
  assert.match(dispatchHtml, /1(?:\s|<!-- -->)+trip pending/);
  assert.match(dispatchHtml, /1(?:\s|<!-- -->)+trip assigned/);
  assert.match(dispatchHtml, /Weekly driver timeline/);
  assert.deepEqual(operationsRequests.at(-1), { p_from: "2033-01-03", p_to: "2033-01-09", p_week: "2033-01-03", p_day: "2033-01-03", p_driver_start: null, p_driver_end: null });
  assert.equal(dispatchResourceRequests.at(-1).p_start, dispatchTrip.dispatch_start);
  assert.equal(dispatchResourceRequests.at(-1).p_end, dispatchTrip.dispatch_end);
  assert.doesNotMatch(await (await get(dispatchPath, "driver")).text(), /Dispatch customer fixture/);
  const beforeUnconfigured = dispatchResourceRequests.length;
  const missingDuration = await (await get("/admin/dispatch?view=range&from=2033-01-03&to=2033-01-04&job=" + unconfiguredDispatchTrip.id, "admin")).text();
  assert.match(missingDuration, /A route duration is missing for this trip/);
  assert.equal(dispatchResourceRequests.length, beforeUnconfigured);
  assert.deepEqual(boardRequests.at(-1), { p_from: "2033-01-03", p_to: "2033-01-04", p_filter: null, p_page: 1 });

  async function sendDispatchAction(name, args, role, requestPath = dispatchPath) {
    const [action] = Object.entries(references.node).find(([, record]) => record.exportedName === name);
    return (await fetch(origin + requestPath, {
      method: "POST", redirect: "manual", body: await encodeReply(args),
      headers: { Origin: origin, "Next-Action": action, Accept: "text/x-component", cookie: sessionCookie(role) },
    })).text();
  }
  assert.match(await sendDispatchAction("checkDispatch", [dispatchTrip.id, dispatchTrip.version], "admin"), /"choices":\[\{"id":"00000000-0000-4000-8000-000000000442"/);
  assert.doesNotMatch(dispatchHtml, /name="(?:start|end)"/);
  assert.equal(dispatchResourceRequests.at(-1).p_start, dispatchTrip.dispatch_start);
  assert.equal(dispatchResourceRequests.at(-1).p_end, dispatchTrip.dispatch_end);
  const dispatchForm = new FormData();
  for (const [key, value] of Object.entries({ start: "2033-01-03T23:00", end: "2033-01-04T01:00", driverId: fleetDriver.id,
    vehicleId: fleetVehicle.id })) dispatchForm.set(key, value);
  const dispatchArgs = [dispatchTrip.id, dispatchTrip.version, dispatchForm];
  assert.match(await sendDispatchAction("saveDispatch", dispatchArgs, "driver"), /Active admin access is required/);
  assert.equal(dispatchRequests.length, 0);
  assert.match(await sendDispatchAction("saveDispatch", dispatchArgs, "admin"), /Dispatch saved/);
  assert.deepEqual(dispatchRequests[0].p_pairs, [{ driver_id: fleetDriver.id, vehicle_id: fleetVehicle.id }]);
  assert.equal("p_start" in dispatchRequests[0], false);
  assert.equal("p_end" in dispatchRequests[0], false);
  const savedDispatch = await (await get("/admin/dispatch?view=week&from=2033-01-03&notice=assignment-saved", "admin")).text();
  assert.match(savedDispatch, /role="status"[^>]*>.*?Assignment saved/s);
  assert.doesNotMatch(savedDispatch, /id="dispatch-editor"/);

  const routesPage = await (await get("/admin/routes", "admin")).text();
  const routeRow = routesPage.match(/<li[^>]*>(?:(?!<li[ >]).)*Route origin fixture(?:(?!<li[ >]).)*?<\/li>/s);
  assert.ok(routeRow, "Saved route row is missing");
  assert.match(routeRow[0], /Duration.*25.*Buffer.*10/s);
  assert.match(routeRow[0], /Fare not set/);
  assert.match(routeRow[0], /aria-label="Active: Route origin fixture to Route destination fixture"/);
  assert.match(routeRow[0], /aria-expanded="false"/);
  assert.doesNotMatch(routeRow[0], /name="(?:duration|buffer|fare)"/);
  const editTiming = new FormData();
  editTiming.set("duration", "40");
  editTiming.set("buffer", "5");
  editTiming.set("fare", "32.50");
  async function sendRouteAction(name, input) {
    const [action] = Object.entries(references.node).find(([, record]) => record.exportedName === name);
    return (await fetch(origin + "/admin/routes", {
      method: "POST", body: await encodeReply([routeFixture.id, input]),
      headers: { Origin: origin, "Next-Action": action, Accept: "text/x-component", cookie: sessionCookie("admin") },
    })).text();
  }
  assert.match(await sendRouteAction("saveRouteSettings", editTiming), /Changes saved/);
  assert.match(await sendRouteAction("setRouteActive", false), /Changes saved/);
  assert.deepEqual(routeUpdates, [{ estimated_duration_minutes: 40, buffer_minutes: 5, fare_myr: "32.50" }, { is_active: false }]);
});
