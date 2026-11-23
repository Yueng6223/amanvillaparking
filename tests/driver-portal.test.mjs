import assert from "node:assert/strict";
import test from "node:test";
import { contactLinks, progressNext, tripsInWindow } from "../src/lib/driver/model.ts";

test("driver contact shortcuts normalize MYT customer phone records without allowing injected URLs", () => {
  assert.deepEqual(contactLinks("012-345 6789"), { call: "tel:+60123456789", whatsapp: "https://wa.me/60123456789" });
  assert.deepEqual(contactLinks("0060 12 3456789"), contactLinks("+60 (12) 3456789"));
  assert.equal(contactLinks("javascript:open()"), null);
  assert.equal(contactLinks("+60123456789?body=unexpected"), null);
});

test("driver schedules use half-open Malaysia day boundaries across midnight", () => {
  const trips = [
    { id: "overdue", overdue: true, scheduled_pickup_at: "2033-01-02T20:00:00+08:00", expected_end_at: "2033-01-02T22:00:00+08:00" },
    { id: "overnight", scheduled_pickup_at: "2033-01-03T23:00:00+08:00", expected_end_at: "2033-01-04T02:00:00+08:00" },
    { id: "midnight", scheduled_pickup_at: "2033-01-04T00:00:00+08:00", expected_end_at: "2033-01-04T01:00:00+08:00" },
    { id: "next_week", scheduled_pickup_at: "2033-01-10T00:00:00+08:00", expected_end_at: "2033-01-10T01:00:00+08:00" },
  ];
  const schedule = { today: "2033-01-03", jobs: trips };
  assert.deepEqual(tripsInWindow(schedule, "today").map(job => job.id), ["overdue", "overnight"]);
  assert.deepEqual(tripsInWindow(schedule, "tomorrow").map(job => job.id), ["overnight", "midnight"]);
  assert.deepEqual(tripsInWindow(schedule, "week").map(job => job.id), ["overdue", "overnight", "midnight"]);
});

test("drivers start and end trips in two actions, including legacy in-progress trips", () => {
  assert.deepEqual(progressNext, {
    assigned: "on_the_way", on_the_way: "completed", arrived: "completed",
    passenger_picked_up: "completed", completed: null,
  });
});
