import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { encodeReply } from "next/dist/compiled/react-server-dom-turbopack/client.node.js";
import { extractText, getDocumentProxy } from "unpdf";

const profiles = {
  admin: { role: "admin", is_active: true },
  driver: { role: "driver", is_active: true },
  invitee: { role: "admin", is_active: true },
  former: { role: "admin", is_active: false },
};

const managedBooking = "126597e9-7a4e-47d7-9dc1-d50aa57f9fa0";
const managedRecord = {
  id: managedBooking, reference: "AVP-001234", legacy_booking_id: "AVP-1234", customer_name: "Admin-only booking fixture",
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
  id: "00000000-0000-4000-8000-000000000450",
  origin: "00000000-0000-4000-8000-000000000451", destination: "00000000-0000-4000-8000-000000000452",
  estimated_duration_minutes: 25, buffer_minutes: 10, is_active: true,
};
const reverseRoute = { ...routeFixture, id: "00000000-0000-4000-8000-000000000453", origin: routeFixture.destination,
  destination: routeFixture.origin, estimated_duration_minutes: 30, fare_myr: 0, is_active: false };
const driverTrip = { id: "assigned", assignment_id: "00000000-0000-4000-8000-000000000560", state: "active", progress: "assigned", booking_reference: managedRecord.reference,
  scheduled_pickup_at: "2033-01-03T23:00:00+08:00", expected_end_at: "2033-01-04T02:00:00+08:00",
  pickup_location: "Driver portal lobby", destination: "KLIA Terminal 2", customer_name: "Private rider", customer_phone: "+60123456789",
  customer_secondary_phone: "+6581234567",
  passengers: 3, suitcases: 2, flight: "MH 123", vehicle_name: fleetVehicle.name, vehicle_plate: fleetVehicle.registration_number,
  other_drivers: ["Partner Driver Fixture"] };
const dispatchTrip = {
  id: "00000000-0000-4000-8000-000000000550", version: "2026-11-22T02:00:00Z", kind: "departure", status: "draft",
  booking_id: managedBooking, reference: managedRecord.reference, customer: "Dispatch customer fixture", pickup_location: "Lobby", destination: "KLIA Terminal 2",
  dispatch_start: "2033-01-03T15:00:00Z", dispatch_end: "2033-01-03T17:00:00Z",
  requested_pickup_at: "2033-01-03T15:00:00Z",
  passengers: 4, suitcases: 2, small_suitcases: 0, flight: "MH 200", assignment_count: 0, pair_count: 0, seats: 0, luggage: 0, editable: true, pairs: [],
};
const dispatchProfile = { id: "00000000-0000-4000-8000-000000000558", name: "Airport luggage", is_active: true,
  passenger_capacity: 8, large_suitcase_capacity: 4, small_suitcase_capacity: 2 };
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
const unverifiedDispatchTrip = {
  ...unconfiguredDispatchTrip, id: "00000000-0000-4000-8000-000000000557", small_suitcases: null,
};
const slowPlanTrip = { ...dispatchTrip, id: "00000000-0000-4000-8000-000000000559", reference: "AV-TEST-SLOW-PLAN" };
const pastDispatchTrip = { ...dispatchTrip, id: "00000000-0000-4000-8000-000000000560",
  pickup_location: "Past pickup fixture", past: true, editable: false };
const understaffedDispatchTrip = {
  ...upcomingDispatchTrip, id: "00000000-0000-4000-8000-000000000556", pickup_location: "Partially staffed pickup fixture",
  requested_pickup_at: "2045-06-01T01:00:00Z", fully_staffed: false,
};

const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const expires = Math.floor(Date.now() / 1000) + 3600;
const tokens = Object.fromEntries(Object.keys(profiles).map(role => [
  role, `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: role, exp: expires, session_id: "session-" + role })}.c2ln`,
]));

function authSession(role) {
  return { access_token: tokens[role], refresh_token: "test-refresh", expires_in: 3600,
    expires_at: expires, token_type: "bearer", user: { id: role, aud: "authenticated" } };
}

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
  const bookingListRequests = [];
  let reviewTimeoutAt = "";
  const notificationRequests = [];
  const shuttleQuotes = [];
  const bookingQuotes = [];
  const adminBookingRequests = [];
  const vehicleConfirmationRequests = [];
  const bookingRecordRequests = [];
  const attendanceRequests = [];
  const undoRequests = [];
  const undoToken = "00000000-0000-4000-8000-000000001123";
  const adminInvitations = [];
  const recoveryInvitations = [];
  const invitationVerifications = [];
  const savedPasswords = {};
  let inviteConfirmed = false;
  const removedAdmins = [];
  const parkingRateChanges = [];
  const discountChanges = [];
  const discount = { id: "44444444-4444-4444-8444-444444444444", min_days: 7, max_days: null, percentage: 10, active: true,
    validity_type: "all_time", start_date: null, end_date: null };
  const scheduledRates = [];
  const newAdminId = "00000000-0000-4000-8000-000000000460";
  const otherAdminId = "00000000-0000-4000-8000-000000000461";
  let parkingRates = { covered: 12.5, uncovered: 8 };
  const paymentRequests = [];
  const dispatchRequests = [];
  const routeUpdates = [];
  const routeCreates = [];
  const locationCreates = [];
  const resourceSaves = [];
  const boardRequests = [];
  const staffingQueueRequests = [];
  const dispatchResourceRequests = [];
  const dispatchPlanRequests = [];
  const operationsRequests = [];
  const plannerAssignmentRequests = [];
  const parkingRequests = [];
  const recordsRequests = [];
  const quote = { type: "covered", days: 2, spaces: 1, currency: "MYR", daily: "10.05", parking: "20.10",
    discountId: null, minDays: null, maxDays: null, percentage: "0", discount: "0.00",
    departure: null, returning: null, total: "20.10" };
  const revisedDeparture = { ...quote, departure: "30.00", total: "50.10" };
  const auth = createServer(async (request, response) => {
    const role = Object.keys(tokens).find(key => request.headers.authorization === `Bearer ${tokens[key]}`);
    response.setHeader("Content-Type", "application/json");
    if (reviewTimeoutAt && request.url === `/rest/v1/rpc/${reviewTimeoutAt}`) {
      response.writeHead(500).end(JSON.stringify({ code: "57014", message: "canceling statement due to statement timeout" }));
      return;
    }
    if (request.url === "/rest/v1/rpc/check_guest_parking" || request.url === "/rest/v1/rpc/submit_guest_booking") {
      if (request.headers.apikey !== "sb_secret_booking_test") return response.writeHead(401).end("{}");
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      bookingRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end(JSON.stringify(request.url.endsWith("check_guest_parking")
        ? { status: "ok", available: true } : { status: "ok", reference: managedRecord.reference }));
    } else if (request.url === "/rest/v1/rpc/preview_booking_quote") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      bookingQuotes.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end(JSON.stringify({ quote, available: true }));
    } else if (request.url === "/rest/v1/rpc/preview_shuttle_vehicle_quote") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString());
      shuttleQuotes.push(input);
      if (input.p_demand.smallSuitcases > 4) return response.writeHead(400).end(JSON.stringify({ code: "PR006" }));
      response.end(JSON.stringify({ pricingMethod: "per_required_vehicle", passengers: 6, largeSuitcases: 5,
        smallSuitcases: 3, requiredVehicles: 2, quotedVehicles: 2, farePerVehicle: "30.00", charge: "60.00" }));
    } else if (request.url === "/rest/v1/rpc/booking_calendar") {
      response.end(JSON.stringify([{ day: "2033-01-01", remaining: 97, percent: 3, closed: false }]));
    } else if (request.url.startsWith("/rest/v1/shuttle_routes?") && request.headers.apikey === "sb_secret_booking_test") {
      response.end(JSON.stringify([{ ...routeFixture,
        origin: { id: routeFixture.origin, name: "AmanVilla Parking", is_airport: false },
        destination: { id: routeFixture.destination, name: "KLIA T2", is_airport: true },
      }]));
    } else if (request.url.split("?")[0] === "/auth/v1/invite") {
      if (request.headers.apikey !== "sb_secret_booking_test") return response.writeHead(401).end("{}");
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString());
      adminInvitations.push({ email: payload.email, redirect: new URL(request.url, "http://localhost").searchParams.get("redirect_to") });
      response.end(JSON.stringify({ id: newAdminId, email: payload.email }));
    } else if (request.url.split("?")[0] === "/auth/v1/recover") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString());
      recoveryInvitations.push({ email: payload.email, redirect: new URL(request.url, "http://localhost").searchParams.get("redirect_to") });
      response.end("{}");
    } else if (request.url === "/auth/v1/verify") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString());
      if (invitationVerifications.some(previous => previous.token_hash === payload.token_hash) || payload.token_hash.startsWith("expired")) {
        return response.writeHead(403).end(JSON.stringify({ error_code: "otp_expired" }));
      }
      invitationVerifications.push(payload);
      const recipient = payload.token_hash.startsWith("driver") ? "driver"
        : payload.token_hash.startsWith("former") ? "former" : "invitee";
      response.end(JSON.stringify(authSession(recipient)));
    } else if (request.url === "/auth/v1/token?grant_type=password") {
      loginRequests++;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { email, password } = JSON.parse(Buffer.concat(chunks).toString());
      if (email === "new.admin@example.test") {
        if (password !== savedPasswords.invitee) return response.writeHead(400).end(JSON.stringify({ error_code: "invalid_credentials" }));
        return response.end(JSON.stringify(authSession("invitee")));
      }
      response.end(JSON.stringify(authSession("admin")));
    } else if (!role) {
      response.writeHead(401).end("{}");
    } else if (request.url === "/auth/v1/user") {
      if (request.method === "PUT") {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        savedPasswords[role] = JSON.parse(Buffer.concat(chunks).toString()).password;
      }
      response.end(JSON.stringify({ id: role, aud: "authenticated" }));
    } else if (request.url.startsWith("/rest/v1/user_profiles?")) {
      const selected = new URL(request.url, "http://localhost").searchParams.get("select");
      if (selected === "id,full_name,email" && role === "admin") {
        const admins = [{ id: "admin", full_name: "Signed-in Admin", email: "current@example.test" }];
        if (!removedAdmins.includes(otherAdminId)) admins.push({ id: otherAdminId, full_name: "Other Admin Fixture", email: "other@example.test" });
        response.end(JSON.stringify(admins));
      } else response.end(JSON.stringify([profiles[role]]));
    } else if (request.url === "/rest/v1/rpc/admin_pending_invitations" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { p_user_id: id } = JSON.parse(Buffer.concat(chunks).toString());
      response.end(JSON.stringify(!savedPasswords.invitee && (!id || id === newAdminId)
        ? [{ id: newAdminId, email: "new.admin@example.test", email_confirmed: inviteConfirmed }] : []));
    } else if (request.url === "/rest/v1/rpc/can_complete_admin_invitation") {
      response.end(JSON.stringify(role === "invitee" && inviteConfirmed && !savedPasswords.invitee));
    } else if (request.url === "/rest/v1/rpc/admin_remove_administrator" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      removedAdmins.push(JSON.parse(Buffer.concat(chunks).toString()).p_user_id);
      response.end("null");
    } else if (request.url.startsWith("/rest/v1/booking_rates?") && role === "admin") {
      response.end(JSON.stringify([parkingRates]));
    } else if (request.url.startsWith("/rest/v1/long_stay_discounts?") && role === "admin") {
      response.end(JSON.stringify([discount]));
    } else if (request.url.startsWith("/rest/v1/scheduled_parking_rates?") && role === "admin") {
      response.end(JSON.stringify(scheduledRates));
    } else if (request.url === "/rest/v1/rpc/admin_save_scheduled_parking_rate" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const rate = JSON.parse(Buffer.concat(chunks).toString());
      scheduledRates.push({ id: discount.id, name: rate.p_name, parking_type: rate.p_type, daily_rate: Number(rate.p_rate),
        start_date: rate.p_start, end_date: rate.p_end, is_active: rate.p_active });
      response.end("null");
    } else if (request.url === "/rest/v1/rpc/admin_save_long_stay_discount" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const changes = JSON.parse(Buffer.concat(chunks).toString());
      discountChanges.push(changes);
      Object.assign(discount, { discount_mode: changes.p_mode, min_days: changes.p_min, max_days: changes.p_max, percentage: Number(changes.p_percentage), active: changes.p_active,
        validity_type: changes.p_validity, start_date: changes.p_start, end_date: changes.p_end });
      response.end("null");
    } else if (request.url === "/rest/v1/rpc/admin_save_booking_rates" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const changes = JSON.parse(Buffer.concat(chunks).toString());
      parkingRateChanges.push(changes);
      parkingRates = { covered: Number(changes.p_covered), uncovered: Number(changes.p_uncovered) };
      response.end("null");
    } else if (request.url.startsWith("/rest/v1/drivers?") && role === "admin") {
      response.setHeader("content-range", "0-0/1");
      response.end(JSON.stringify([fleetDriver]));
    } else if (request.url.startsWith("/rest/v1/shuttle_vehicles?") && role === "admin") {
      response.setHeader("content-range", "0-0/1");
      response.end(JSON.stringify([fleetVehicle]));
    } else if (request.url.split("?")[0] === "/rest/v1/shuttle_locations" && role === "admin") {
      if (request.method === "POST") {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        locationCreates.push(JSON.parse(Buffer.concat(chunks).toString()));
        response.statusCode = 201;
        response.end();
      } else response.end(JSON.stringify([{ id: routeFixture.origin, name: "Route origin fixture" },
        { id: routeFixture.destination, name: "Route destination fixture" }]));
    } else if (request.url.split("?")[0] === "/rest/v1/shuttle_routes" && role === "admin") {
      if (request.method === "POST" || request.method === "PATCH") {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const changes = JSON.parse(Buffer.concat(chunks).toString());
        if (request.method === "POST") {
          routeCreates.push(changes);
          response.statusCode = 201;
          response.end();
        } else {
          routeUpdates.push(changes);
          response.end(JSON.stringify({ id: routeFixture.id }));
        }
      } else {
        response.setHeader("content-range", "0-1/2");
        response.end(JSON.stringify([reverseRoute, routeFixture]));
      }
    } else if (["/rest/v1/rpc/admin_save_driver", "/rest/v1/rpc/admin_save_shuttle_vehicle"].includes(request.url) && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const kind = request.url.endsWith("_driver") ? "driver" : "vehicle";
      resourceSaves.push({ kind, ...JSON.parse(Buffer.concat(chunks).toString()) });
      response.end(JSON.stringify(kind === "driver" ? fleetDriver.id : fleetVehicle.id));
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
        vehicles: [{ id: fleetVehicle.id, name: fleetVehicle.name, issue: null, profiles: [dispatchProfile] }] }));
    } else if (request.url === "/rest/v1/rpc/admin_dispatch_board" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const query = JSON.parse(Buffer.concat(chunks).toString());
      boardRequests.push(query);
      if (query.p_from === "2045-06-01") {
        const reviewed = { ...understaffedDispatchTrip, shortfall_reviewed: true, pair_count: 1, confirmed_vehicle_count: 2 };
        const jobs = [reviewed, { ...reviewed, id: "missing-driver", pair_count: 0, pickup_location: "Driver missing fixture" },
          { ...reviewed, id: "conflict", conflicts: true, pickup_location: "Conflict fixture" },
          { ...reviewed, id: "unreviewed", shortfall_reviewed: false, pickup_location: "Unreviewed fixture" },
          { ...reviewed, id: "delay", pairs: [assignedPair], pickup_location: "Reviewed delay fixture" }];
        response.end(JSON.stringify({ total: jobs.length, jobs }));
      } else if (query.p_from >= "2039-01-02" && query.p_from <= "2039-01-04") {
        const trips = Array.from({ length: 45 }, (_, i) => ({ ...upcomingDispatchTrip,
          id: `00000000-0000-4000-8000-${String(700 + i).padStart(12, "0")}`,
          reference: `AVP-${String(700 + i).padStart(6, "0")}`, customer: i === 0 ? "陈小明" : `Report customer ${i}`,
          scheduled_pickup_at: `2039-01-02T15:${String(i).padStart(2, "0")}:00Z`, expected_end_at: "2039-01-02T17:00:00Z",
          pairs: [...upcomingDispatchTrip.pairs, { ...assignedPair, id: "second-report-pair", driver_name: "Second Driver", vehicle_name: "Second Shuttle", plate: "VAN002" }],
        }));
        const tomorrow = { ...trips[0], id: "00000000-0000-4000-8000-000000000750", reference: "AVP-000750",
          scheduled_pickup_at: "2039-01-03T09:00:00Z", expected_end_at: "2039-01-03T10:00:00Z" };
        const delayed = { ...delayedDispatchTrip, reference: "AVP-000799" };
        const selected = query.p_from === "2039-01-02" ? [delayed, ...trips] : [];
        if (query.p_from <= "2039-01-03" && query.p_to >= "2039-01-03") selected.push(tomorrow);
        response.end(JSON.stringify({ total: selected.length, jobs: selected.slice((query.p_page - 1) * 40, query.p_page * 40) }));
      } else {
        response.end(JSON.stringify({ total: 4, jobs: [upcomingDispatchTrip, dispatchTrip, delayedDispatchTrip, pastDispatchTrip] }));
      }
    } else if (request.url === "/rest/v1/rpc/admin_dispatch_staffing_queue" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const query = JSON.parse(Buffer.concat(chunks).toString());
      staffingQueueRequests.push(query);
      const page = Math.min(query.p_page, 2);
      response.end(JSON.stringify({ total: 41, page, jobs: page === 1 ? [dispatchTrip, { ...dispatchTrip,
        id: "00000000-0000-4000-8000-000000000890", reference: "AVP-FUTURE", requested_pickup_at: "2040-06-12T17:00:00Z" }] : [understaffedDispatchTrip] }));
    } else if (request.url.startsWith("/rest/v1/shuttle_issues?") && role === "admin") {
      response.end(JSON.stringify([{ assignment_id: assignedPair.id, kind: "delay",
        description: "Driver reported congestion at pickup", created_at: "2033-01-03T15:00:00Z" }]));
    } else if (["/rest/v1/rpc/admin_dispatch_job", "/rest/v1/rpc/admin_dispatch_job_core"].includes(request.url) && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { p_job: id } = JSON.parse(Buffer.concat(chunks).toString());
      if (request.url.endsWith("/admin_dispatch_job")) dispatchPlanRequests.push(id);
      if (id === slowPlanTrip.id && request.url.endsWith("/admin_dispatch_job")) {
        response.statusCode = 500;
        response.end(JSON.stringify({ code: "57014", message: "statement timeout" }));
        return;
      }
      if (id === unverifiedDispatchTrip.id) {
        response.end(JSON.stringify({ ...unverifiedDispatchTrip, legacy_review_state: "unverified" }));
        return;
      }
      response.end(JSON.stringify([unconfiguredDispatchTrip, upcomingDispatchTrip, slowPlanTrip, pastDispatchTrip].find(job => job.id === id) ?? {
        ...dispatchTrip, vehicle_plan: [{ id: fleetVehicle.id, name: fleetVehicle.name, profile: dispatchProfile.name,
          profileId: dispatchProfile.id, passengers: 4, large: 2, small: 0 }],
      }));
    } else if (request.url.startsWith("/rest/v1/shuttle_jobs?select=legacy_review_state") && role === "admin") {
      const params = new URL(request.url, "http://localhost").searchParams;
      response.end(JSON.stringify([{ legacy_review_state: params.get("id") === `eq.${unverifiedDispatchTrip.id}` ? "unverified" : null }]));
    } else if (request.url === "/rest/v1/rpc/admin_save_dispatch" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      dispatchRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end("null");
    } else if (request.url === "/rest/v1/rpc/admin_list_bookings" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const filters = JSON.parse(Buffer.concat(chunks).toString());
      bookingListRequests.push(filters);
      const page = filters.p_page;
      const rows = page === 1 ? Array.from({ length: 25 }, (_, index) => index === 0 ? managedRecord : {
        ...managedRecord, id: "fixture-" + index, reference: "AV-TEST-" + index,
      }) : [{
        ...managedRecord, id: "fixture-25", reference: "AV-TEST-25", customer_name: '=1+1, "CSV fixture"',
      }];
      response.end(JSON.stringify({ total: 26, rows }));
    } else if (request.url === "/rest/v1/rpc/admin_booking_undo_options" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { p_id } = JSON.parse(Buffer.concat(chunks).toString());
      response.end(JSON.stringify([{ token: undoToken, operation: p_id ? "confirm" : "delete", reference: managedRecord.reference,
        performed_at: managedRecord.updated_at }]));
    } else if (request.url === "/rest/v1/rpc/admin_undo_booking_action" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      undoRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end(JSON.stringify(managedBooking));
    } else if (request.url === "/rest/v1/rpc/admin_perform_booking_action" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks).toString());
      if (data.p_operation === "confirm") vehicleConfirmationRequests.push(data);
      else if (data.p_operation === "delete") bookingRecordRequests.push({ rpc: request.url.split("/").at(-1), ...data });
      else attendanceRequests.push(data);
      response.end("null");
    } else if (request.url === "/rest/v1/rpc/admin_booking_detail" && role === "admin") {
      response.end(JSON.stringify({ booking: { ...managedRecord, legacy_booking_id: null, notes: "Arrange a hotel drop-off.\nFive passengers." },
        staffing: "none", vehicles: [{ id: managedBooking, registration_number: "PDF123", model: "Myvi", parking_space_code: "BAY99" }], jobs: [{
          id: dispatchTrip.id, job_type: "return", status: "draft", transfer_preference: "car_collection_first",
          updated_at: managedRecord.updated_at, pickup_location: "KLIA Terminal 2", destination: "AmanVilla Parking",
          requested_pickup_at: dispatchTrip.requested_pickup_at, requested_passengers: 4,
          requested_large_suitcases: 2, requested_small_suitcases: 1, assignments: [],
        }], history: [] }));
    } else if (request.url === "/rest/v1/rpc/admin_save_booking" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      adminBookingRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.end(JSON.stringify(managedBooking));
    } else if (request.url === "/rest/v1/rpc/admin_review_vehicle_confirmation" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const review = JSON.parse(Buffer.concat(chunks).toString());
      vehicleConfirmationRequests.push(review);
      response.end(JSON.stringify({
        quote: review.p_vehicle_counts?.departure === 1 ? revisedDeparture : null,
        singleVehicleWarnings: review.p_vehicle_counts?.return === 1 ? ["return"] : [],
      }));
    } else if (["/rest/v1/rpc/admin_edit_booking_reference", "/rest/v1/rpc/admin_delete_booking"].includes(request.url) && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      bookingRecordRequests.push({ rpc: request.url.split("/").at(-1), ...JSON.parse(Buffer.concat(chunks).toString()) });
      response.end("null");
    } else if (request.url.startsWith("/rest/v1/booking_price_snapshots?") && role === "admin") {
      response.end(JSON.stringify([{ revision: 1, quote: { ...quote, daily: "22.45", parking: "44.90", discount: "4.90", pricingVersion: 2, parkingGroups: [{ days: 2, rate: "22.45" }],
        departure: "20.00", departureShuttle: { quotedVehicles: 2, requiredVehicles: 2, farePerVehicle: "10.00",
          charge: "20.00", passengers: 4, largeSuitcases: 2, smallSuitcases: 1 },
        returning: "25.00", total: "85.00" }, quoted_at: managedRecord.created_at }]));
    } else if (request.url === "/rest/v1/rpc/admin_booking_payments" && role === "admin") {
      response.end(JSON.stringify({ total: "85.00", received: "20.30", refunded: "0.00", net: "20.30", balance: "64.70", credit: "0.00",
        state: "partially_paid", records: [paymentRecord] }));
    } else if (request.url === "/rest/v1/rpc/admin_legacy_import_history" && role === "admin") {
      response.end("[]");
    } else if (request.url === "/rest/v1/rpc/admin_preview_legacy_history" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString());
      response.end(JSON.stringify({ rows: input.p_rows, cutoff: input.p_cutoff, reviewedAt: input.p_cutoff, checksum: "a".repeat(64) }));
    } else if (request.url === "/rest/v1/rpc/admin_list_payments" && role === "admin") {
      response.end(JSON.stringify({ total: 1, records: [paymentRecord] }));
    } else if (request.url === "/rest/v1/rpc/admin_vehicle_commitment_alerts" && role === "admin") {
      response.end(JSON.stringify([{ job_id: dispatchTrip.id, reference: dispatchTrip.reference }]));
    } else if (request.url.startsWith("/rest/v1/shuttle_assignments?") && role === "admin") {
      plannerAssignmentRequests.push(new URL(request.url, "http://localhost").searchParams);
      response.end(JSON.stringify([
        { id: assignedPair.id, job_id: dispatchTrip.id, driver: { full_name: "Planner driver fixture" },
          vehicle: { name: "Planner shuttle fixture", registration_number: "VAN123" } },
        { id: "vehicle-only", job_id: dispatchTrip.id, driver: null,
          vehicle: { name: "Reserved shuttle fixture", registration_number: "VAN456" } },
      ]));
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
      if (params.get("select") === "id,reference,created_at") {
        notificationRequests.push(params);
        response.end(JSON.stringify([{ id: managedBooking, reference: managedRecord.reference, created_at: managedRecord.created_at }]));
      } else if (params.get("status") === "eq.confirmed") {
        response.end(JSON.stringify([
          { parking_start_at: "2026-11-24T02:00:00Z", parking_end_at: "2026-11-30T16:00:00Z" },
          { parking_start_at: "2026-11-23T02:00:00Z", parking_end_at: "2026-11-23T16:00:00Z" },
        ]));
      } else {
        response.end(JSON.stringify([{ id: managedBooking, booking_vehicles: [{ registration_number: "WXY1234" },
          { registration_number: "ABC5678" }] }]));
      }
    } else if (request.url === "/rest/v1/rpc/admin_parking_records" && role === "admin") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const params = JSON.parse(Buffer.concat(chunks).toString());
      recordsRequests.push(params);
      response.end(JSON.stringify({ total: 1, vehicles: 2, page_size: 50, rows: [{
        ...managedRecord, customer: "Parking fixture", plates: ["ABC5678","WXY1234"],
        entry_at: managedRecord.parking_start_at, exit_at: params.p_actual ? null : managedRecord.parking_end_at,
      }] }));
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
            minimum_available: 10, peak_percent: 90, minimum_capacity: 100, maximum_capacity: 100, fully_configured: true },
            { day: "2026-11-24", parking_type: "uncovered", peak_occupied: 2, peak_pending: 0,
              minimum_available: 131, peak_percent: 1.5, minimum_capacity: 133, maximum_capacity: 133, fully_configured: true },
            { day: "2026-11-25", parking_type: "covered", peak_percent: 105, minimum_available: -1, fully_configured: true },
            { day: "2026-11-25", parking_type: "uncovered", peak_percent: 0, minimum_available: 0, fully_configured: false }];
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
      APP_ORIGIN: "http://localhost:3000",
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

  for (const path of ["/admin", "/admin/payments", "/admin/shuttle", "/driver"]) {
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
    assert.match(html, /Select your parking entry date/);
    for (const label of ["Parking Entry", "Parking Exit"]) {
      assert.ok(html.includes(`>${label}</legend>`));
      assert.ok(html.includes(`aria-label="${label} Date,`));
      assert.ok(html.includes(`aria-label="${label} Time"`));
    }
    assert.match(html, /Parking dates and times/);
    assert.match(html, /Billable parking days/);
    for (const name of ["startDate", "startTime", "endDate", "endTime"]) {
      assert.equal([...html.matchAll(new RegExp(`<(?:input|select)[^>]*name="${name}"`, "g"))].length, 1, name);
    }
  }
  assertParkingReservation(bookingHtmlPublic);
  const marker = '<span aria-hidden="true" class="font-bold text-red-600"> *</span>';
  assert.ok(bookingHtmlPublic.includes("Fields marked" + marker + " are required."));
  for (const label of ["Full name", "Primary phone number", "Parking type", "Parking spaces", "Plate number", "Vehicle model"]) {
    assert.ok(bookingHtmlPublic.includes(label + marker), label);
  }
  for (const label of ["Date", "Time", "Shuttle required?"]) {
    assert.equal(bookingHtmlPublic.split(">" + label + marker).length - 1, 2, label);
  }
  for (const label of ["Email (optional)", "Secondary phone number (optional)"]) {
    assert.ok(bookingHtmlPublic.includes(label) && !bookingHtmlPublic.includes(label + marker));
  }
  assert.match(bookingHtmlPublic, /<dialog[^>]*aria-labelledby="booking-review-heading"/);
  assert.match(bookingHtmlPublic, /<input[^>]*name="secondaryPhone"/);
  assert.doesNotMatch(bookingHtmlPublic, /Availability is subject to staff confirmation/);
  const aggregate = await get("/api/book/availability?type=covered&month=2033-01");
  const shuttleQuery = "/api/book/availability?shuttle=" + routeFixture.id + "&shuttlePickup=2033-01-03T09%3A30&shuttlePassengers=6&shuttleLarge=5&shuttleSmall=";
  const legPrice = await get(shuttleQuery + "3");
  assert.equal(legPrice.headers.get("cache-control"), "no-store");
  assert.equal((await legPrice.json()).charge, "60.00");
  assert.deepEqual(shuttleQuotes[0], { p_route: routeFixture.id,
    p_demand: { pickup: "2033-01-03T09:30:00+08:00", passengers: 6, suitcases: 5, smallSuitcases: 3 } });
  const insufficientFleet = await get(shuttleQuery + "8");
  assert.equal(insufficientFleet.status, 409);
  assert.equal((await insufficientFleet.json()).error, "shuttleCapacity");
  assert.equal((await get(shuttleQuery + "-2")).status, 400);
  assert.equal(aggregate.headers.get("cache-control"), "no-store");
  assert.deepEqual(await aggregate.json(), [{ day: "2033-01-01", remaining: 97, percent: 3, closed: false }]);
  assert.equal(bookingHtmlPublic.match(/<span aria-hidden="true">\+60<\/span>/g)?.length, 2);
  for (const field of ["phoneCountry", "secondaryPhoneCountry"]) {
    const select = bookingHtmlPublic.match(new RegExp('<select[^>]*name="' + field + '"[^>]*>(.*?)</select>'))?.[1];
    assert.match(select, /value="MY" selected="">MY \(\+60\)/);
    assert.match(select, /value="SG">SG \(\+65\)/);
  }
  for (const field of ["startTime", "endTime"]) {
    const select = bookingHtmlPublic.match(new RegExp('<select[^>]*name="' + field + '"[^>]*>(.*?)</select>'))?.[1];
    assert.ok(select);
    assert.equal((select.match(/<option value="\d{2}:\d{2}"/g) ?? []).length, 48);
    for (const [value, clock] of [
      ["00:00", "12:00a.m."], ["09:00", "9:00a.m."], ["10:30", "10:30a.m."],
      ["12:00", "12:00p.m."], ["12:30", "12:30p.m."], ["17:00", "5:00p.m."], ["23:30", "11:30p.m."],
    ]) {
      assert.ok(select.includes(`<option value="${value}">${value} (${clock})</option>`), field + " " + value);
    }
    assert.doesNotMatch(select, /<option value="10:15">/);
  }
  const manifest = JSON.parse(await readFile(".next/server/app/book/page/server-reference-manifest.json", "utf8"));
  const form = new FormData();
  const startDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const endDate = new Date(Date.now() + 172800000).toISOString().slice(0, 10);
  for (const [key, value] of Object.entries({
    name: "Test Guest", phone: "0123456789", phoneCountry: "MY", secondaryPhone: "020 7946 0958", secondaryPhoneCountry: "GB", parkingType: "covered", spaces: "1",
    startDate, startTime: "09:00", endDate, endTime: "09:30", plate: "ABC123", model: "Myvi", departure: "no", return: "no",
    submissionKey: "00000000-0000-4000-8000-000000000099", language: "ms", paymentStatus: "paid",
  })) form.set(key, value);

  async function bookingAction(name, reviewedQuote = quote) {
    const [action] = Object.entries(manifest.node).find(([, item]) => item.exportedName === name);
    return fetch(origin + "/book", {
      method: "POST", redirect: "manual", body: await encodeReply(name === "submitBooking" ? [form, reviewedQuote] : [form]),
      headers: { Origin: origin, "Next-Action": action, Accept: "text/x-component" },
    });
  }

  form.set("website", "spam");
  assert.match(await (await bookingAction("reviewBooking")).text(), /"error":"invalid"/);
  form.delete("website");
  assert.match(await (await bookingAction("reviewBooking")).text(), /"ok":true/);
  assert.equal(bookingRequests[0].p_spaces, 1);
  assert.match(await (await bookingAction("submitBooking")).text(), /"error":"terms"/);
  assert.equal(bookingRequests.length, 1);
  form.set("accept", "on");
  const submitted = await bookingAction("submitBooking");
  assert.match(submitted.headers.get("x-action-redirect"), /\/book\/confirmation/);
  assert.equal(bookingRequests[1].p_data.phone, "+60123456789");
  assert.equal(bookingRequests[1].p_data.secondaryPhone, "+442079460958");
  assert.equal(Object.hasOwn(bookingRequests[1].p_data, "paymentStatus"), false);
  const cookie = submitted.headers.getSetCookie().find(value => value.startsWith("amanvilla-booking-receipt="));
  assert.match(cookie, /^amanvilla-booking-receipt=ms;/);
  assert.doesNotMatch(await submitted.text(), /AVP-001234/);
  const receipt = await fetch(origin + "/book/confirmation", { headers: { cookie: cookie.split(";")[0] } });
  assert.match(receipt.headers.get("cache-control"), /private.*no-store/);
  const referenceInfo = /AVP-001234|AV-2611-001234|booking reference|keep this reference|rujukan tempahan|simpan rujukan/i;
  const receiptHtml = await receipt.text();
  assert.match(receiptHtml, /Menunggu Semakan.*Permohonan tempahan diterima.*menghubungi anda.*Kembali ke tempahan/s);
  assert.doesNotMatch(receiptHtml, referenceInfo);
  for (const value of ["en", "en%3AAV-2611-001234", "en%3AAVP-001234"]) {
    const english = await fetch(origin + "/book/confirmation", { headers: { cookie: "amanvilla-booking-receipt=" + value } });
    const html = await english.text();
    assert.match(html, /Pending Review.*Booking request received.*contact you.*Back to booking/s);
    assert.doesNotMatch(html, referenceInfo);
  }
  const otherVisitor = await get("/book/confirmation?reference=AVP-001234");
  assert.doesNotMatch(await otherVisitor.text(), /<strong[^>]*>AVP-001234<\/strong>/);
  for (const [name, value] of Object.entries({ departure: "yes", departureDestination: routeFixture.destination,
    departurePickupDate: startDate, departurePickupTime: "09:30",
    departurePassengers: "6", departureSuitcases: "5", departureSmallSuitcases: "3", departureRequiredVehicles: "0", departureFare: "0.01",
  })) form.set(name, value);
  assert.match(await (await bookingAction("reviewBooking")).text(), /"error":"transfer"/);
  form.set("departureTransferPreference", "together");
  const reviewed = await (await bookingAction("reviewBooking")).text();
  assert.match(reviewed, /"shuttlePricingPending":true/);
  assert.equal(bookingQuotes.at(-1).p_departure_route, null);
  assert.equal(bookingQuotes.at(-1).p_return_route, null);
  assert.equal(Object.hasOwn(bookingQuotes.at(-1), "p_departure_demand"), false);
  const shuttleRequest = await bookingAction("submitBooking", { ...quote, shuttlePricingPending: true });
  assert.match(shuttleRequest.headers.get("x-action-redirect"), /\/book\/confirmation/);
  const payload = bookingRequests.at(-1).p_data;
  assert.deepEqual(payload.departure, { routeId: routeFixture.id, pickup: new Date(startDate + "T09:30:00+08:00").toISOString(),
    passengers: 6, suitcases: 5, smallSuitcases: 3, flight: null, notes: null, transferPreference: "together" });
  assert.equal(payload.reviewedQuote.total, quote.parking);
  for (const stage of ["check_guest_parking", "preview_booking_quote"]) {
    reviewTimeoutAt = stage;
    assert.match(await (await bookingAction("reviewBooking")).text(), /"error":"reviewTimeout"/);
  }
  reviewTimeoutAt = "";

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

  const notifications = "/api/admin/bookings/notifications";
  assert.equal((await get(notifications)).status, 401);
  for (const role of ["driver", "former"]) assert.equal((await get(notifications, role)).status, 403);
  assert.equal((await get(notifications + "?since=invalid", "admin")).status, 400);
  const baseline = await get(notifications, "admin");
  assert.equal(baseline.status, 200);
  assert.match(baseline.headers.get("cache-control"), /private.*no-store/);
  const { checkedAt, bookings: oldBookings } = await baseline.json();
  assert.deepEqual(oldBookings, []);
  assert.equal(notificationRequests.length, 0);
  const since = encodeURIComponent(checkedAt);
  const feedResponse = await get(notifications + "?since=" + since, "admin");
  assert.equal(feedResponse.status, 200);
  const feed = await feedResponse.json();
  assert.deepEqual(feed.bookings, [{ id: managedBooking, reference: managedRecord.reference, created_at: managedRecord.created_at }]);
  assert.equal(notificationRequests.length, 1);
  assert.equal(notificationRequests[0].get("submission_key"), "not.is.null");
  assert.deepEqual(notificationRequests[0].getAll("created_at"), ["gt." + checkedAt, "lte." + feed.checkedAt]);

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
  assert.match(portalHtml, /Booking reference.*?AVP-001234/s);
  assert.doesNotMatch(portalHtml, /Enable sound/);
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

  const legacyEndpoint = "/api/admin/legacy-import";
  assert.equal((await get(legacyEndpoint)).status, 401);
  assert.equal((await get(legacyEndpoint, "driver")).status, 403);
  assert.match((await get(legacyEndpoint, "admin")).headers.get("cache-control"), /private.*no-store/);
  assert.match(await (await get("/admin/settings/legacy-import", "admin")).text(), /Legacy Booking Import.*Booking Register/s);
  const legacyForm = new FormData();
  legacyForm.set("mode", "preview");
  legacyForm.set("register", new Blob([
    "Booking ID,Form Timestamp,Customer Name,Contact Number,Vehicle Registration / Model,Parking Type,Check-in DateTime,Expected Check-out DateTime,Outbound Shuttle?,Return Shuttle?,Booking Status,No. of Bays\n"
    + "AVP-9541,23-Oct-2026 10:00,Synthetic Fixture,+60123456789,FIX123 (Car),Covered,23-Oct-2026 10:00,24-Oct-2026 10:00,No,No,Parked,1",
  ], { type: "text/csv" }), "fixture.csv");
  const postLegacy = (role, from) => fetch(origin + legacyEndpoint, {
    method: "POST", body: legacyForm, headers: { Origin: from, cookie: sessionCookie(role) },
  });
  assert.equal((await postLegacy("driver", origin)).status, 403);
  assert.equal((await postLegacy("admin", "https://other.example.test")).status, 403);
  const legacyResponse = await postLegacy("admin", origin);
  assert.equal(legacyResponse.status, 200);
  assert.equal((await legacyResponse.json()).rows[0].legacyId, "AVP-9541");

  const defaultBookings = await (await get("/admin/bookings", "admin")).text();
  assert.equal(bookingListRequests.at(-1).p_sort, "reference_desc");
  assert.match(defaultBookings, /aria-sort="descending"[^>]*><a[^>]*aria-label="Sort by Booking ascending"/);
  const bookings = await get("/admin/bookings?sort=checkin", "admin");
  assert.equal(bookings.status, 200);
  assert.match(bookings.headers.get("cache-control"), /private.*no-store/);
  const listHtml = await bookings.text();
  assert.match(listHtml, /Admin-only booking fixture/);
  assert.match(listHtml, /rounded-full[^"]*bg-red-50 text-red-700">Pending<[/]span>/);
  assert.match(listHtml, /Undo deletion/);
  assert.match(listHtml, /page=2/);
  assert.match(listHtml, /aria-sort="ascending"[^>]*><a[^>]*aria-label="Sort by Check-in descending"/);
  const sortedList = await (await get("/admin/bookings?q=Guest&sort=checkout_desc&page=2", "admin")).text();
  assert.match(sortedList, /aria-sort="descending"[^>]*><a[^>]*href="\/admin\/bookings\?q=Guest&amp;sort=checkout_asc"/);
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
  assert.deepEqual(bookingListRequests.slice(-2).map(filters => filters.p_sort), ["submitted", "submitted"]);
  assert.equal(csv.trimEnd().split("\r\n").length, 27);
  assert.match(csv, /"Booking reference","Customer name","Phone"/);
  assert.ok(csv.includes('"AV-TEST-25","\'=1+1, ""CSV fixture"""'));
  const booking = await get("/admin/bookings/" + managedBooking, "admin");
  const bookingHtml = await booking.text();
  assert.match(bookingHtml, /Booking overview.*?<dt[^>]*>Booking notes<\/dt><dd[^>]*>Arrange a hotel drop-off\.\nFive passengers\.<\/dd>/s);
  assert.match(bookingHtml, /Edit booking details/);
  assert.match(bookingHtml, /name="discountChoice"/);
  assert.match(bookingHtml, /Automatic \(pricing rules\)/);
  assert.match(bookingHtml, /No long-stay discount/);
  assert.match(bookingHtml.replaceAll("<!-- -->", ""), /10% off · 7.*?not eligible/);
  assert.doesNotMatch(bookingHtmlPublic, /name="discountChoice"/);
  assert.match(bookingHtml, /Vehicles needed for return/);
  const bookingEditor = bookingHtml.slice(bookingHtml.indexOf(">Edit booking details</summary>"), bookingHtml.indexOf(">Activity history</h2>"));
  assert.match(bookingEditor, /name="return\.passengers"[^>]*value="4"/);
  assert.match(bookingEditor, /name="return\.suitcases"[^>]*value="2"/);
  assert.match(bookingEditor, /name="return\.smallSuitcases"[^>]*value="1"/);
  assert.doesNotMatch(bookingEditor, /transferPreference|Collect your car first|Travel together/i);
  assert.match(bookingHtml, /Edit booking number/);
  assert.match(bookingHtml, /Delete booking/);
  assert.match(bookingHtml, /Undo confirmation/);
  assert.match(bookingHtml, /Actual check-in and check-out/);
  assert.match(bookingHtml, /Activity history/);
  assert.match(bookingHtml, /Partially Paid/);
  assert.match(bookingHtml, /Payment verifier fixture/);
  const printPath = "/admin/bookings/" + managedBooking + "/print";
  assert.ok(bookingHtml.includes(printPath));
  assert.equal((await get(printPath)).status, 307);
  assert.doesNotMatch(await (await get(printPath, "driver")).text(), /Admin-only booking fixture/);
  const printable = await get(printPath, "admin");
  assert.match(printable.headers.get("cache-control"), /private.*no-store/);
  const printHtml = (await printable.text()).replaceAll("<!-- -->", "");
  assert.match(printHtml, /<img[^>]*alt="AmanVilla Parking logo"[^>]*src="\/amanvilla-logo\.jpeg"/);
  const logo = await get("/amanvilla-logo.jpeg");
  assert.equal(logo.status, 200);
  assert.equal(logo.headers.get("content-type"), "image/jpeg");
  assert.match(printHtml, /Booking summary/);
  assert.match(printHtml, /Print \/ Save as PDF/);
  assert.match(printHtml, /Admin-only booking fixture/);
  assert.match(printHtml, /Number plate.*PDF123.*Requested pickup/s);
  assert.match(printHtml, /Covered parking<span[^>]*>2 billable days.*?1 vehicle.*?RM 22\.45 per vehicle per day.*?<dd[^>]*>RM 44\.90/s);
  assert.match(printHtml, /Parking discount<\/dt><dd[^>]*>−RM 4\.90/);
  assert.match(printHtml, /Departure shuttle<span[^>]*>2 vehicles × RM 10\.00<\/span><\/dt><dd[^>]*>RM 20\.00/);
  assert.match(printHtml, /Return shuttle<\/dt><dd[^>]*>RM 25\.00/);
  assert.match(printHtml, /Total booking fees<\/dt><dd[^>]*>RM 85\.00/);
  assert.doesNotMatch(printHtml, /Verified net payments|Balance due/);
  assert.doesNotMatch(printHtml, /Activity history|Open navigation|Payment verifier fixture|Parking bay|BAY99|Scheduled pickup|Expected end/);
  const adminDashboardHtml = await (await get("/admin", "admin")).text();
  for (const text of ["Operations dashboard", "Malaysia today", "Needs Attention", "Operations Planner",
    "Pending bookings", "Unassigned shuttle jobs", "Available parking spaces", "Pending payment verification", "Planner airport fixture"]) {
    assert.ok(adminDashboardHtml.includes(text), "Dashboard is missing: " + text);
  }
  assert.match(adminDashboardHtml, /<a[^>]*aria-current="page"[^>]*>Today<\/a>/);
  assert.match(adminDashboardHtml, /<a[^>]*class="[^"]*bg-teal-800[^"]*"[^>]*>Today<\/a>/);
  assert.match(adminDashboardHtml, /As of .* MYT/);
  assert.match(adminDashboardHtml.replaceAll("<!-- -->", ""), /Planner airport fixture.*?Planner driver fixture.*?Planner shuttle fixture \(VAN123\).*?Reserved shuttle fixture \(VAN456\)/s);
  assert.equal(plannerAssignmentRequests.at(-1).get("job_id"), `in.(${dispatchTrip.id})`);
  assert.equal(plannerAssignmentRequests.at(-1).get("released_at"), "is.null");
  for (const text of ["Next 7 Days", "Custom Range", "Unverified payment records across all dates"]) {
    assert.ok(adminDashboardHtml.includes(text));
  }
  assert.match(adminDashboardHtml, />covered<\/dt><dd[^>]*>3<\/dd>/);
  assert.match(adminDashboardHtml, />uncovered<\/dt><dd[^>]*>10<\/dd>/);
  assert.doesNotMatch(adminDashboardHtml, /Apply custom range|Outstanding balances|Driver availability window|Weekly driver timeline|Partially staffed shuttle jobs/);
  assert.equal(operationsRequests.at(-1).p_from, operationsRequests.at(-1).p_day);
  assert.equal(operationsRequests.at(-1).p_from, operationsRequests.at(-1).p_to);
  const operationsPath = "/admin?view=week&date=2033-01-06";
  const dailyAssignmentRequests = plannerAssignmentRequests.length;
  const operations = await get(operationsPath, "admin");
  assert.match(operations.headers.get("cache-control"), /private.*no-store/);
  const operationsHtml = await operations.text();
  assert.match(operationsHtml, /Enable sound/);
  assert.match(operationsHtml, /<a[^>]*href="\/book"[^>]*>New booking<\/a>/);
  assert.match(operationsHtml, /Back to Today/);
  assert.doesNotMatch(operationsHtml, /Fewest spaces available during each day|>All dates<|>Selected day</);
  assert.match(operationsHtml, /href="\/admin\?date=2033-01-03"/);
  assert.doesNotMatch(operationsHtml, /As of .* MYT|Weekly driver timeline/);
  assert.deepEqual(operationsRequests.at(-1), { p_from: "2033-01-03", p_to: "2033-01-09", p_week: "2033-01-03", p_day: "2033-01-06", p_driver_start: null, p_driver_end: null });
  const custom = await (await get("/admin?view=custom&from=2033-01-31&to=2033-02-02", "admin")).text();
  assert.deepEqual(parkingRequests.slice(-2).sort(), ["2033-01-01", "2033-02-01"]);
  assert.match(custom, /day=2033-01-31[^>]*>.*?<td[^>]*>16<\/td>/s);
  assert.match(custom, /day=2033-02-01[^>]*>.*?<td[^>]*>27<\/td>/s);
  assert.equal(plannerAssignmentRequests.length, dailyAssignmentRequests);
  const selectedDay = await (await get("/admin?date=2033-01-04", "admin")).text();
  assert.match(selectedDay, /Planner airport fixture/);
  assert.equal(operationsRequests.at(-1).p_day, "2033-01-04");
  assert.doesNotMatch(await (await get(operationsPath, "driver")).text(), /Planner airport fixture/);
  const oldNewBooking = await get("/admin/bookings/new", "admin");
  assert.equal(oldNewBooking.status, 308);
  assert.equal(oldNewBooking.headers.get("location"), "/book");
  assert.match(await (await get("/admin/bookings", "admin")).text(), /<a[^>]*href="\/book"[^>]*>New booking<\/a>/);
  const driverBooking = await get("/admin/bookings/" + managedBooking, "driver");
  assert.doesNotMatch(await driverBooking.text(), /Admin-only booking fixture/);

  const references = JSON.parse(await readFile(".next/server/server-reference-manifest.json", "utf8"));
  const invitePage = "/admin/administrators";
  const settingsHtml = await (await get("/admin/settings", "admin")).text();
  assert.match(settingsHtml, /href="\/admin\/settings"[\s\S]*href="\/admin\/administrators"/);
  const legacyAdminPage = await get("/admin/settings/administrators", "admin");
  assert.equal(legacyAdminPage.status, 308);
  assert.equal(legacyAdminPage.headers.get("location"), invitePage);
  const administratorsHtml = await (await get(invitePage, "admin")).text();
  assert.doesNotMatch(administratorsHtml, /Invite an administrator|Send invitation/);
  assert.match(administratorsHtml, /Remove admin access for Other Admin Fixture/);
  assert.doesNotMatch(administratorsHtml, /Remove admin access for Signed-in Admin/);
  assert.doesNotMatch(await (await get(invitePage, "driver")).text(), /Send invitation/);

  async function postAction(path, name, fields, cookie, initial = "") {
    const [action] = Object.entries(references.node).find(([, record]) => record.exportedName === name);
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return fetch(origin + path, {
      method: "POST", redirect: "manual", body: await encodeReply([initial, form]),
      headers: { Origin: origin, "Next-Action": action, Accept: "text/x-component", ...(cookie ? { cookie } : {}) },
    });
  }
  const resend = (role, id = newAdminId) => postAction(invitePage, "resendAdministratorInvitation",
    { administratorId: id }, sessionCookie(role), { ok: false, message: "" });
  assert.match(await (await resend("driver")).text(), /Active admin access is required/);
  assert.match(await (await resend("admin", otherAdminId)).text(), /no longer has a pending invitation/);
  assert.match(await (await resend("admin")).text(), /new password setup link was sent/);
  assert.deepEqual(adminInvitations, [{ email: "new.admin@example.test", redirect: "http://localhost:3000/auth/invite" }]);
  inviteConfirmed = true;
  assert.match(await (await resend("admin")).text(), /new password setup link was sent/);
  assert.deepEqual(recoveryInvitations, [{ email: "new.admin@example.test", redirect: "http://localhost:3000/auth/invite/recovery" }]);

  const recovery = "/auth/invite/recovery";
  const setup = "/auth/invite/setup";
  const token = name => name.padEnd(64, "a");
  const accept = (value, flow = "invite") => postAction(flow === "recovery" ? recovery : "/auth/invite",
    "acceptInvite", { token: value, flow });
  const setupRequest = cookie => fetch(origin + setup, { headers: { cookie } });
  const responseCookies = response => response.headers.getSetCookie().map(cookie => cookie.split(";", 1)[0]).join("; ");
  const formPage = await get(recovery + "?token_hash=" + token("recipient"));
  assert.match(await formPage.text(), /Accept invitation/);
  assert.match(formPage.headers.get("cache-control"), /no-store/);
  assert.equal(invitationVerifications.length, 0, "opening a link must leave the token usable");
  assert.match(await (await get("/auth/invite?token_hash=bad")).text(), /invitation link is invalid/);
  assert.match(await (await accept(token("expired"))).text(), /invalid, expired, or already used/);
  assert.match(await (await accept(token("former"))).text(), /Staff access is not ready/);
  assert.match(await (await get(setup, "admin")).text(), /missing or expired/);

  const accepted = await accept(token("recipient"), "recovery");
  assert.match(accepted.headers.get("x-action-redirect"), /\/auth\/invite\/setup/);
  const invitedCookie = responseCookies(accepted);
  assert.match(invitedCookie, /amanvilla-invite-session=recovery\.session-invitee\./);
  assert.match(invitedCookie, /sb-127-auth-token=/);
  assert.match(await (await setupRequest(invitedCookie)).text(), /Confirm password/);
  const setPassword = (cookie, password, confirmation = password) => postAction(setup, "setInvitedPassword", { password, confirmation }, cookie);
  assert.match(await (await setPassword(sessionCookie("admin"), "First password 123")).text(), /setup session has expired/);
  assert.match(await (await setPassword(invitedCookie, "First password 123", "Mismatch 1234")).text(), /passwords do not match/);
  assert.equal(savedPasswords.invitee, undefined);
  assert.match((await setPassword(invitedCookie, "First password 123")).headers.get("x-action-redirect"), /^\/admin/);
  assert.match(await (await accept(token("recipient"), "recovery")).text(), /already used/);
  assert.match(await (await resend("admin")).text(), /no longer has a pending invitation/);
  const laterLogin = await postAction("/login", "login", { email: "new.admin@example.test", password: "First password 123" });
  assert.match(laterLogin.headers.get("x-action-redirect"), /^\/admin/);
  assert.match(responseCookies(laterLogin), /sb-127-auth-token=/);
  const driverInvitation = await accept(token("driver"));
  assert.match(driverInvitation.headers.get("x-action-redirect"), /\/auth\/invite\/setup/);
  assert.match((await setPassword(responseCookies(driverInvitation), "Driver password 123")).headers.get("x-action-redirect"), /^\/driver/);

  const [removeAdminAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "removeAdministrator");
  async function postAdminRemoval(role) {
    const form = new FormData();
    form.set("administratorId", otherAdminId);
    return (await fetch(origin + invitePage, {
      method: "POST", redirect: "manual", body: await encodeReply(["", form]),
      headers: { Origin: origin, "Next-Action": removeAdminAction, Accept: "text/x-component", cookie: sessionCookie(role) },
    })).text();
  }
  assert.match(await postAdminRemoval("driver"), /Active admin access is required/);
  assert.deepEqual(removedAdmins, []);
  await postAdminRemoval("admin");
  assert.deepEqual(removedAdmins, [otherAdminId]);
  assert.doesNotMatch(await (await get(invitePage, "admin")).text(), /Other Admin Fixture/);

  const pricingPage = "/admin/pricing";
  const pricingHtml = await (await get(pricingPage, "admin")).text();
  assert.match(pricingHtml, /RM 12\.50<\/span><span[^>]*>per vehicle per day/);
  assert.match(pricingHtml, /RM 8\.00<\/span><span[^>]*>per vehicle per day/);
  assert.match(pricingHtml, /Parking is charged per vehicle, per 24-hour period, rounded up\./);
  assert.match(pricingHtml, /<dialog[^>]*aria-labelledby="parking-rate-editor-heading"/);
  assert.match(pricingHtml, /href="\/admin\/shuttle\?tab=routes"[^>]*>Manage fares/);
  assert.match(pricingHtml, /<table aria-labelledby="discounts-heading"/);
  assert.match(pricingHtml, /aria-label="Disable 7\+ days discount"/);
  assert.match(pricingHtml, /aria-label="Edit 7\+ days discount"/);
  assert.match(pricingHtml, /<dialog[^>]*aria-labelledby="discount-editor-heading"[^>]*>.*?<input[^>]+name="min"/s);
  assert.match(pricingHtml, /Leave empty for an unlimited maximum duration\./);
  const [saveRatesAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "saveRates");
  const ratesForm = new FormData();
  ratesForm.set("covered", "15.25");
  ratesForm.set("uncovered", "9.00");
  const saveRatesResponse = await fetch(origin + pricingPage, {
    method: "POST", redirect: "manual", body: await encodeReply([{ ok: false, message: "" }, ratesForm]),
    headers: { Origin: origin, "Next-Action": saveRatesAction, Accept: "text/x-component", cookie: sessionCookie("admin") },
  });
  assert.match(await saveRatesResponse.text(), /Parking rates saved/);
  assert.deepEqual(parkingRateChanges, [{ p_covered: "15.25", p_uncovered: "9.00" }]);
  assert.match(await (await get(pricingPage, "admin")).text(), /RM 15\.25<\/span><span[^>]*>per vehicle per day/);
  const [saveDiscountAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "saveDiscount");
  const discountForm = new FormData();
  for (const [key, value] of Object.entries({ min: "3", max: "6", percentage: "8.50", active: "off", manualOnly: "on",
    validity: "date_range", start: "2090-12-01", end: "2090-12-31" })) discountForm.set(key, value);
  const postDiscount = async role => fetch(origin + pricingPage, {
    method: "POST", redirect: "manual", body: await encodeReply([discount.id, discountForm]),
    headers: { Origin: origin, "Next-Action": saveDiscountAction, Accept: "text/x-component", cookie: sessionCookie(role) },
  });
  assert.match(await (await postDiscount("driver")).text(), /Administrator access is required/);
  assert.deepEqual(discountChanges, []);
  assert.match(await (await postDiscount("admin")).text(), /Discount saved/);
  assert.deepEqual(discountChanges, [{ p_id: discount.id, p_min: 3, p_max: 6, p_mode: "percentage", p_manual_only: true, p_percentage: "8.50", p_active: false, p_delete: false,
    p_validity: "date_range", p_start: "2090-12-01", p_end: "2090-12-31", p_command: "save" }]);
  assert.match(await (await get(pricingPage, "admin")).text(), /aria-label="Enable 3–6 days discount"/);
  discountForm.set("min", "10");
  discountForm.delete("max");
  discountForm.set("mode","free_every_10");
  assert.match(await (await postDiscount("admin")).text(), /Discount saved/);
  assert.equal(discountChanges.at(-1).p_percentage, "0");
  assert.equal(discountChanges.at(-1).p_mode, "free_every_10");
  assert.match(await (await get(pricingPage, "admin")).text(), /1 free day per 10 days/);
  const [saveScheduleAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "saveScheduledRate");
  const schedule = new FormData();
  for (const [key, value] of Object.entries({ name: "December Special", type: "uncovered", rate: "7.00",
    start: "2090-12-01", end: "2090-12-31", active: "on" })) schedule.set(key, value);
  const postSchedule = async role => fetch(origin + pricingPage, {
    method: "POST", redirect: "manual", body: await encodeReply([null, schedule]),
    headers: { Origin: origin, "Next-Action": saveScheduleAction, Accept: "text/x-component", cookie: sessionCookie(role) },
  });
  assert.match(await (await postSchedule("driver")).text(), /Administrator access is required/);
  assert.equal(scheduledRates.length, 0);
  assert.match(await (await postSchedule("admin")).text(), /Scheduled rate saved/);
  const statusRate = { parking_type: "covered", daily_rate: 7, start_date: "2000-01-01", end_date: "2099-12-31", is_active: true };
  scheduledRates.push(
    { ...statusRate, id: "active", name: "Active fixture" },
    { ...statusRate, id: "expired", name: "Expired fixture", end_date: "2000-12-31" },
    { ...statusRate, id: "disabled", name: "Disabled fixture", is_active: false },
  );
  const scheduleHtml = await (await get(pricingPage, "admin")).text();
  for (const [name, status] of [["December Special", "Scheduled"], ["Active fixture", "Active"],
    ["Expired fixture", "Expired"], ["Disabled fixture", "Disabled"]]) {
    assert.match(scheduleHtml, new RegExp(name + "(?:(?!</tr>).)*>" + status + "</span>"));
  }
  const [adminBookingAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "saveBooking");
  const adminBookingForm = new FormData();
  for (const [key, value] of Object.entries({
    type: "covered", start: "2033-01-03T08:00", end: "2033-01-04T08:00", name: "Two car booking",
    phone: "+60123456789", secondaryPhone: "+65 8123 4567", plate: "ABC123", model: "Myvi",
  })) adminBookingForm.set(key, value);
  const postAdminBooking = async role => fetch(origin + "/admin/bookings/" + managedBooking, {
    method: "POST", redirect: "manual", body: await encodeReply([managedBooking, managedRecord.updated_at, "", adminBookingForm]),
    headers: { Origin: origin, "Next-Action": adminBookingAction, Accept: "text/x-component", cookie: sessionCookie(role) },
  });
  assert.match(await (await postAdminBooking("driver")).text(), /Active admin access is required/);
  assert.deepEqual(adminBookingRequests, []);
  adminBookingForm.append("plate", "XYZ456");
  adminBookingForm.append("model", "Vios");
  for (const [key, value] of Object.entries({
    "departure.enabled": "on", "departure.origin": "AmanVilla Parking", "departure.destination": "KLIA T2",
    "departure.requested": "2033-01-03T08:00", "departure.passengers": "1", "departure.suitcases": "0",
  })) adminBookingForm.set(key, value);
  assert.match((await postAdminBooking("admin")).headers.get("x-action-redirect"), /\/admin\/bookings\//);
  assert.equal(adminBookingRequests[0].p_id, managedBooking);
  assert.deepEqual(adminBookingRequests[0].p_data.vehicles, [
    { id: null, plate: "ABC123", model: "Myvi" }, { id: null, plate: "XYZ456", model: "Vios" },
  ]);
  assert.equal(adminBookingRequests[0].p_data.departure.origin, "AmanVilla Parking");
  assert.equal(adminBookingRequests[0].p_data.secondaryPhone, "+6581234567");
  const [previewConfirmation] = Object.entries(references.node).find(([, record]) => record.exportedName === "reviewVehicleConfirmation");
  const [confirmBooking] = Object.entries(references.node).find(([, record]) => record.exportedName === "changeBooking");
  async function sendConfirmation(action, args) {
    return fetch(origin + "/admin/bookings/" + managedBooking, {
      method: "POST", redirect: "manual", body: await encodeReply([managedBooking, managedRecord.updated_at, ...args]),
      headers: { Origin: origin, "Next-Action": action, Accept: "text/x-component", cookie: sessionCookie("admin") },
    });
  }
  const confirmationForm = new FormData();
  confirmationForm.set("operation", "confirm");
  confirmationForm.set("confirmed", "on");
  confirmationForm.set("vehicles.return", "1.5");
  assert.match(await (await sendConfirmation(previewConfirmation, [confirmationForm])).text(), /whole number/);
  confirmationForm.set("vehicles.return", "1");
  assert.match(await (await sendConfirmation(previewConfirmation, [confirmationForm])).text(), /"singleVehicleWarnings":\["return"\]/);
  assert.ok((await sendConfirmation(confirmBooking, ["", confirmationForm])).headers.get("x-action-redirect").includes(managedBooking));
  confirmationForm.set("vehicles.return", "2");
  assert.match(await (await sendConfirmation(previewConfirmation, [confirmationForm])).text(), /"quote":null/);
  assert.ok((await sendConfirmation(confirmBooking, ["", confirmationForm])).headers.get("x-action-redirect").includes(managedBooking));
  assert.deepEqual(vehicleConfirmationRequests.map(call => call.p_vehicle_counts), [{ return: 1 }, { return: 1 }, { return: 2 }, { return: 2 }]);
  // Repricing an unpriced departure must require approval before changing the booking.
  confirmationForm.delete("vehicles.return");
  confirmationForm.set("vehicles.departure", "1");
  assert.match(await (await sendConfirmation(previewConfirmation, [confirmationForm])).text(), /"total":"50.10"/);
  confirmationForm.set("approvedQuote", JSON.stringify(revisedDeparture));
  assert.match(await (await sendConfirmation(confirmBooking, ["", confirmationForm])).text(), /approval before confirming/);
  assert.equal(vehicleConfirmationRequests.length, 5);
  confirmationForm.set("customerApproved", "on");
  assert.ok((await sendConfirmation(confirmBooking, ["", confirmationForm])).headers.get("x-action-redirect").includes(managedBooking));
  assert.deepEqual(vehicleConfirmationRequests.at(-1).p_vehicle_counts, { departure: 1 });
  assert.deepEqual(vehicleConfirmationRequests.at(-1).p_approved, revisedDeparture);
  const [recordAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "updateBookingRecord");
  async function postBookingRecord(role, operation, reference) {
    const data = new FormData();
    data.set("reference", reference);
    return fetch(origin + "/admin/bookings/" + managedBooking, {
      method: "POST", redirect: "manual",
      body: await encodeReply([managedBooking, managedRecord.updated_at, operation, "", data]),
      headers: { Origin: origin, "Next-Action": recordAction, Accept: "text/x-component", cookie: sessionCookie(role) },
    });
  }
  assert.match(await (await postBookingRecord("driver", "delete", managedRecord.reference)).text(), /Active admin access is required/);
  assert.match(await (await postBookingRecord("admin", "delete", "")).text(), /Type the current booking number/);
  assert.deepEqual(bookingRecordRequests, []);
  assert.ok((await postBookingRecord("admin", "editReference", "avp-5678")).headers.get("x-action-redirect").includes(managedBooking));
  assert.ok((await postBookingRecord("admin", "delete", managedRecord.reference)).headers.get("x-action-redirect").includes("/admin/bookings?deleted=1"));
  const common = { p_id: managedBooking, p_version: managedRecord.updated_at };
  assert.deepEqual(bookingRecordRequests, [
    { rpc: "admin_edit_booking_reference", ...common, p_reference: "AVP-5678" },
    { rpc: "admin_perform_booking_action", p_operation: "delete", ...common, p_confirmation: managedRecord.reference },
  ]);
  const attendance = new FormData();
  attendance.set("confirmed", "on");
  attendance.set("operation", "check_in");
  attendance.set("timing", "earlier");
  assert.match(await (await sendConfirmation(confirmBooking, ["", attendance])).text(), /valid date and time/);
  attendance.set("actualTime", "2025-02-29T10:05");
  assert.match(await (await sendConfirmation(confirmBooking, ["", attendance])).text(), /valid date and time/);
  attendance.set("actualTime", "2025-05-01T01:05");
  await sendConfirmation(confirmBooking, ["", attendance]);
  assert.equal(attendanceRequests.length, 1);
  assert.equal(attendanceRequests[0].p_actual, "2025-04-30T17:05:00.000Z");
  attendance.set("operation", "check_out");
  attendance.set("actualTime", "2025-05-02T14:30");
  await sendConfirmation(confirmBooking, ["", attendance]);
  assert.equal(attendanceRequests[1].p_actual, "2025-05-02T06:30:00.000Z");
  // Use the server clock even if an old input is still present.
  attendance.set("timing", "now");
  await sendConfirmation(confirmBooking, ["", attendance]);
  assert.equal(attendanceRequests[2].p_actual, null);
  const [undoAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "undoBooking");
  const [balanceAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "checkOutstandingBalance");
  const sendAction = async (role, action, args) => fetch(origin + "/admin/bookings/" + managedBooking, {
    method: "POST", redirect: "manual", body: await encodeReply(args),
    headers: { Origin: origin, "Next-Action": action, Accept: "text/x-component", cookie: sessionCookie(role) },
  });
  assert.match(await (await sendAction("admin", balanceAction, [managedBooking])).text(), /64[.]70/);
  assert.doesNotMatch(await (await sendAction("driver", balanceAction, [managedBooking])).text(), /64[.]70/);
  assert.match(await (await sendAction("driver", undoAction, [undoToken, "", attendance])).text(), /Active admin access/);
  const undone = await sendAction("admin", undoAction, [undoToken, "", attendance]);
  assert.ok(undone.headers.get("x-action-redirect").includes(managedBooking));
  assert.deepEqual(undoRequests, [{ p_token: undoToken }]);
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
  assert.match(await (await get("/driver", "driver")).text(), /End trip/);
  assert.match(await (await get("/driver", "driver")).text(), /href="tel:\+6581234567"/);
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
  assert.match(parkingHtml, /Covered 90% at peak, minimum available 10, Uncovered 1[.]5% at peak, minimum available 131/);
  assert.match(parkingHtml, /Covered 105% at peak, minimum available 0, Uncovered capacity partially unavailable/);
  const calendarCounts = [...parkingHtml.matchAll(/<a [^>]*#selected-day[^>]*>(.*?)<\/a>/gs)]
    .flatMap(cell => [...cell[1].matchAll(/<strong[^>]*>([^<]+)/g)].map(match => match[1]));
  assert.deepEqual(calendarCounts, ["10", "131", "0", "—"]);
  assert.doesNotMatch(parkingHtml, /Peak pending demand|occupancy by time|Calendar months/);
  assert.match(parkingHtml, /<a[^>]*bg-red-50[^>]*>/);
  assert.match(parkingHtml, /Change Capacity/);
  assert.match(parkingHtml, /<dialog[^>]*><form[^>]*><h2[^>]*>Choose month and year<\/h2>.*?<button[^>]*type="submit"[^>]*>View Month<\/button>.*?<\/form><\/dialog>/s);
  assert.match(parkingHtml, /<dialog[^>]*>.*Capacity history and scheduled changes.*<\/dialog>/s);
  assert.match(parkingHtml, /Number Plate/);
  assert.match(parkingHtml, /ABC5678, WXY1234/);
  assert.match(parkingHtml, /aria-label="[^"]*1 scheduled check-ins, 1 scheduled check-outs"/);
  assert.doesNotMatch(parkingHtml, /Upcoming high-demand dates|Available spaces reflect confirmed reservations/);
  assert.match(parkingHtml, /<details><summary[^>]*>Confirmed reservations occupying spaces/);
  assert.match(parkingHtml, new RegExp("/admin/bookings/" + managedBooking));
  assert.deepEqual(recordsRequests.at(-1), { p_from: "2026-11-24", p_to: "2026-11-24", p_actual: false, p_page: 1 });
  const filtered = await get("/admin/parking?day=2026-11-24&from=2026-11-25&to=2026-12-04&view=actual", "admin");
  const filteredHtml = await filtered.text();
  assert.match(filteredHtml, /<details open=""><summary[^>]*>Actual stays/);
  assert.match(filteredHtml, /Parking fixture/);
  assert.match(filteredHtml, /No check-out recorded/);
  assert.deepEqual(recordsRequests.at(-1), { p_from: "2026-11-25", p_to: "2026-12-04", p_actual: true, p_page: 1 });
  const requestCount = recordsRequests.length;
  const reversed = await get("/admin/parking?from=2026-12-01&to=2026-11-30", "admin");
  assert.match(await reversed.text(), /The end date must be on or after the start date/);
  assert.equal(recordsRequests.length,requestCount);
  const futureParking = await get("/admin/parking?month=2029-02", "admin");
  const futureParkingHtml = await futureParking.text();
  assert.match(futureParkingHtml, /February 2029/);
  assert.match(futureParkingHtml, /<input[^>]*name="month"[^>]*value="2029-02"/);
  assert.match(futureParkingHtml, /<a[^>]*href="\/admin\/parking"[^>]*>This Month<\/a>/);
  assert.equal(parkingRequests.at(-1), "2029-02-01");
  const driverParking = await get("/admin/parking?from=2026-11-01&to=2026-11-24&view=actual", "driver");
  assert.doesNotMatch(await driverParking.text(), /Number Plate|WXY1234/);

  const shuttlePath = "/admin/shuttle";
  const tabs = ["routes", "drivers", "vehicles"];
  for (const tab of tabs) {
    const legacy = await get("/admin/" + tab, "admin");
    assert.equal(legacy.status, 307);
    assert.equal(legacy.headers.get("location"), shuttlePath + "?tab=" + tab);
  }
  const shuttle = await get(shuttlePath, "admin");
  assert.match(shuttle.headers.get("cache-control"), /private.*no-store/);
  const routesPage = await shuttle.text();
  const sidebar = routesPage.match(/<aside[^>]*>.*?<\/aside>/s)?.[0];
  assert.ok(sidebar);
  assert.deepEqual([...sidebar.matchAll(/href="(\/admin[^"]*)"/g)].map(match => match[1]), [
    "/admin", "/admin", "/admin/bookings", "/admin/parking", "/admin/dispatch", shuttlePath,
    "/admin/payments", "/admin/pricing", "/admin/settings", "/admin/administrators",
  ]);
  assert.match(routesPage, /aria-current="page"[^>]*>Routes<\/a>/);
  assert.match(routesPage, /Total configured/);
  assert.match(routesPage, /tabular-nums[^>]*>2<\/span>/);
  assert.equal((routesPage.match(/tabular-nums[^>]*>1<\/span>/g) ?? []).length, 2);
  assert.doesNotMatch(routesPage, /Roster fixture|Fleet fixture|Count unavailable/);
  for (const [tab, label, excluded] of [
    ["routes", "Routes", /Roster fixture|Fleet fixture/],
    ["drivers", "Drivers", /Route origin fixture|Fleet fixture/],
    ["vehicles", "Vehicles", /Route origin fixture|Roster fixture/],
  ]) {
    const html = await (await get(shuttlePath + "?tab=" + tab, "admin")).text();
    assert.match(html, new RegExp('aria-current="page"[^>]*>' + label + '</a>'));
    assert.doesNotMatch(html, excluded);
  }
  const driversTab = await (await get(shuttlePath + "?tab=drivers", "admin")).text();
  assert.match(driversTab, /Roster fixture/);
  assert.doesNotMatch(driversTab, /Add driver/);
  const vehiclesTab = await (await get(shuttlePath + "?tab=vehicles", "admin")).text();
  assert.match(vehiclesTab, /Fleet fixture/);
  assert.match(vehiclesTab.replaceAll("<!-- -->", ""), /4 large · 0 small suitcases/);
  assert.doesNotMatch(vehiclesTab, /Open vehicle|Select vehicle/);
  const driverShuttle = await get(shuttlePath, "driver");
  if (driverShuttle.status === 307) assert.equal(new URL(driverShuttle.headers.get("location"), origin).pathname, "/driver");
  else {
    const blockedHtml = await driverShuttle.text();
    assert.match(blockedHtml, /NEXT_REDIRECT[^\n]*\/driver|url=\/driver/);
    assert.doesNotMatch(blockedHtml, /Route origin fixture/);
  }

  const driverDetailPath = "/admin/drivers/" + fleetDriver.id + "?startDate=2033-01-03&startTime=08%3A00&endDate=2033-01-03&endTime=13%3A00";
  const driverDetail = await get(driverDetailPath, "admin");
  assert.match(driverDetail.headers.get("cache-control"), /private.*no-store/);
  const driverDetailHtml = await driverDetail.text();
  for (const text of ["Roster fixture", "Send secure invitation", "Available for the complete interval"]) {
    assert.ok(driverDetailHtml.includes(text), "Driver detail is missing: " + text);
  }
  assert.match(driverDetailHtml, /href="\/admin\/shuttle\?tab=drivers"[^>]*>Back to drivers/);
  assert.doesNotMatch(await (await get(driverDetailPath, "driver")).text(), /Roster fixture/);
  const vehicleDetailPath = "/admin/vehicles/" + fleetVehicle.id;
  const legacyVehicle = await get("/admin/vehicles?vehicle=" + fleetVehicle.id + "&startDate=2033-01-03", "admin");
  assert.equal(legacyVehicle.status, 307);
  const legacyVehicleTarget = new URL(legacyVehicle.headers.get("location"), origin);
  assert.equal(legacyVehicleTarget.pathname, vehicleDetailPath);
  assert.equal(legacyVehicleTarget.searchParams.get("startDate"), "2033-01-03");
  const vehicleDetail = await get(vehicleDetailPath + "?startDate=2033-01-03&startTime=08%3A00&endDate=2033-01-03&endTime=13%3A00", "admin");
  assert.match(vehicleDetail.headers.get("cache-control"), /private.*no-store/);
  const vehicleHtml = await vehicleDetail.text();
  assert.match(vehicleHtml, /Fleet fixture.*Maintenance and unavailability/s);
  assert.match(vehicleHtml, /Available for the complete interval/);
  assert.match(vehicleHtml, /href="\/admin\/shuttle\?tab=vehicles"[^>]*>Back to vehicles/);
  assert.doesNotMatch(await (await get(vehicleDetailPath, "driver")).text(), /Fleet fixture/);

  const [manageResourceAction] = Object.entries(references.node).find(([, record]) => record.exportedName === "manageResource");
  for (const [kind, id, values, tab] of [
    ["driver", fleetDriver.id, { name: "New Driver", licence: "DL112" }, "drivers"],
    ["vehicle", fleetVehicle.id, { name: "New Van", type: "Van", plate: "ABC555", passengers: "6", suitcases: "3" }, "vehicles"],
  ]) {
    const form = new FormData();
    for (const [key, value] of Object.entries({ ...values, active: "on", operation: "save" })) form.set(key, value);
    async function postResource(path, role, editId) {
      return fetch(origin + path, {
        method: "POST", redirect: "manual",
        body: await encodeReply([kind, editId, { ok: false, message: "" }, form]),
        headers: { Origin: origin, "Next-Action": manageResourceAction, Accept: "text/x-component", cookie: sessionCookie(role) },
      });
    }
    const detail = "/admin/" + tab + "/" + id;
    const blocked = await postResource(shuttlePath + "?tab=" + tab, "driver", null);
    assert.match(await blocked.text(), /Active admin access is required|\/driver/);
    const created = await postResource(shuttlePath + "?tab=" + tab, "admin", null);
    assert.ok(created.headers.get("x-action-redirect")?.includes(detail));
    assert.match(await (await postResource(detail, "admin", id)).text(), /Changes saved/);
    assert.deepEqual(resourceSaves.filter(save => save.kind === kind).map(save => [save.p_id, save.p_name]), [
      [null, values.name], [id, values.name],
    ]);
  }

  const dispatchPath = "/admin/dispatch?view=week&from=2033-01-03&driverStart=22%3A00&driverEnd=01%3A00&job=" + dispatchTrip.id;
  const defaultDispatch = await (await get("/admin/dispatch", "admin")).text();
  assert.match(defaultDispatch, /<a[^>]*aria-current="page"[^>]*>Today<\/a>/);
  assert.match(defaultDispatch, /Tomorrow/);
  // React can stream a trip row after the rest of the page.
  assert.match(defaultDispatch, /Trips requiring action.*?All dates/s);
  const futureRow = defaultDispatch.match(/<li id="trip-00000000-0000-4000-8000-000000000890".*?<\/li>/s)?.[0];
  assert.ok(futureRow, "The default Dispatch page should include future staffing work");
  assert.match(futureRow, /AVP-FUTURE/);
  assert.match(futureRow, /from=2040-06-13[^"]*job=00000000-0000-4000-8000-000000000890/);
  assert.match(futureRow, /Assign Driver/);
  assert.equal(defaultDispatch.split('id="trip-' + dispatchTrip.id + '"').length - 1, 1);
  assert.match(defaultDispatch, /Custom Range<\/button><a[^>]*ml-auto[^>]*>Unassigned \(41\)<\/a><\/nav>/);
  assert.doesNotMatch(defaultDispatch, /Previous day|Next day|Apply filter|Advanced date range/);
  assert.equal(boardRequests.at(-1).p_from, boardRequests.at(-1).p_to);
  const boardCount = boardRequests.length;
  const queuePath = "/admin/dispatch?view=range&from=2033-01-03&to=2033-01-02&filter=needs-staffing";
  const allDates = await (await get(queuePath, "admin")).text();
  assert.match(allDates, /All dates/);
  assert.match(allDates, /aria-current="page"[^>]*>Unassigned \(41\)<\/a>/);
  assert.match(allDates, /Trips needing staffing \(41\)/);
  assert.match(allDates, /Unassigned/);
  assert.match(allDates, /filter=needs-staffing[^"]*page=2[^"]*"[^>]*>Next page/);
  assert.doesNotMatch(allDates, /Upcoming pickup fixture|Past pickup fixture|Choose an end date/);
  const nextQueue = await (await get(queuePath + "&page=2", "admin")).text();
  assert.match(nextQueue, /Partially staffed pickup fixture/);
  assert.match(nextQueue, /Understaffed/);
  assert.doesNotMatch(nextQueue, /Upcoming pickup fixture/);
  assert.equal(boardRequests.length, boardCount);
  assert.deepEqual(staffingQueueRequests, [{ p_page: 1 }, { p_page: 1 }, { p_page: 2 }]);
  const dispatch = await get(dispatchPath, "admin");
  assert.match(dispatch.headers.get("cache-control"), /private.*no-store/);
  const dispatchHtml = await dispatch.text();
  assert.doesNotMatch(dispatchHtml, /AVP-FUTURE/);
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
  const pastRow = dispatchHtml.indexOf('id="trip-' + pastDispatchTrip.id + '"');
  assert.ok(pastRow > dispatchHtml.indexOf("Past, completed and cancelled trips"));
  assert.match(dispatchHtml.slice(pastRow, dispatchHtml.indexOf("</li>", pastRow)), />Past<.*?Trip details/s);
  assert.doesNotMatch(dispatchHtml.slice(pastRow, dispatchHtml.indexOf("</li>", pastRow)), /Assign Driver/);
  const modal = dispatchHtml.match(/<dialog[^>]*id="dispatch-editor"[^>]*>.*?<\/dialog>/s)?.[0];
  assert.ok(modal, "Expected an assignment dialog separate from the trip rows");
  assert.doesNotMatch(dispatchHtml.slice(selectedTripPosition, dispatchHtml.indexOf("</li>", selectedTripPosition)), /<dialog/);
  assert.match(modal, /Assign driver &amp; vehicle/);
  assert.match(modal, /Requested pickup.*?Lobby.*?KLIA Terminal 2.*?Estimated duration \(including buffer\)<\/dt><dd>120 min<\/dd>/s);
  assert.doesNotMatch(modal, /Expected operational interval/);
  assert.match(modal, /<details class="[^"]*"><summary[^>]*>Suggested Vehicles and Capacity<\/summary>/);
  assert.doesNotMatch(modal, /Reservation vehicle plan/i);
  assert.match(modal, new RegExp(`<option[^>]*value="${fleetVehicle.id}" selected=""`));
  assert.match(modal, new RegExp(`<option[^>]*value="${dispatchProfile.id}" selected=""`));
  assert.match(modal, /<button[^>]*type="submit"[^>]*disabled=""[^>]*>Save assignment<\/button>/);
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
  const unverified = await (await get("/admin/dispatch?job=" + unverifiedDispatchTrip.id, "admin")).text();
  assert.match(unverified, /Small luggage <strong>Unknown<\/strong>/);
  assert.match(unverified, /Verify the passenger and luggage quantities/);
  assert.equal(dispatchResourceRequests.length, beforeUnconfigured);
  const existing = await (await get("/admin/dispatch?job=" + upcomingDispatchTrip.id, "admin")).text();
  assert.match(existing, new RegExp(`<option[^>]*value="${fleetDriver.id}" selected=""`));
  const slowPlan = await (await get("/admin/dispatch?job=" + slowPlanTrip.id, "admin")).text();
  assert.match(slowPlan, /<dialog[^>]*id="dispatch-editor"[^>]*>.*?AV-TEST-SLOW-PLAN.*?Refresh availability/s);
  assert.deepEqual(dispatchPlanRequests, []);

  async function sendDispatchAction(name, args, role, requestPath = dispatchPath) {
    const [action] = Object.entries(references.node).find(([, record]) => record.exportedName === name);
    return (await fetch(origin + requestPath, {
      method: "POST", redirect: "manual", body: await encodeReply(args),
      headers: { Origin: origin, "Next-Action": action, Accept: "text/x-component", cookie: sessionCookie(role) },
    })).text();
  }
  assert.match(await sendDispatchAction("checkDispatch", [dispatchTrip.id, dispatchTrip.version], "admin"), /"choices":\[\{"id":"00000000-0000-4000-8000-000000000442"/);
  assert.match(await sendDispatchAction("checkDispatch", [slowPlanTrip.id, slowPlanTrip.version], "admin"), /"choices":\[\{"id":"00000000-0000-4000-8000-000000000442"/);
  assert.doesNotMatch(dispatchHtml, /name="(?:start|end)"/);
  assert.equal(dispatchResourceRequests.at(-1).p_start, dispatchTrip.dispatch_start);
  assert.equal(dispatchResourceRequests.at(-1).p_end, dispatchTrip.dispatch_end);
  const dispatchForm = new FormData();
  for (const [key, value] of Object.entries({ start: "2033-01-03T23:00", end: "2033-01-04T01:00", driverId: fleetDriver.id,
    vehicleId: fleetVehicle.id })) dispatchForm.set(key, value);
  const dispatchArgs = [dispatchTrip.id, dispatchTrip.version, dispatchForm];
  assert.match(await sendDispatchAction("saveDispatch", dispatchArgs, "driver"), /Active admin access is required/);
  assert.equal(dispatchRequests.length, 0);
  const duplicate = new FormData();
  for (let i = 0; i < 2; i++) {
    duplicate.append("driverId", fleetDriver.id);
    duplicate.append("vehicleId", fleetVehicle.id);
  }
  assert.match(await sendDispatchAction("saveDispatch", [dispatchTrip.id, dispatchTrip.version, duplicate], "admin"), /different vehicle/);
  assert.equal(dispatchRequests.length, 0);
  assert.match(await sendDispatchAction("saveDispatch", dispatchArgs, "admin"), /Dispatch saved/);
  assert.deepEqual(dispatchRequests[0].p_pairs, [{ driver_id: fleetDriver.id, vehicle_id: fleetVehicle.id }]);
  assert.equal("p_start" in dispatchRequests[0], false);
  assert.equal("p_end" in dispatchRequests[0], false);
  assert.equal(dispatchRequests[0].p_accept_fewer, false);
  dispatchForm.set("acceptFewer","on");
  assert.match(await sendDispatchAction("saveDispatch", dispatchArgs, "admin"), /Dispatch saved/);
  assert.equal(dispatchRequests[1].p_accept_fewer,true);
  const reviewBoard = await (await get("/admin/dispatch?from=2045-06-01", "admin")).text();
  const attention = reviewBoard.slice(reviewBoard.indexOf('id="dispatch-attention"'),reviewBoard.indexOf('id="dispatch-upcoming"'));
  const upcoming = reviewBoard.slice(reviewBoard.indexOf('id="dispatch-upcoming"')).split("</section>")[0];
  assert.doesNotMatch(attention, /Partially staffed pickup fixture/);
  for (const fixture of ["Driver missing fixture","Conflict fixture","Unreviewed fixture","Reviewed delay fixture"]) {
    assert.ok(reviewBoard.includes(fixture), fixture);
    assert.ok(!upcoming.includes(fixture), fixture);
  }
  assert.match(upcoming, /Partially staffed pickup fixture.*?assigned · Reviewed.*?bg-amber-50[^>]*>Understaffed<.*?Trip details/s);
  const savedDispatch = await (await get("/admin/dispatch?view=week&from=2033-01-03&notice=assignment-saved", "admin")).text();
  assert.match(savedDispatch, /role="status"[^>]*>.*?Assignment saved/s);
  assert.doesNotMatch(savedDispatch, /id="dispatch-editor"/);

  const tripsExportPath = "/api/admin/dispatch/export?from=2039-01-02&to=2039-01-02";
  assert.equal((await get(tripsExportPath)).status, 401);
  assert.equal((await get(tripsExportPath, "driver")).status, 403);
  assert.equal((await get(tripsExportPath + "&filter=invalid", "admin")).status, 400);
  assert.equal((await get(tripsExportPath + "&filter=conflicts", "admin")).status, 404);
  const exportDay = "/admin/dispatch?view=day&from=2039-01-02";
  const firstPage = await (await get(exportDay, "admin")).text();
  const secondPage = await (await get(exportDay + "&page=2", "admin")).text();
  assert.match(firstPage, /Export PDF/);
  assert.doesNotMatch(firstPage, /AVP-000744/);
  assert.match(secondPage, /AVP-000744/);
  const noMatches = await (await get(exportDay + "&filter=conflicts", "admin")).text();
  assert.match(noMatches, /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Export PDF<\/button>/s);

  async function verifyTripsPdf(from, to, filter = "") {
    const response = await get(`/api/admin/dispatch/export?from=${from}&to=${to}&filter=${filter}`, "admin");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/pdf");
    assert.match(response.headers.get("cache-control"), /private.*no-store/);
    assert.equal(response.headers.get("content-disposition"), `attachment; filename="AmanVilla_Shuttle_Trips_${from}${from === to ? "" : `_to_${to}`}.pdf"`);
    return extractText(await getDocumentProxy(new Uint8Array(await response.arrayBuffer())), { mergePages: true });
  }
  const reviewedPdf = await verifyTripsPdf("2045-06-01","2045-06-01","partial");
  assert.match(reviewedPdf.text.replace(/\s/g, ""), /Understaffed/);
  const oneDay = await verifyTripsPdf("2039-01-02", "2039-01-02", "full");
  assert.ok(oneDay.totalPages > 1);
  assert.match(oneDay.text, /Malaysia time/);
  assert.match(oneDay.text, /Passengers.*?Large\s+bags.*?Small\s+bags.*?Drivers.*?Vehicles \/ plates/s);
  assert.match(oneDay.text, /Departure.*?MH 200/s);
  assert.match(oneDay.text, /陈小明/);
  assert.match(oneDay.text, /Second Driver.*?VAN002/s);
  assert.match(oneDay.text, /3 Jan 2039/);
  assert.deepEqual([...oneDay.text.matchAll(/AVP-\d{6}/g)].map(match => match[0]),
    Array.from({ length: 45 }, (_, i) => `AVP-${String(700 + i).padStart(6, "0")}`));
  const tomorrowReport = await verifyTripsPdf("2039-01-03", "2039-01-03");
  assert.deepEqual(tomorrowReport.text.match(/AVP-\d{6}/g), ["AVP-000750"]);
  const weekReport = await verifyTripsPdf("2039-01-02", "2039-01-08");
  assert.equal(weekReport.text.match(/AVP-\d{6}/g).length, 46);
  assert.match(weekReport.text, /8 January 2039/);

  const routeRow = routesPage.match(/<tr role="row"[^>]*>(?:(?!<tr[ >]).)*?aria-label="Edit Route origin fixture to Route destination fixture"(?:(?!<tr[ >]).)*?<\/tr>/s);
  assert.ok(routeRow, "Saved route row is missing");
  assert.match(routeRow[0], /25 min.*10 min.*Not configured/s);
  assert.match(routeRow[0], /aria-label="Disable Route origin fixture to Route destination fixture"/);
  assert.match(routesPage, /RM 0\.00/);
  assert.match(routesPage, /Manage locations/);
  assert.doesNotMatch(routeRow[0], /name="(?:duration|buffer|fare)"/);
  const editTiming = new FormData();
  editTiming.set("duration", "40");
  editTiming.set("buffer", "5");
  editTiming.set("fare", "32.50");
  async function sendRouteAction(name, args) {
    const [action] = Object.entries(references.node).find(([, record]) => record.exportedName === name);
    return (await fetch(origin + shuttlePath + "?tab=routes", {
      method: "POST", body: await encodeReply(args),
      headers: { Origin: origin, "Next-Action": action, Accept: "text/x-component", cookie: sessionCookie("admin") },
    })).text();
  }
  assert.match(await sendRouteAction("saveRouteSettings", [routeFixture.id, editTiming]), /Changes saved/);
  assert.match(await sendRouteAction("setRouteActive", [routeFixture.id, false]), /Changes saved/);
  assert.deepEqual(routeUpdates, [{ estimated_duration_minutes: 40, buffer_minutes: 5, fare_myr: "32.50" }, { is_active: false }]);
  editTiming.set("origin", routeFixture.origin);
  editTiming.set("destination", routeFixture.destination);
  editTiming.set("active", "on");
  assert.match(await sendRouteAction("saveRoute", [editTiming]), /Route added/);
  assert.deepEqual(routeCreates, [{
    origin: routeFixture.origin, destination: routeFixture.destination,
    estimated_duration_minutes: 40, buffer_minutes: 5, fare_myr: "32.50", is_active: true,
  }]);
  const locationForm = new FormData();
  locationForm.set("name", "New Terminal");
  locationForm.set("airport", "on");
  assert.match(await sendRouteAction("addLocation", [locationForm]), /Location added/);
  assert.deepEqual(locationCreates, [{ name: "New Terminal", is_airport: true }]);
});
