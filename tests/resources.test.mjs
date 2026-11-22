import assert from "node:assert/strict";
import test from "node:test";
import { resourceInterval } from "../src/lib/resources/model.ts";

test("validates complete Malaysia-time intervals without inferring a duration", () => {
  assert.deepEqual(resourceInterval("2033-01-03T23:30", "2033-01-05T01:05"), {
    start: "2033-01-03T15:30:00.000Z", end: "2033-01-04T17:05:00.000Z",
  });
  for (const [start, end] of [
    ["", "2033-01-05T01:05"], ["2033-01-03T23:30", ""],
    ["2033-02-30T10:00", "2033-03-03T10:00"], ["2033-01-03T24:00", "2033-01-04T10:00"],
    ["2033-01-05T01:05", "2033-01-05T01:05"], ["2033-01-05T02:00", "2033-01-05T01:05"],
  ]) assert.equal(resourceInterval(start, end), null);
});
