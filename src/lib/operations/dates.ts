export function addDays(date: string, count: number) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}

export function weekStart(date: string) {
  const day = new Date(date + "T00:00:00Z").getUTCDay();
  return addDays(date, -((day + 6) % 7));
}

export type DashboardView = "day" | "week" | "next7" | "custom";
const datesPerPage = 14;

export function dashboardDates(today: string, view: DashboardView, selected?: string, through?: string) {
  const day = selected ?? today;
  const week = weekStart(day);
  const from = view === "week" ? week : day;
  const to = view === "week" ? addDays(week, 6) : view === "next7" ? addDays(day, 6) : view === "custom" ? through ?? day : day;
  return { day, week, from, to };
}

export function dashboardPageDates(from: string, to: string, requested: number) {
  const total = (Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000 + 1;
  const pages = Math.max(1, Math.ceil(total / datesPerPage));
  const page = Math.max(1, Math.min(requested, pages));
  const offset = (page - 1) * datesPerPage;
  const dates = Array.from({ length: Math.max(0, Math.min(datesPerPage, total - offset)) },
    (_, index) => addDays(from, offset + index));
  return { dates, page, pages };
}

export function dashboardHref(view: DashboardView, date?: string, to?: string, page = 1) {
  const query = new URLSearchParams();
  if (view !== "day") query.set("view", view);
  if (date) query.set(view === "custom" ? "from" : "date", date);
  if (view === "custom" && to) query.set("to", to);
  if (page > 1) query.set("page", String(page));
  return query.size ? "/admin?" + query.toString() : "/admin";
}

export function driverWindow(start: string, end: string) {
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  return clock.test(start) && clock.test(end) && start !== end
    ? { start, end, overnight: end < start } : null;
}
