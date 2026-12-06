import type { ParkingType } from "@/types/database";
import type { ResourceIssue } from "@/lib/resources/model";

export type ParkingDay = {
  parking_type: ParkingType;
  peak_occupied: number;
  peak_pending: number;
  configured: boolean;
  min_capacity: number | null;
  max_capacity: number | null;
  peak_percent: number;
  demand_percent: number;
  over_capacity: boolean;
};

export type PlannerDay = {
  day: string; available_drivers: number | null;
  check_ins: number; check_outs: number; jobs: number; understaffed: number;
  scheduled_drivers: number; assignments: number; parking: ParkingDay[];
};

export type DailyEvent = {
  kind: "check_in" | "check_out" | "shuttle";
  id: string; reference: string | null; at: string; ends: string | null; detail: string | null;
  scheduled_at: string | null; requested_at: string | null;
  extra: string | null; editable: boolean | null; fully_staffed: boolean | null; conflict: boolean | null;
  past?: boolean | null;
};

export type TimelineEntry = {
  id: string; job_id: string; driver_id: string; driver: string; reference: string | null; starts: string; ends: string;
  driver_issue: ResourceIssue | null; vehicle_issue: ResourceIssue | null;
};

export type OperationsDashboard = {
  today: string;
  parking: { parking_type: ParkingType; occupied: number; capacity: number | null; available: number | null }[];
  kpis: {
    occupied: number;
    check_ins: number; check_outs: number; pending_bookings: number; pending_payments: number;
    unassigned: number; partial: number; conflicts: number; available_drivers: number | null; active_drivers: number;
  };
  week: PlannerDay[];
  daily_count: number;
  daily: DailyEvent[];
  timeline: TimelineEntry[];
  high_demand: (ParkingDay & { day: string })[];
};
