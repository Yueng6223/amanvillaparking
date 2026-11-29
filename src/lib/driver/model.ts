export const progressLabels = {
  assigned: "Assigned", on_the_way: "In progress", arrived: "In progress",
  passenger_picked_up: "In progress", completed: "Completed",
} as const;
export type DriverProgress = keyof typeof progressLabels;
export type TripState = "active" | "completed" | "reassigned" | "cancelled" | "unavailable";
export type ScheduleView = "today" | "tomorrow" | "week";

export const progressNext: Record<DriverProgress, "on_the_way" | "completed" | null> = {
  assigned: "on_the_way", on_the_way: "completed", arrived: "completed",
  passenger_picked_up: "completed", completed: null,
};

export type DriverJob = {
  booking_reference?: string | null;
  transfer_preference?: import("@/lib/booking/transfers").TransferPreference | null;
  direction?: import("@/lib/booking/transfers").ShuttleDirection | null;
  quoted_vehicle_count?: number | null;
  id: string;
  assignment_id: string;
  state: TripState;
  progress: DriverProgress;
  scheduled_pickup_at: string;
  expected_end_at: string;
  overdue?: boolean;
  pickup_location: string | null;
  destination: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_secondary_phone: string | null;
  passengers: number | null;
  suitcases: number | null;
  small_suitcases?: number | null;
  flight: string | null;
  vehicle_name: string | null;
  vehicle_plate: string | null;
  other_drivers: string[];
};

export type DriverSchedule = { today: string; jobs: DriverJob[] };

export function contactLinks(phone: string | null) {
  const normalized = phone?.trim().replace(/[\s().-]/g, "") ?? "";
  const international = normalized.startsWith("+") ? normalized
    : normalized.startsWith("00") ? "+" + normalized.slice(2)
    : normalized.startsWith("0") ? "+60" + normalized.slice(1)
    : normalized.startsWith("60") ? "+" + normalized : "";
  return /^\+[1-9]\d{6,14}$/.test(international)
    ? { call: "tel:" + international, whatsapp: "https://wa.me/" + international.slice(1) } : null;
}

export function tripsInWindow(schedule: DriverSchedule, view: ScheduleView) {
  const midnight = Date.parse(schedule.today + "T00:00:00+08:00");
  const day = 86400000;
  const start = midnight + (view === "tomorrow" ? day : 0);
  const end = midnight + (view === "week" ? 7 : view === "tomorrow" ? 2 : 1) * day;
  return schedule.jobs.filter(job => (job.overdue && view !== "tomorrow")
    || (Date.parse(job.scheduled_pickup_at) < end && Date.parse(job.expected_end_at) > start));
}
