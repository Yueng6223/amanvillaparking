import type { ParkingType } from "@/types/database";

export type DaySummary = {
  day: string;
  parking_type: ParkingType;
  peak_occupied: number;
  peak_pending: number;
  minimum_available: number;
  peak_percent: number;
  minimum_capacity: number | null;
  maximum_capacity: number | null;
  fully_configured: boolean;
};

export type Segment = {
  parking_type: ParkingType;
  starts_at: string;
  ends_at: string;
  occupied: number;
  pending: number;
  capacity: number | null;
  available: number;
  percent: number;
};

export type Reservation = {
  id: string;
  reference: string | null;
  parking_type: ParkingType;
  parking_start_at: string;
  parking_end_at: string;
  customer: string | null;
  spaces: number;
  occupying: boolean;
  checks_in: boolean;
  checks_out: boolean;
};

type CapacityRule = {
  id: string;
  parking_type: ParkingType;
  effective_from: string;
  effective_to: string | null;
  capacity: number;
};

export type Overview = {
  calendar: DaySummary[];
  segments: Segment[];
  bookings: Reservation[];
  rules: CapacityRule[];
  changes: {
    id: string;
    created_at: string;
    actor: string | null;
    old_data: CapacityRule | null;
    new_data: CapacityRule | null;
  }[];
};
