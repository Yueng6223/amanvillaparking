import assert from "node:assert/strict";
import test from "node:test";
import { calendarOccupancyTone, isCalendarDate, malaysiaDate, monthGridOffset, parkingSelection, segmentTime, shiftMonth } from "../src/lib/parking/calendar.ts";

test("selects the Malaysian local date at midnight and handles month rollover", () => {
  const midnight = new Date("2032-01-31T16:00:00.000Z");
  assert.equal(malaysiaDate(new Date(midnight.getTime() - 1)), "2032-01-31");
  assert.equal(malaysiaDate(midnight), "2032-02-01");
  assert.deepEqual(parkingSelection("", "", midnight), { month: "2032-02", day: "2032-02-01", today: "2032-02-01" });
  assert.deepEqual(parkingSelection("2032-01", "2032-02-02", midnight), { month: "2032-01", day: "2032-01-01", today: "2032-02-01" });
  assert.equal(segmentTime(midnight.toISOString(), "2032-01-31"), "24:00");
  assert.equal(segmentTime(midnight.toISOString(), "2032-02-01"), "00:00");
});

test("validates dates and handles leap days and Monday-first calendar grids", () => {
  assert.equal(isCalendarDate("2032-02-29"), true);
  assert.equal(isCalendarDate("2031-02-29"), false);
  assert.equal(isCalendarDate("0000-01-01"), false);
  assert.equal(shiftMonth("2032-12", 1), "2033-01");
  assert.equal(shiftMonth("2033-01", -1), "2032-12");
  assert.equal(monthGridOffset("2032-03"), 0);
  assert.equal(monthGridOffset("2032-02"), 6);
});

test("colors calendar dates at the exact occupancy thresholds", () => {
  assert.equal(calendarOccupancyTone(49.9), "low");
  assert.equal(calendarOccupancyTone(50), "medium");
  assert.equal(calendarOccupancyTone(85), "medium");
  assert.equal(calendarOccupancyTone(85.1), "high");
  assert.equal(calendarOccupancyTone(null), "unknown");
});
