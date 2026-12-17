import type { ResourceOption } from "../resources/model";
import type { Availability, DispatchJob } from "./model";

export type DraftPair = { key: string; driverId: string; vehicleId: string; profileId: string };

export function profileFor(vehicle: ResourceOption | undefined, profileId: string) {
  if (!vehicle) return undefined;
  if (!vehicle.profiles) return !profileId && vehicle.passenger_capacity != null && vehicle.large_suitcase_capacity != null
    && vehicle.small_suitcase_capacity != null ? vehicle : undefined;
  return vehicle.profiles.find(profile => profile.is_active && (profileId ? profile.id === profileId : profile.name === "Standard"));
}

export function draftPairs(job: DispatchJob, availability?: Availability | null): DraftPair[] {
  const existing = job.pairs.map(pair => ({
    key: pair.id, driverId: pair.driver_id ?? "", vehicleId: pair.vehicle_id ?? "", profileId: pair.capacity_profile_id ?? "",
  }));
  const confirmed = job.confirmed_vehicle_count ?? 0;
  if (job.shortfall_reviewed && existing.length) return existing;
  if (existing.length) return [
    ...existing,
    ...Array.from({ length: Math.max(0, confirmed - existing.length) }, (_, index) => ({
      key: `initial-${index}`, driverId: "", vehicleId: "", profileId: "",
    })),
  ];
  if (!availability) return [];

  const suggested = availability.suggestedVehicles;
  const count = Math.min(100, Math.max(1, confirmed, suggested.length));
  return Array.from({ length: count }, (_, index) => ({
    key: `initial-${index}`, driverId: "", vehicleId: suggested[index]?.id ?? "", profileId: suggested[index]?.profileId ?? "",
  }));
}
