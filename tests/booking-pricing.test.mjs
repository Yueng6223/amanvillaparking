import assert from "node:assert/strict";
import test from "node:test";
import { bookingDayTone } from "../src/lib/parking/calendar.ts";

test("booking calendar uses gap-free occupancy thresholds", () => {
  const tone = percent => bookingDayTone({ day: "2044-03-01", percent, remaining: 100 - percent, closed: false });
  assert.deepEqual([49, 49.99, 50, 85, 85.01, 86, 98.99, 99, 100].map(tone),
    ["low", "low", "medium", "medium", "high", "high", "high", "closed", "closed"]);
});
