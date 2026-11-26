export type ResourceKind = "driver" | "vehicle";
export const daysOfWeek = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const resourceIssues = {
  inactive: "Inactive resource",
  unavailable: "Unavailable during this time",
  working_hours: "Outside working hours",
  assigned: "Already assigned during this time",
  invalid_interval: "Invalid time interval",
} as const;
export type ResourceIssue = keyof typeof resourceIssues;

export type Driver = {
  id: string;
  full_name: string;
  phone: string | null;
  licence_number: string;
  is_active: boolean;
  profile_id: string | null;
  email?: string | null;
};

export type Vehicle = {
  id: string;
  name: string;
  registration_number: string;
  vehicle_type: string;
  passenger_capacity: number;
  large_suitcase_capacity: number;
  small_suitcase_capacity: number;
  is_active: boolean;
};

export type VehicleCapacityProfile = Pick<Vehicle, "id" | "name" | "passenger_capacity" | "large_suitcase_capacity" | "small_suitcase_capacity" | "is_active">;

export type ResourceOption = {
  id: string;
  name: string;
  detail: string;
  issue: ResourceIssue | null;
  passenger_capacity?: number;
  large_suitcase_capacity?: number;
  small_suitcase_capacity?: number;
  profiles?: VehicleCapacityProfile[];
};

export type DispatchResources = { drivers: ResourceOption[]; vehicles: ResourceOption[] };

export type Shift = {
  id: string; day_of_week: number; start_time: string; end_time: string;
  effective_from: string | null; effective_to: string | null; is_active: boolean;
};

export type Block = {
  id: string; unavailable_start_at: string; unavailable_end_at: string; reason: string | null; cancelled_at: string | null;
};

export type ScheduledAssignment = {
  id: string; job_id: string; booking_id: string; reference: string | null;
  status: string; pickup_location: string; destination: string;
  scheduled_pickup_at: string | null; expected_end_at: string | null;
  released_at: string | null; issue: ResourceIssue | null;
};

export type ResourceDetail<T extends Driver | Vehicle> = {
  resource: T; shifts: Shift[]; blocks: Block[]; upcoming: ScheduledAssignment[]; history: ScheduledAssignment[];
};

function parseLocalTime(input: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(input) || input.startsWith("0000")) return null;
  const normalized = input.length === 16 ? input + ":00" : input;
  const date = new Date(normalized + "+08:00");
  if (!Number.isFinite(date.getTime())) return null;
  const local = new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 19);
  return local === normalized ? date.toISOString() : null;
}

export function resourceInterval(start: string, end: string) {
  const from = parseLocalTime(start);
  const to = parseLocalTime(end);
  return from && to && from < to ? { start: from, end: to } : null;
}
