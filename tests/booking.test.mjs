import assert from "node:assert/strict";
import test from "node:test";
import { validateBooking } from "../src/lib/booking/validation.ts";

const parking = { id: "parking", name: "AmanVilla Parking", is_airport: false };
const terminal = { id: "t2", name: "KLIA T2", is_airport: true };
const station = { id: "erl", name: "ERL Salak Tinggi", is_airport: false };
const routes = [
  { id: "outbound", origin: parking, destination: terminal, estimated_duration_minutes: 24, buffer_minutes: 10 },
  { id: "inbound", origin: terminal, destination: parking, estimated_duration_minutes: 24, buffer_minutes: 10 },
  { id: "station-return", origin: station, destination: parking, estimated_duration_minutes: 12, buffer_minutes: 5 },
];

const now = Date.parse("2026-01-01T00:00:00Z");
function form() {
  const input = new FormData();
  for (const [key, value] of Object.entries({
    name: "Nur Aisyah", phone: "012-345 6789", parkingType: "covered", spaces: "1",
    start: "2026-02-01T09:00", end: "2026-02-05T21:00", plate: "ABC 2345", model: "Myvi",
    departure: "no", return: "no",
  })) input.set(key, value);
  return input;
}

test("validates Malaysian details, normalizes dates, and requires consent on submission", () => {
  const input = form();
  const review = validateBooking(input, now);
  assert.equal(review.ok, true);
  assert.equal(review.booking.phone, "+60123456789");
  assert.equal(review.booking.email, null);
  assert.equal(review.booking.start, "2026-02-01T01:00:00.000Z");
  assert.deepEqual(review.booking.vehicles, [{ plate: "ABC2345", model: "Myvi" }]);
  assert.deepEqual(validateBooking(input, now, true), { ok: false, error: "terms" });
  input.set("accept", "on");
  assert.equal(validateBooking(input, now, true).ok, true);
});

test("accepts separate dates and half-hour times and rejects off-slot times", () => {
  const input = form();
  input.set("startDate", "2026-02-01");
  input.set("startTime", "09:30");
  assert.equal(validateBooking(input, now).booking.start, "2026-02-01T01:30:00.000Z");
  input.set("startTime", "09:15");
  assert.deepEqual(validateBooking(input, now), { ok: false, error: "parking" });
  input.set("startTime", "");
  assert.deepEqual(validateBooking(input, now), { ok: false, error: "parking" });
});

test("rejects impossible dates, extra or duplicate vehicles, and invalid shuttle counts", () => {
  const cases = [
    ["parking", input => input.set("start", "2026-02-30T09:00")],
    ["parking", input => input.set("end", "2026-02-01T08:00")],
    ["vehicles", input => input.set("spaces", "2")],
    ["vehicles", input => {
      input.set("spaces", "2");
      input.append("plate", "abc-2345");
      input.append("model", "Vios");
    }],
    ["departure", input => {
      input.set("departure", "yes");
      input.set("departureLocation", "KLIA Terminal 1");
      input.set("departurePickup", "2026-02-01T10:00");
      input.set("departurePassengers", "0");
      input.set("departureSuitcases", "1");
    }],
  ];
  for (const [error, mutate] of cases) {
    const input = form();
    mutate(input);
    assert.deepEqual(validateBooking(input, now), { ok: false, error });
  }
});

test("validates independent shuttle legs and ignores disabled shuttle fields", () => {
  const input = form();
  input.set("departurePickup", "nonsense");
  for (const [key, value] of Object.entries({
    return: "yes", returnOrigin: "t2", returnDestination: "parking", returnPickup: "2026-02-05T19:30",
    returnPassengers: "3", returnSuitcases: "0", returnFlight: "MH 123", returnNotes: "One stroller",
  })) input.set(key, value);
  const result = validateBooking(input, now, false, routes);
  assert.equal(result.booking.departure, null);
  assert.deepEqual(result.booking.return, {
    routeId: "inbound", origin: "KLIA T2", destination: "AmanVilla Parking",
    estimatedEnd: "2026-02-05T11:54:00.000Z", pickup: "2026-02-05T11:30:00.000Z",
    passengers: 3, suitcases: 0, flight: "MH123", notes: "One stroller",
  });
  input.set("returnOrigin", "erl");
  assert.equal(validateBooking(input, now, false, routes).booking.return.flight, "MH123");
  input.set("returnFlight", "Invalid");
  assert.deepEqual(validateBooking(input, now, false, routes), { ok: false, error: "return" });
  input.delete("returnFlight");
  assert.equal(validateBooking(input, now, false, routes).booking.return.flight, null);
  input.set("returnDestination", "t2");
  assert.deepEqual(validateBooking(input, now, false, routes), { ok: false, error: "return" });
});

test("accepts an optional departure flight number", () => {
  const input = form();
  for (const [key, value] of Object.entries({
    departure: "yes", departureOrigin: "parking", departureDestination: "t2",
    departurePickup: "2026-02-01T11:00", departurePassengers: "1", departureSuitcases: "0",
    departureFlight: "mh 123",
  })) input.set(key, value);
  assert.equal(validateBooking(input, now, false, routes).booking.departure.flight, "MH123");
});

test("departure starts at AmanVilla Parking and rejects destinations without a route from there", () => {
  const input = form();
  for (const [key, value] of Object.entries({
    departure: "yes", departureDestination: "t2", departurePickup: "2026-02-01T11:00",
    departurePassengers: "1", departureSuitcases: "0",
  })) input.set(key, value);
  assert.equal(validateBooking(input, now, false, routes).booking.departure.origin, "AmanVilla Parking");
  input.set("departureOrigin", "t2");
  input.set("departureDestination", "parking");
  assert.deepEqual(validateBooking(input, now, false, routes), { ok: false, error: "departure" });
});
