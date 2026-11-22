export const datePresets = {
  today: "Today", tomorrow: "Tomorrow", next7: "Next 7 days", week: "This week", custom: "Custom range",
} as const;
export type DatePreset = keyof typeof datePresets;

export function addDays(date: string, count: number) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}

export function weekStart(date: string) {
  const day = new Date(date + "T00:00:00Z").getUTCDay();
  return addDays(date, -((day + 6) % 7));
}

export function operationsDates(today: string, preset: DatePreset, options?: { from?: string; to?: string; day?: string; week?: string }) {
  let from = today;
  let to = today;
  if (preset === "tomorrow") from = to = addDays(today, 1);
  if (preset === "next7") to = addDays(today, 6);
  if (preset === "week") {
    from = weekStart(today);
    to = addDays(from, 6);
  }
  if (preset === "custom") {
    from = options?.from ?? today;
    to = options?.to ?? from;
  }
  const preferredDay = options?.day ?? (today >= from && today <= to ? today : from);
  const week = weekStart(options?.week ?? preferredDay);
  const weekEnd = addDays(week, 6);
  const day = preferredDay < week || preferredDay > weekEnd ? week : preferredDay;
  return { from, to, week, weekEnd, day };
}

export function driverWindow(start: string, end: string) {
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  return clock.test(start) && clock.test(end) && start !== end
    ? { start, end, overnight: end < start } : null;
}
