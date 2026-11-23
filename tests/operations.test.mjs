import assert from "node:assert/strict";
import test from "node:test";
import { dashboardDates, dashboardHref, dashboardPageDates, driverWindow, weekStart } from "../src/lib/operations/dates.ts";
import { malaysiaDate } from "../src/lib/parking/calendar.ts";

test("operations dates use Malaysia midnight and inclusive Monday-to-Sunday bounds", () => {
  const today = malaysiaDate(new Date("2032-01-31T16:00:00Z"));
  assert.equal(today, "2032-02-01");
  assert.deepEqual(dashboardDates(today, "day"), { from: today, to: today, week: "2032-01-26", day: today });
  assert.deepEqual(dashboardDates(today, "week"), { from: "2032-01-26", to: today, week: "2032-01-26", day: today });
  assert.equal(weekStart("2032-03-01"), "2032-03-01");
});

test("explicit dates remain selected and URLs carry only the view and date", () => {
  assert.deepEqual(dashboardDates("2032-02-01", "week", "2032-03-02"), {
    from: "2032-03-01", to: "2032-03-07", week: "2032-03-01", day: "2032-03-02",
  });
  assert.equal(dashboardDates("2032-02-01", "day", "2032-02-02").day, "2032-02-02");
  assert.equal(dashboardHref("week", "2032-03-02"), "/admin?view=week&date=2032-03-02");
  assert.equal(dashboardHref("day", "2032-03-02"), "/admin?date=2032-03-02");
  assert.equal(dashboardHref("day"), "/admin");
});

test("dispatch allows overnight availability windows", () => {
  assert.deepEqual(driverWindow("22:00", "01:00"), { start: "22:00", end: "01:00", overnight: true });
  assert.equal(driverWindow("22:00", "22:00"), null);
  assert.equal(driverWindow("24:00", "01:00"), null);
});

test("rolling and custom ranges include both endpoints and page long ranges by date", () => {
  const today = "2032-01-30";
  assert.equal(dashboardDates(today, "next7").from, today);
  assert.equal(dashboardDates(today, "next7").to, "2032-02-05");
  const range = dashboardDates(today, "custom", "2032-01-31", "2032-02-16");
  assert.equal(range.from, "2032-01-31");
  assert.equal(range.to, "2032-02-16");
  assert.deepEqual(dashboardPageDates(range.from, range.to, 2), {
    dates: ["2032-02-14", "2032-02-15", "2032-02-16"], page: 2, pages: 2,
  });
  assert.equal(dashboardHref("custom", range.from, range.to, 2), "/admin?view=custom&from=2032-01-31&to=2032-02-16&page=2");
});
