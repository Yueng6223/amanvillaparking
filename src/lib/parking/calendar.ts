const localDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit",
});
const localTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const monthName = new Intl.DateTimeFormat("en-MY", { month: "long", year: "numeric", timeZone: "UTC" });
const dayName = new Intl.DateTimeFormat("en-MY", { dateStyle: "full", timeZone: "UTC" });

export const highOccupancy = 85;

export function calendarOccupancyTone(percent: number | null) {
  if (percent === null) return "unknown";
  if (percent < 50) return "low";
  return percent > highOccupancy ? "high" : "medium";
}

export function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function malaysiaDate(value: Date) {
  const parts = localDate.formatToParts(value);
  return ["year", "month", "day"].map(part => parts.find(value => value.type === part)?.value.padStart(part === "year" ? 4 : 2, "0")).join("-");
}

export function parkingSelection(month: string, day: string, now: Date) {
  const today = malaysiaDate(now);
  const validDay = isCalendarDate(day);
  const selectedMonth = /^\d{4}-\d{2}$/.test(month) && isCalendarDate(month + "-01")
    ? month : validDay ? day.slice(0, 7) : today.slice(0, 7);
  const selectedDay = validDay && day.startsWith(selectedMonth + "-") ? day
    : today.startsWith(selectedMonth + "-") ? today : selectedMonth + "-01";
  return { month: selectedMonth, day: selectedDay, today };
}

export function shiftMonth(month: string, by: number) {
  const date = new Date(month + "-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + by);
  const result = date.toISOString().slice(0, 7);
  return isCalendarDate(result + "-01") ? result : null;
}

export function monthGridOffset(month: string) {
  return (new Date(month + "-01T00:00:00Z").getUTCDay() + 6) % 7;
}

export function monthLabel(month: string) {
  return monthName.format(new Date(month + "-01T00:00:00Z"));
}

export function dayLabel(day: string) {
  return dayName.format(new Date(day + "T00:00:00Z"));
}

export function segmentTime(timestamp: string, day: string) {
  const date = new Date(timestamp);
  return malaysiaDate(date) !== day ? "24:00" : localTime.format(date);
}

export type CalendarDay = { day: string; remaining: number; percent: number; closed: boolean };

export function bookingDayTone(day: CalendarDay) {
  if (day.closed || day.percent >= 99) return "closed";
  if (day.percent < 50) return "low";
  return day.percent > 85 ? "high" : "medium";
}
