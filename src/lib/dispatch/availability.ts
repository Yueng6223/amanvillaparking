import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { readDispatchResources } from "@/lib/resources/dispatch";
import type { Availability, DispatchJob } from "./model";
import { recommendVehicles } from "./recommendation";

export function dispatchConfigurationWarning(job: DispatchJob) {
  if (!job.requested_pickup_at && !job.dispatch_start) return "Add a requested pickup time in the booking before assigning a driver.";
  if (!job.dispatch_start || !job.dispatch_end) return "A route duration is missing for this trip. Check the route and its duration before assigning a driver.";
  return null;
}

export async function dispatchAvailability(client: SupabaseClient, job: DispatchJob): Promise<{ result?: Availability; error?: string }> {
  if (!job.dispatch_start || !job.dispatch_end) return { error: dispatchConfigurationWarning(job) ?? undefined };
  const resources = await readDispatchResources(client, { start: job.dispatch_start, end: job.dispatch_end }, { excludeJobId: job.id });
  if (!resources) return { error: "Availability could not be loaded. Try again." };
  const vehicles = resources.vehicles.filter(item => !item.issue).flatMap(vehicle => vehicle.profiles
    ? vehicle.profiles.map(profile => ({
      id: vehicle.id, name: vehicle.name, seats: profile.passenger_capacity, luggage: profile.large_suitcase_capacity,
      smallLuggage: profile.small_suitcase_capacity, profileId: profile.id, profileName: profile.name,
    })) : [{
      id: vehicle.id, name: vehicle.name, seats: vehicle.passenger_capacity ?? 0, luggage: vehicle.large_suitcase_capacity ?? 0,
      smallLuggage: vehicle.small_suitcase_capacity ?? 0,
    }]);
  return { result: {
    resources, passengers: job.passengers, suitcases: job.suitcases, smallSuitcases: job.small_suitcases ?? 0,
    recommendation: recommendVehicles(vehicles, resources.drivers.filter(item => !item.issue).length,
      job.passengers, job.suitcases, job.small_suitcases ?? 0),
  } };
}
