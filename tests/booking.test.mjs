import assert from "node:assert/strict";
import test from "node:test";
import { validateBooking } from "../src/lib/booking/validation.ts";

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
    return: "yes", returnLocation: "KLIA Terminal 2", returnPickup: "2026-02-05T19:30",
    returnPassengers: "3", returnSuitcases: "0", returnFlight: "MH 123", returnNotes: "One stroller",
  })) input.set(key, value);
  const result = validateBooking(input, now);
  assert.equal(result.booking.departure, null);
  assert.deepEqual(result.booking.return, {
    location: "KLIA Terminal 2", pickup: "2026-02-05T11:30:00.000Z",
    passengers: 3, suitcases: 0, flight: "MH123", notes: "One stroller",
  });
  input.set("returnLocation", "ERL Salak Tinggi");
  assert.deepEqual(validateBooking(input, now), { ok: false, error: "return" });
});
