import assert from "node:assert/strict";
import test from "node:test";
import { driverWindow, operationsDates, weekStart } from "../src/lib/operations/dates.ts";
import { malaysiaDate } from "../src/lib/parking/calendar.ts";

test("operations presets use Malaysia midnight and inclusive rolling and Monday-to-Sunday bounds", () => {
  const today = malaysiaDate(new Date("2032-01-31T16:00:00Z"));
  assert.equal(today, "2032-02-01");
  assert.deepEqual(operationsDates(today, "today"), { from: today, to: today, week: "2032-01-26", weekEnd: today, day: today });
  assert.equal(operationsDates(today, "tomorrow").day, "2032-02-02");
  assert.equal(operationsDates(today, "next7").to, "2032-02-07");
  assert.equal(operationsDates(today, "week").from, "2032-01-26");
  assert.equal(operationsDates(today, "week").to, today);
  assert.equal(weekStart("2032-03-01"), "2032-03-01");
});

test("custom ranges keep the selected planner date and allow overnight availability windows", () => {
  assert.deepEqual(operationsDates("2032-02-01", "custom", {
    from: "2032-02-29", to: "2032-03-04", day: "2032-03-02",
  }), { from: "2032-02-29", to: "2032-03-04", week: "2032-03-01", weekEnd: "2032-03-07", day: "2032-03-02" });
  assert.deepEqual(driverWindow("22:00", "01:00"), { start: "22:00", end: "01:00", overnight: true });
  assert.equal(driverWindow("22:00", "22:00"), null);
  assert.equal(driverWindow("24:00", "01:00"), null);
});
