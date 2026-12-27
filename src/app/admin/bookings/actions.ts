"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { checkAccess } from "@/lib/auth/authorize";
import { bookingInput, confirmationVehicleCounts, formText, isUuid, time, transitionInput } from "@/lib/admin-bookings/input";
import { normalizeBookingPhone } from "@/lib/booking/phone.mjs";
import { basePath, type Direction } from "@/lib/admin-bookings/model";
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
  if (error.code === "BD001") return "That discount is unavailable for this stay. Check the billable days and validity dates or choose another option.";
  if (error.code === "BD002") return "This booking needs a detailed parking quote before the discount can change.";
  if (error.code === "BD003") return "The payment total was set manually. Review it with an administrator before changing the discount.";
  if (error.code === "PR001") return "Configure the booking rates in Pricing & Discounts.";
  if (error.code === "PR002") return "Pricing changed. Review the updated quote before saving.";
  if (error.code === "PR005") return "Set a fare for the selected route in Shuttle Routes.";
  if (error.code === "PR006") return "No available vehicle combination fits this trip. Check seats, luggage, vehicle count and pickup time.";
  if (error.code === "TR001") return "Choose a transfer arrangement for each shuttle.";
  if (error.code === "PR007") return "Check the passenger and luggage counts.";
  if (error.code === "VC002") return "More vehicles are already assigned. Review the assignments in Dispatch before reducing the count.";
  if (error.code === "VC001") return "Enter the number of vehicles needed for each active shuttle. Reload if the trips have changed.";
  if (error.code === "RT004") return "Enter a requested pickup time for each shuttle.";
  if (error.code === "PH001") return "Check the booking phone numbers and try again.";
  if (error.code === "BT001") return "Enter a valid date and time in Malaysia, up to now.";
  if (error.code === "BT002") return "Check-out must be after actual check-in.";
  if (error.code === "BU001") return "The booking history changed. Reload and review the available actions.";
  if (error.code === "23505") return "A booking number or linked record is already in use. Nothing was restored.";
  if (error.code === "23P01" || error.code === "P0001" && /assignment|shuttle/i.test(error.message))
    return "A driver or vehicle is unavailable. Check Dispatch before retrying.";
  if (error.code === "AV002") return "Review the shuttle staffing warning before confirming.";
  if (error.code === "AV003") return "This booking could not be found.";
  if (error.code === "AV004") return "These changes are invalid for the current booking.";
  if (error.code === "RT001") return "Select an active shuttle route.";
  if (error.code === "RT002") return "The selected shuttle route is fixed on this booking.";
  if (error.code === "AV005") return "This booking or shuttle was changed. Reload it and try again.";
  if (error.code === "BR001") return "Enter a valid booking number, such as AVP-000212.";
  if (error.code === "BR002") return "That booking number belongs to another booking. Choose another number.";
  if (error.code === "BR003") return "Type the current booking number to confirm deletion.";
  console.error("Admin booking mutation failed", { code: error.code });
  return "The booking could not be saved. Try again.";
}

async function readEdit(id: string, version: string, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return { error: "Active admin access is required." } as const;
  if (!isUuid(id) || !version) return { error: "Invalid booking." } as const;
  let legacyPhone: string | undefined;
  if (!normalizeBookingPhone(formText(form, "phone"), form.get("phoneCountry"))) {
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
    p_id: id, p_version: version, p_data: { ...input.data, reviewShortfall: true },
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
    p_id: id, p_version: version, p_data: { ...input.data,
      ...(form.get("discountApproved") === "on" ? { discountApproved: true } : {}),
      ...(form.get("reviewShortfall") === "on" ? { reviewShortfall: true } : {}), ...(reviewedQuote !== undefined ? { reviewedQuote } : {}) },
  });
  if (error) return mutationError(error);
  if (typeof data !== "string" || !isUuid(data)) return "The booking could not be saved.";
  revalidatePath(basePath);
  revalidatePath(basePath + "/" + data);
  revalidatePath("/driver");
  revalidatePath("/admin/dispatch");
  revalidatePath("/admin/parking");
  revalidatePath("/admin/payments");
  revalidatePath("/admin");
  redirect(basePath + "/" + data);
}

export async function reviewVehicleConfirmation(id: string, version: string, form: FormData): Promise<{
  error?: string; quote?: BookingQuote | null; singleVehicleWarnings?: Direction[];
}> {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return { error: "Active admin access is required." };
  if (!isUuid(id) || !version) return { error: "Invalid booking." };
  const counts = confirmationVehicleCounts(form);
  if (!counts) return { error: "Enter a whole number from 1 to 100 for each shuttle." };
  const preview = (reviewShortfall: boolean) => client.rpc("admin_preview_vehicle_confirmation", {
    p_id: id, p_version: version, p_vehicle_counts: reviewShortfall ? { ...counts, reviewShortfall } : counts,
  });
  const strict = await preview(false);
  const { data, error } = strict.error?.code === "PR006" ? await preview(true) : strict;
  if (error?.code === "PR006") return { error: "No available fleet plan covers these trips. Check pickup times, vehicle availability and capacity in Dispatch." };
  return error ? { error: mutationError(error) } : { quote: data as BookingQuote | null };
}

export async function changeBooking(id: string, version: string, _previous: string, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return "Active admin access is required.";
  if (!isUuid(id) || !version || formText(form, "confirmed") !== "on") return "Confirm the change before continuing.";
  const input = transitionInput(form);
  if (!input) return "Enter a reason for cancelling or rejecting a booking.";
  const vehicleCounts = confirmationVehicleCounts(form);
  if (input.operation === "confirm" && !vehicleCounts) return "Enter a whole number from 1 to 100 for each shuttle.";
  let approved: unknown = null;
  if (input.operation === "confirm" && formText(form, "approvedQuote")) {
    if (formText(form, "customerApproved") !== "on") return "Record the customer’s approval before confirming.";
    try { approved = JSON.parse(formText(form, "approvedQuote")); }
    catch { return "Review the updated quote before confirming."; }
  }
  const backdate = (input.operation === "check_in" || input.operation === "check_out") && formText(form, "timing") === "earlier";
  const actual = backdate ? time(formText(form, "actualTime")) : null;
  if (backdate && !actual) return mutationError({ code: "BT001", message: "" });
  const { error } = await client.rpc("admin_perform_booking_action", {
    p_id: id, p_version: version, p_operation: input.operation, p_actual: actual,
    p_approved: approved, p_vehicle_counts: input.operation === "confirm" && form.get("reviewShortfall") === "on"
      ? { ...vehicleCounts, reviewShortfall: true } : vehicleCounts, p_reason: input.reason,
  });
  if (error) return mutationError(error);
  refreshBooking(id);
  redirect(basePath + "/" + id);
}

function refreshBooking(id: string) {
  for (const path of [basePath, basePath + "/" + id, basePath + "/" + id + "/print", "/admin", "/admin/dispatch",
    "/admin/parking", "/admin/payments", "/driver"]) revalidatePath(path);
}

export async function checkOutstandingBalance(id: string): Promise<string | null> {
  const { client, status } = await checkAccess("admin");
  if (status !== 200 || !isUuid(id)) return null;
  const { data, error } = await client.rpc("admin_booking_payments", { p_booking: id });
  return !error && typeof data?.balance === "string" ? data.balance : null;
}

export async function undoBooking(token: string, _previous: string, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return "Active admin access is required.";
  if (!isUuid(token) || formText(form, "confirmed") !== "on") return "Confirm the undo first.";
  const { data, error } = await client.rpc("admin_undo_booking_action", { p_token: token });
  if (error) return mutationError(error);
  refreshBooking(data);
  redirect(basePath + "/" + data);
}

type RecordResult = string | {
  input: string; number: string; currentCount: number; aliasCount: number; challenge: string;
};

export async function updateBookingRecord(
  id: string, version: string, operation: "editReference" | "delete", previous: RecordResult, form: FormData,
): Promise<RecordResult> {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return "Active admin access is required.";
  if (!isUuid(id) || !Number.isFinite(Date.parse(version))) return "Reload the booking and try again.";
  if (operation !== "editReference" && operation !== "delete") return "Invalid booking operation.";
  const deleting = operation === "delete";
  const reference = formText(form, "reference").toUpperCase();
  if (!/^(AVP-)?[0-9]{1,19}$/.test(reference)) {
    return mutationError({ code: deleting ? "BR003" : "BR001", message: "" });
  }

  const args = { p_id: id, p_version: version };
  const acknowledged = typeof previous !== "string" && previous?.input === reference &&
    formText(form, "duplicateConfirmed") === "on" ? previous.challenge : null;
  const { error } = deleting
    ? await client.rpc("admin_perform_booking_action", { ...args, p_operation: "delete", p_confirmation: reference })
    : await client.rpc("admin_edit_booking_reference", {
      ...args, p_reference: reference, ...(acknowledged ? { p_acknowledgement: acknowledged } : {}),
    });
  if (!deleting && error?.code === "BR002" && error.details) {
    try {
      const warning = JSON.parse(error.details);
      if (/^[a-f0-9]{64}$/.test(warning.challenge) && /^AVP-\d+$/.test(warning.number)) {
        return { input: reference, number: warning.number, currentCount: warning.currentCount,
          aliasCount: warning.aliasCount, challenge: warning.challenge };
      }
    } catch { /* Older databases may return a plain-text conflict. */ }
  }
  if (error) return mutationError(error);

  refreshBooking(id);
  redirect(deleting ? basePath + "?deleted=1" : basePath + "/" + id);
}
