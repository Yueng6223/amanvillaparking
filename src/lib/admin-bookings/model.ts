import { financialLabels } from "@/lib/payments/model";
import type { BookingStatus, ParkingType, ShuttleJobStatus } from "@/types/database";
import type { ResourceIssue } from "@/lib/resources/model";

export const basePath = "/admin/bookings";
export const statusLabels = {
  draft: "Draft", pending_confirmation: "Pending Review", confirmed: "Confirmed", checked_in: "Checked In",
  completed: "Checked Out", cancelled: "Cancelled", rejected: "Rejected", no_show: "No Show",
} as const;
export const parkingLabels = { covered: "Covered", uncovered: "Uncovered" } as const;
export const paymentLabels = financialLabels;
export const staffingLabels = {
  full: "Fully Assigned", partial: "Partially Assigned", unassigned: "Unassigned",
  none: "No Shuttle Required",
} as const;
export const sortLabels = {
  submitted: "Submission date (latest first)",
  reference_asc: "Booking reference (ascending)",
  reference_desc: "Booking reference (descending)",
  customer_asc: "Customer (A to Z)",
  customer_desc: "Customer (Z to A)",
  checkin: "Check-in date (earliest first)",
  checkin_desc: "Check-in date (latest first)",
  checkout_asc: "Check-out date (earliest first)",
  checkout_desc: "Check-out date (latest first)",
  status: "Booking status",
} as const;
export const operationLabels = { confirm: "Confirm booking", cancel: "Cancel booking", reject: "Reject booking", check_in: "Mark checked in", check_out: "Mark checked out" } as const;

export const undoLabels = {
  confirm: "Undo confirmation", cancel: "Undo cancellation", reject: "Undo rejection",
  delete: "Undo deletion", check_in: "Undo check-in", check_out: "Undo check-out",
} as const;
export type UndoOption = { token: string; operation: keyof typeof undoLabels; later?: (keyof typeof undoLabels)[]; reference: string; performed_at: string };

export type Status = keyof typeof statusLabels;
export type Staffing = keyof typeof staffingLabels;
export type PaymentStatus = keyof typeof paymentLabels;
export type Operation = keyof typeof operationLabels;
export type Direction = "departure" | "return";

export type BookingRow = {
  id: string;
  legacy_booking_id?: string | null;
  reference: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  created_at: string;
  parking_start_at: string | null;
  parking_end_at: string | null;
  parking_type: ParkingType | null;
  status: Status;
  spaces: number;
  payment_status: PaymentStatus;
  staffing: Staffing;
};

export type BookingRecord = {
  id: string;
  legacy_booking_id?: string | null;
  reference: string | null;
  status: BookingStatus;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  secondary_phone: string | null;
  parking_start_at: string | null;
  parking_end_at: string | null;
  parking_type: ParkingType | null;
  passenger_count: number;
  large_suitcase_count: number;
  checked_in_at: string | null;
  checked_out_at: string | null;
  rejected_at: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

export type BookingVehicle = {
  id: string;
  registration_number: string | null;
  make: string | null;
  model: string | null;
  parking_space_code: string | null;
};

type Assignment = {
  id: string;
  driver_name: string | null;
  vehicle_id: string | null;
  vehicle_plate: string | null;
  driver_issue: ResourceIssue | null;
  vehicle_issue: ResourceIssue | null;
  released_at: string | null;
  scheduled_pickup_at: string | null;
};

export type BookingJob = {
  confirmed_vehicle_count?: number | null;
  dispatch_past?: boolean;
  legacy_review_state?: "unverified" | "historical" | "verified" | null;
  transfer_preference?: import("@/lib/booking/transfers").TransferPreference | null;
  id: string;
  job_type: Direction;
  status: ShuttleJobStatus;
  requested_pickup_at: string | null;
  scheduled_pickup_at: string | null;
  expected_end_at: string | null;
  route_id?: string | null;
  pickup_location: string;
  destination: string;
  requested_passengers: number | null;
  requested_large_suitcases: number | null;
  requested_small_suitcases?: number | null;
  flight_number: string | null;
  notes: string | null;
  assignment_conflict: string | null;
  updated_at: string;
  staffing: Exclude<Staffing, "none">;
  assignments: Assignment[];
};

export type BookingDetail = {
  booking: BookingRecord;
  staffing: Staffing;
  vehicles: BookingVehicle[];
  jobs: BookingJob[];
  history: {
    id: string; table_name: string; action: "insert" | "update" | "delete"; created_at: string; actor: string | null;
    old_data: Record<string, unknown> | null; new_data: Record<string, unknown> | null;
  }[];
};

const dateFormatter = new Intl.DateTimeFormat("en-MY", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kuala_Lumpur" });

export function displayDate(value: string | null) {
  return value ? dateFormatter.format(new Date(value)) : "—";
}

export function localInputDate(value?: string | null) {
  if (!value) return "";
  const date = new Date(new Date(value).getTime() + 8 * 3600000).toISOString();
  return date.slice(11, 19).endsWith(":00") ? date.slice(0, 16) : date.slice(0, 19);
}

export function displayStatus(booking: BookingRecord): Status {
  if (booking.rejected_at) return "rejected";
  if (booking.status === "confirmed" && booking.checked_in_at) return "checked_in";
  return booking.status;
}
