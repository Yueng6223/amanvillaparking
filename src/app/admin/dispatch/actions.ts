"use server";

import { revalidatePath } from "next/cache";
import { checkAccess } from "@/lib/auth/authorize";
import { formText, isUuid } from "@/lib/admin-bookings/input";
import { readDispatchResources } from "@/lib/resources/dispatch";
import { resourceInterval, resourceIssues, type ResourceIssue } from "@/lib/resources/model";
import type { Availability, DispatchJob } from "@/lib/dispatch/model";
import { recommendVehicles } from "@/lib/dispatch/recommendation";

export async function checkDispatch(id: string, start: string, end: string): Promise<{ result?: Availability; error?: string }> {
  const { status, client } = await checkAccess("admin");
  if (status !== 200) return { error: "Active admin access is required." };
  const interval = resourceInterval(start, end);
  if (!isUuid(id) || !interval) return { error: "Enter a scheduled pickup and a later expected end time." };
  const [record, resources] = await Promise.all([
    client.rpc("admin_dispatch_job", { p_job: id }),
    readDispatchResources(client, interval, { excludeJobId: id }),
  ]);
  if (record.error || !record.data || !resources) return { error: "Availability could not be loaded. Try again." };
  const job = record.data as DispatchJob;
  if (!job.editable) return { error: "This job can no longer be scheduled." };
  const choices = resources.vehicles.filter(item => !item.issue).map(vehicle => ({
    id: vehicle.id, name: vehicle.name, seats: vehicle.passenger_capacity ?? 0, luggage: vehicle.large_suitcase_capacity ?? 0,
  }));
  return { result: {
    resources, passengers: job.passengers, suitcases: job.suitcases,
    recommendation: recommendVehicles(choices, resources.drivers.filter(item => !item.issue).length, job.passengers, job.suitcases),
  } };
}

export async function saveDispatch(id: string, version: string, form: FormData): Promise<{ error?: string; message?: string }> {
  const { status, client } = await checkAccess("admin");
  if (status !== 200) return { error: "Active admin access is required." };
  const interval = resourceInterval(formText(form, "start"), formText(form, "end"));
  if (!isUuid(id) || !version || !interval) return { error: "Enter a scheduled pickup and a later expected end time." };
  const drivers = form.getAll("driverId");
  const vehicles = form.getAll("vehicleId");
  if (drivers.length !== vehicles.length || drivers.length > 100
    || [...drivers, ...vehicles].some(value => typeof value !== "string" || !isUuid(value))
    || new Set(drivers).size !== drivers.length || new Set(vehicles).size !== vehicles.length) {
    return { error: "Each pair needs a different driver and vehicle. Remove any incomplete or duplicate pair." };
  }
  const reason = formText(form, "reason");
  if (reason.length > 500) return { error: "Enter an override reason of no more than 500 characters." };
  const { error } = await client.rpc("admin_save_dispatch", {
    p_job: id, p_version: version, p_start: interval.start, p_end: interval.end,
    p_pairs: drivers.map((driver_id, index) => ({ driver_id, vehicle_id: vehicles[index] })),
    p_override: formText(form, "override") === "on" ? reason : null,
  });
  if (error) {
    if (error.code === "DS004") {
      const [kind, issue] = (error.details ?? "").split(":");
      const label = kind === "vehicle" ? "Vehicle" : "Driver";
      return { error: label + " conflict: " + (Object.hasOwn(resourceIssues, issue)
        ? resourceIssues[issue as ResourceIssue] : "Resource no longer available") + ". Check availability again." };
    }
    if (error.code === "23P01") return { error: "A driver or vehicle was assigned to an overlapping trip. Check availability again." };
    if (error.code === "DS005") return { error: "The pairs do not meet passenger or luggage capacity. Review the warning and enter an override reason to continue." };
    if (error.code === "DS003") return { error: "This job changed while you were editing. Reload it before saving." };
    if (error.code === "DS001" || error.code === "DS002") return { error: "This job or its assignment details are no longer valid. Reload the board." };
    console.error("Dispatch save failed", { code: error.code });
    return { error: "Dispatch could not be saved. Try again." };
  }
  revalidatePath("/admin/dispatch");
  revalidatePath("/admin");
  revalidatePath("/admin/bookings");
  revalidatePath("/admin/bookings/[id]", "page");
  revalidatePath("/admin/drivers/[id]", "page");
  revalidatePath("/admin/vehicles");
  revalidatePath("/driver");
  return { message: "Dispatch saved." };
}
