import type { DispatchResources, ResourceIssue } from "@/lib/resources/model";

export const dispatchFilters = {
  assigned: "Assigned", unassigned: "Unassigned", partial: "Partially Staffed",
  full: "Fully Staffed", conflicts: "Conflicts",
} as const;

export type DispatchPair = {
  id: string; driver_id: string | null; driver_name: string | null; vehicle_id: string | null;
  vehicle_name: string | null; plate: string | null; seats: number | null; luggage: number | null;
  small_luggage?: number | null;
  capacity_profile_id?: string | null; profile_name?: string | null;
  driver_issue: ResourceIssue | null; vehicle_issue: ResourceIssue | null;
};

export type DispatchJob = {
  transfer_preference?: import("@/lib/booking/transfers").TransferPreference | null;
  id: string; version: string; kind: "departure" | "return"; status: string;
  booking_id: string; reference: string | null; customer: string | null;
  pickup_location: string; destination: string; requested_pickup_at: string | null;
  scheduled_pickup_at: string | null; expected_end_at: string | null; flight: string | null; notes: string | null;
  passengers: number | null; suitcases: number | null; seats: number; luggage: number; pair_count: number; assignment_count: number;
  small_suitcases?: number | null; small_luggage?: number;
  legacy_review_state?: "unverified" | "historical" | "verified" | null;
  fully_staffed: boolean; conflicts: boolean; assignment_conflict: string | null; editable: boolean; pairs: DispatchPair[];
  past?: boolean;
  dispatch_start?: string | null;
  dispatch_end?: string | null;
  vehicle_warning?: string | null;
  quoted_vehicle_count?: number | null;
  confirmed_vehicle_count?: number | null;
  vehicle_plan?: { id: string; name: string; profile: string; profileId: string; passengers: number; large: number; small: number }[];
  issues?: { id: string; kind: "delay" | "problem"; description: string; created_at: string; driver: string | null }[];
};

export type VehicleChoice = { id: string; name: string; seats: number; luggage: number; smallLuggage?: number; profileId?: string; profileName?: string };
export type Recommendation = {
  choices: VehicleChoice[];
  availableDrivers: number;
  availableVehicles: number;
  reasons: string[];
};

export type Availability = {
  interval: { start: string; end: string };
  resources: DispatchResources;
  recommendation: Recommendation;
  suggestedVehicles: VehicleChoice[];
  passengers: number;
  suitcases: number;
  smallSuitcases: number;
};
