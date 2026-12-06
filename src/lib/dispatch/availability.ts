import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { readDispatchResources } from "@/lib/resources/dispatch";
import type { Availability, DispatchJob } from "./model";
import { recommendVehicles } from "./recommendation";

export function dispatchConfigurationWarning(job: DispatchJob) {
  if (job.legacy_review_state === "historical") return "This historical shuttle is closed to assignment.";
  if (job.legacy_review_state === "unverified" || job.passengers == null || job.suitcases == null || job.small_suitcases == null) {
    return "Verify the passenger and luggage quantities in the booking before assigning this shuttle.";
  }
  if (!job.requested_pickup_at && !job.dispatch_start) return "Add a requested pickup time in the booking before assigning a driver.";
  if (!job.dispatch_start || !job.dispatch_end) return "A route duration is missing for this trip. Check the route and its duration before assigning a driver.";
  return null;
}

export async function dispatchAvailability(client: SupabaseClient, job: DispatchJob): Promise<{ result?: Availability; error?: string }> {
  const { passengers, suitcases, small_suitcases: smallSuitcases } = job;
  if (!job.dispatch_start || !job.dispatch_end || passengers == null || suitcases == null || smallSuitcases == null
    || job.legacy_review_state === "historical" || job.legacy_review_state === "unverified") {
    return { error: dispatchConfigurationWarning(job) ?? undefined };
  }
  const interval = { start: job.dispatch_start, end: job.dispatch_end };
  const resources = await readDispatchResources(client, interval, { excludeJobId: job.id, signal: AbortSignal.timeout(5000) });
  if (!resources) return { error: "Availability could not be loaded. Try again." };
  const vehicles = resources.vehicles.filter(item => !item.issue).flatMap(vehicle => vehicle.profiles
    ? vehicle.profiles.filter(profile => profile.is_active).map(profile => ({
      id: vehicle.id, name: vehicle.name, seats: profile.passenger_capacity, luggage: profile.large_suitcase_capacity,
      smallLuggage: profile.small_suitcase_capacity, profileId: profile.id, profileName: profile.name,
    })) : vehicle.passenger_capacity != null && vehicle.large_suitcase_capacity != null && vehicle.small_suitcase_capacity != null ? [{
      id: vehicle.id, name: vehicle.name, seats: vehicle.passenger_capacity, luggage: vehicle.large_suitcase_capacity,
      smallLuggage: vehicle.small_suitcase_capacity,
    }] : []);
  const minimumVehicles = job.confirmed_vehicle_count ?? 1;
  const recommendation = recommendVehicles(vehicles, resources.drivers.filter(item => !item.issue).length,
    passengers, suitcases, smallSuitcases, minimumVehicles);
  const suggestedVehicles = recommendation.choices.length || recommendation.availableDrivers >= recommendation.availableVehicles
    ? recommendation.choices : recommendVehicles(vehicles, recommendation.availableVehicles,
      passengers, suitcases, smallSuitcases, minimumVehicles).choices;
  return { result: { interval, resources, passengers, suitcases, smallSuitcases, recommendation, suggestedVehicles } };
}
