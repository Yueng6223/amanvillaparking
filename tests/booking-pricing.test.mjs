import assert from "node:assert/strict";
import test from "node:test";
import { bookingDayTone } from "../src/lib/parking/calendar.ts";
import { loadPricePreview } from "../src/lib/booking/price-preview.ts";

test("booking calendar uses gap-free occupancy thresholds", () => {
  const tone = percent => bookingDayTone({ day: "2044-03-01", percent, remaining: 100 - percent, closed: false });
  assert.deepEqual([49, 49.99, 50, 85, 85.01, 86, 98.99, 99, 100].map(tone),
    ["low", "low", "medium", "medium", "high", "high", "high", "closed", "closed"]);
});

test("an aborted parking quote cannot replace the current quote, even when the input returns to the same value", async () => {
  const { promise, resolve } = Promise.withResolvers();
  const previous = new AbortController();
  const current = new AbortController();
  const shown = [];
  const stale = loadPricePreview("type=covered", previous.signal, result => shown.push(result), () => promise);
  previous.abort();
  await loadPricePreview("type=covered", current.signal, result => shown.push(result),
    async () => Response.json({ quote: { total: "18.00" } }));
  resolve(Response.json({ quote: { total: "20.00" } }));
  await stale;
  assert.deepEqual(shown, [{ data: { quote: { total: "18.00" } } }]);
});
