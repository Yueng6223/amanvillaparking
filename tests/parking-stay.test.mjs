import assert from "node:assert/strict";
import test from "node:test";
import { loadParkingPlan } from "../src/lib/parking/stay.ts";

function fixture(overrides = {}) {
  const requests = [];
  const fetch = async url => {
    const params = new URL(url, "https://example.test").searchParams;
    const month = params.get("month");
    const type = params.get("type");
    requests.push([month, type]);
    const days = new Date(month + "-01T00:00Z");
    const rows = [];
    while (days.toISOString().startsWith(month)) {
      const day = days.toISOString().slice(0, 10);
      const remaining = overrides[type]?.[day] ?? 10;
      rows.push({ day, remaining, percent: remaining === 0 ? 100 : 50, closed: remaining === 0 });
      days.setUTCDate(days.getUTCDate() + 1);
    }
    return Response.json(rows);
  };
  return { fetch, requests };
}

const signal = new AbortController().signal;
const range = (first, last, value) => ({ first, last, value });

test("14–23 December includes the exit date and groups the four full days in the middle", async () => {
  const { fetch } = fixture({ covered: { "2026-12-15": 0, "2026-12-16": 0, "2026-12-17": 0, "2026-12-18": 0 } });
  const result = await loadParkingPlan("2026-12-14", "2026-12-23", "covered", 1, signal, fetch);
  assert.deepEqual(result.conflicts, [range("2026-12-15", "2026-12-18", "full")]);
  assert.deepEqual(result.suggestion, [
    range("2026-12-14", "2026-12-14", "covered"),
    range("2026-12-15", "2026-12-18", "uncovered"),
    range("2026-12-19", "2026-12-23", "covered"),
  ]);
});

test("checks each month and skips fallback requests where all spaces are available", async () => {
  const { fetch, requests } = fixture({ uncovered: { "2027-01-15": 1 } });
  const result = await loadParkingPlan("2026-12-30", "2027-02-02", "uncovered", 2, signal, fetch);
  assert.deepEqual(requests, [["2026-12", "uncovered"], ["2027-01", "uncovered"], ["2027-01", "covered"], ["2027-02", "uncovered"]]);
  assert.deepEqual(result.conflicts, [range("2027-01-15", "2027-01-15", "short")]);
  assert.equal(result.suggestion[1].value, "covered");
  const one = await loadParkingPlan("2027-01-15", "2027-01-15", "uncovered", 1, signal, fetch);
  assert.deepEqual(one.conflicts, []);
  assert.deepEqual(one.suggestion, []);
});

test("one fallback shortage invalidates the whole suggestion, including across month boundaries", async () => {
  const { fetch } = fixture({
    covered: { "2028-02-29": 0, "2028-03-01": 0, "2028-03-03": 0 },
    uncovered: { "2028-03-03": 1 },
  });
  const result = await loadParkingPlan("2028-02-28", "2028-03-03", "covered", 2, signal, fetch);
  assert.deepEqual(result.conflicts, [range("2028-02-29", "2028-03-01", "full"), range("2028-03-03", "2028-03-03", "full")]);
  assert.deepEqual(result.blocked, [range("2028-03-03", "2028-03-03", "short")]);
  assert.deepEqual(result.suggestion, []);
});

test("99% closure is distinct from zero spaces and an unverified alternative is never suggested", async () => {
  const day = "2027-01-01";
  const fetch = async url => url.includes("uncovered") ? new Response(null, { status: 503 })
    : Response.json([{ day, percent: 99, remaining: 1, closed: true }]);
  const result = await loadParkingPlan(day, day, "covered", 1, signal, fetch);
  assert.deepEqual(result.conflicts, [range(day, day, "closed")]);
  assert.equal(result.alternativeError, true);
  assert.deepEqual(result.suggestion, []);
  await assert.rejects(loadParkingPlan(day, day, "covered", 1, signal, async () => Response.json([])), /Incomplete calendar/);
  await assert.rejects(loadParkingPlan(day, day, "covered", 1, AbortSignal.abort(), fetch), { name: "AbortError" });
});
