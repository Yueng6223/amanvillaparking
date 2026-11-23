"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { checkAccess } from "@/lib/auth/authorize";
import { bookingInput, formText, isUuid, transitionInput } from "@/lib/admin-bookings/input";
import { basePath } from "@/lib/admin-bookings/model";

function mutationError(error: { code: string; message: string }) {
  if (error.code === "AV001" || error.message.startsWith("Parking capacity unavailable")) {
    return "Parking capacity is insufficient for these dates and spaces.";
  }
  if (error.code === "AV002") return "Review the shuttle staffing warning before confirming.";
  if (error.code === "AV003") return "This booking could not be found.";
  if (error.code === "AV004") return "These changes are invalid for the current booking.";
  if (error.code === "RT001") return "Select an active shuttle route.";
  if (error.code === "RT004") return "Enter a requested pickup time for each shuttle.";
  if (error.code === "RT002") return "The selected shuttle route is fixed on this booking.";
  if (error.code === "AV005") return "This booking or shuttle was changed. Reload it and try again.";
  console.error("Admin booking mutation failed", { code: error.code });
  return "The booking could not be saved. Try again.";
}

export async function saveBooking(id: string | null, version: string | null, _previous: string, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return "Active admin access is required.";
  if (id && (!isUuid(id) || !version)) return "Invalid booking.";
  const input = bookingInput(form, id === null);
  if (!input.data) return input.error;

  const { data, error } = await client.rpc("admin_save_booking", { p_id: id, p_version: version, p_data: input.data });
  if (error) return mutationError(error);
  if (typeof data !== "string" || !isUuid(data)) return "The booking could not be saved.";
  revalidatePath(basePath);
  revalidatePath(basePath + "/" + data);
  revalidatePath("/driver");
  revalidatePath("/admin/dispatch");
  revalidatePath("/admin/parking");
  revalidatePath("/admin");
  redirect(basePath + "/" + data);
}

export async function changeBooking(id: string, version: string, _previous: string, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return "Active admin access is required.";
  if (!isUuid(id) || !version || formText(form, "confirmed") !== "on") return "Confirm the change before continuing.";
  const input = transitionInput(form);
  if (!input) return "Enter a reason for cancelling or rejecting a booking.";
  const { error } = await client.rpc("admin_booking_transition", {
    p_id: id, p_version: version, p_operation: input.operation, p_reason: input.reason, p_reviewed_staffing: input.reviewed,
  });
  if (error) return mutationError(error);
  revalidatePath(basePath);
  revalidatePath(basePath + "/" + id);
  revalidatePath("/driver");
  revalidatePath("/admin/parking");
  revalidatePath("/admin");
  redirect(basePath + "/" + id);
}
