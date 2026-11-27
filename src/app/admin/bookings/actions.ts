"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { checkAccess } from "@/lib/auth/authorize";
import { bookingInput, formText, isUuid, transitionInput } from "@/lib/admin-bookings/input";
import { normalizeBookingPhone } from "@/lib/booking/phone.mjs";
import { basePath } from "@/lib/admin-bookings/model";
import type { BookingQuote } from "@/lib/booking/pricing";

export async function reviewLegacyBooking(id: string, kind: string, _previous: string, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200 || !isUuid(id)) return "Active admin access is required.";
  const fields: Record<string, string[]> = {
    flag: ["flag"], payment: [], vehicle: ["vehicle", "plate", "model"],
    price: ["agreed", "parking", "departure", "returning", "discount", "reason"],
    shuttle: ["job", "pickup", "passengers", "large", "small"], historical: ["job"],
  };
  if (!Object.hasOwn(fields, kind)) return "Invalid review action.";
  const values = Object.fromEntries(fields[kind].map(key => [key, formText(form, key)]));
  if (kind === "price" && form.get("agreedConfirmed") !== "on") return "Confirm the agreed price with the customer before saving.";
  if (kind === "payment" && form.get("paymentConfirmed") !== "on") return "Check the actual payments before marking the status verified.";
  if (kind === "historical" && form.get("historicalConfirmed") !== "on") return "Verify that this request no longer needs dispatch.";
  if (kind === "shuttle") {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(values.pickup)
      || !["passengers", "large", "small"].every(key => /^\d{1,3}$/.test(values[key]))) {
      return "Enter a Malaysia pickup time and verified counts.";
    }
    values.pickup += "+08:00";
  }
  const { error } = await client.rpc("admin_review_legacy_booking", { p_booking: id, p_kind: kind, p_values: values });
  if (error) return error.code === "22023" || error.code === "PM001" ? error.message : "The review could not be saved.";
  for (const path of [basePath + "/" + id, basePath, "/admin/dispatch", "/admin/parking", "/admin/payments"]) revalidatePath(path);
  return "Review saved.";
}

function mutationError(error: { code: string; message: string }) {
  if (error.code === "AV001" || error.message.startsWith("Parking capacity unavailable")) {
    return "Parking capacity is insufficient for these dates and spaces.";
  }
  if (error.code === "PR001") return "Configure the booking rates in Pricing & Discounts.";
  if (error.code === "PR002") return "Pricing changed. Review the updated quote before saving.";
  if (error.code === "PR005") return "Set a fare for the selected route in Shuttle Routes.";
  if (error.code === "PR006") return "Shuttle vehicles cannot cover these trips at the requested times. Review the vehicle schedule and pickup times.";
  if (error.code === "TR001") return "Choose a transfer arrangement for each shuttle.";
  if (error.code === "PR007") return "Check the passenger and luggage counts.";
  if (error.code === "PH001") return "Check the booking phone numbers and try again.";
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

async function readEdit(id: string, version: string, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return { error: "Active admin access is required." } as const;
  if (!isUuid(id) || !version) return { error: "Invalid booking." } as const;
  let legacyPhone: string | undefined;
  if (!normalizeBookingPhone(formText(form, "phone"))) {
    const { data, error } = await client.rpc("admin_booking_detail", { p_id: id });
    if (error) return { error: mutationError(error) } as const;
    legacyPhone = data?.booking?.customer_phone;
  }
  const input = bookingInput(form, legacyPhone);
  if (!input.data) return { error: input.error } as const;
  return { client, data: input.data };
}

export async function reviewBookingEdit(id: string, version: string, form: FormData) {
  const input = await readEdit(id, version, form);
  if (!input.data) return { error: input.error };
  const { data, error } = await input.client.rpc("preview_admin_booking_revision", {
    p_id: id, p_version: version, p_data: input.data,
  });
  if (error) return { error: mutationError(error) };
  return { quote: data as BookingQuote | null };
}

export async function saveBooking(id: string, version: string, _previous: string, form: FormData) {
  const input = await readEdit(id, version, form);
  if (!input.data) return input.error;
  let reviewedQuote: unknown;
  try {
    if (form.has("reviewedQuote")) reviewedQuote = JSON.parse(formText(form, "reviewedQuote"));
  } catch {
    return "Review the revised quote before saving.";
  }

  const { data, error } = await input.client.rpc("admin_save_booking", {
    p_id: id, p_version: version, p_data: { ...input.data, ...(reviewedQuote !== undefined ? { reviewedQuote } : {}) },
  });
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

export async function reviewVehicleConfirmation(id: string, version: string) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return { error: "Active admin access is required." };
  if (!isUuid(id) || !version) return { error: "Invalid booking." };
  const { data, error } = await client.rpc("admin_preview_vehicle_confirmation", { p_id: id, p_version: version });
  return error ? { error: mutationError(error) } : { quote: data as BookingQuote | null };
}

export async function changeBooking(id: string, version: string, _previous: string, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return "Active admin access is required.";
  if (!isUuid(id) || !version || formText(form, "confirmed") !== "on") return "Confirm the change before continuing.";
  const input = transitionInput(form);
  if (!input) return "Enter a reason for cancelling or rejecting a booking.";
  let approved: unknown = null;
  if (input.operation === "confirm" && formText(form, "approvedQuote")) {
    if (formText(form, "customerApproved") !== "on") return "Record the customer’s approval before confirming.";
    try { approved = JSON.parse(formText(form, "approvedQuote")); }
    catch { return "Review the updated quote before confirming."; }
  }
  const { error } = input.operation === "confirm" ? await client.rpc("admin_confirm_with_vehicle_quote", {
    p_id: id, p_version: version, p_approved: approved,
  }) : await client.rpc("admin_booking_transition", {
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
