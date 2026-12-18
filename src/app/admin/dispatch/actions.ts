"use server";

import { revalidatePath } from "next/cache";
import { checkAccess } from "@/lib/auth/authorize";
import { formText, isUuid } from "@/lib/admin-bookings/input";
import { dispatchAvailability } from "@/lib/dispatch/availability";
import { readDispatchJob } from "@/lib/dispatch/job";
import { resourceIssues, type ResourceIssue } from "@/lib/resources/model";
import type { Availability } from "@/lib/dispatch/model";

export async function checkDispatch(id: string, version: string): Promise<{ result?: Availability; error?: string }> {
  const { status, client } = await checkAccess("admin");
  if (status !== 200) return { error: "Active admin access is required." };
  if (!isUuid(id) || !version) return { error: "Invalid shuttle job." };
  const job = await readDispatchJob(client, id);
  if (!job) return { error: "Availability could not be loaded. Try again." };
  if (job.past) return { error: "This trip is in the past. No dispatch is required." };
  if (!job.editable) return { error: "This job can no longer be scheduled." };
  if (job.version !== version) return { error: "This job changed. Reload it before checking availability." };
  return dispatchAvailability(client, job);
}

export async function saveDispatch(id: string, version: string, form: FormData): Promise<{ error?: string; message?: string }> {
  const { status, client } = await checkAccess("admin");
  if (status !== 200) return { error: "Active admin access is required." };
  if (!isUuid(id) || !version) return { error: "Invalid shuttle job." };
  const drivers = form.getAll("driverId");
  const vehicles = form.getAll("vehicleId");
  const profiles = form.getAll("profileId");
  const assignedDrivers = drivers.filter(Boolean);
  if (drivers.length !== vehicles.length || drivers.length > 100
    || (profiles.length !== 0 && profiles.length !== vehicles.length)
    || [...assignedDrivers, ...vehicles, ...profiles.filter(Boolean)].some(value => typeof value !== "string" || !isUuid(value))
    || new Set(assignedDrivers).size !== assignedDrivers.length || new Set(vehicles).size !== vehicles.length) {
    return { error: "Each row needs a different vehicle. Each assigned driver may appear once." };
  }
  const reason = formText(form, "reason");
  if (reason.length > 500) return { error: "Enter an override reason of no more than 500 characters." };
  const { error } = await client.rpc("admin_save_dispatch", {
    p_job: id, p_version: version,
    p_pairs: vehicles.map((vehicle_id, index) => ({
      driver_id: drivers[index] || null, vehicle_id, ...(profiles[index] ? { profile_id: profiles[index] } : {}),
    })),
    p_accept_fewer: formText(form, "acceptFewer") === "on",
    p_override: formText(form, "override") === "on" ? reason : null,
  });
  if (error) {
    if (error.code === "RT004") return { error: "Set a requested pickup and an active route in the booking before assigning resources." };
    if (error.code === "RT003") return { error: "The route timing changed. Refresh availability before saving again." };
    if (error.code === "DS004") {
      const [kind, issue] = (error.details ?? "").split(":");
      const label = kind === "vehicle" ? "Vehicle" : "Driver";
      return { error: label + " conflict: " + (Object.hasOwn(resourceIssues, issue)
        ? resourceIssues[issue as ResourceIssue] : "Resource no longer available") + ". Check availability again." };
    }
    if (error.code === "23P01") return { error: "A driver or vehicle was assigned to an overlapping trip. Check availability again." };
    if (error.code === "DS005") return { error: "The pairs do not meet passenger or luggage capacity. Review the warning and enter an override reason to continue." };
    if (error.code === "DS006") return { error: "This trip is in the past. No dispatch is required." };
    if (error.code === "PR006" && error.message === "Verify legacy shuttle requirements before assignment") {
      return { error: "Verify this trip's passenger and luggage details before assigning a driver or vehicle." };
    }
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
  revalidatePath("/admin/vehicles/[id]", "page");
  revalidatePath("/driver");
  return { message: "Dispatch saved." };
}
