"use server";

import { revalidatePath } from "next/cache";
import { checkAccess } from "@/lib/auth/authorize";
import { formText, isUuid } from "@/lib/admin-bookings/input";
import { isCalendarDate } from "@/lib/parking/calendar";
import { paymentMethods } from "@/lib/payments/model";
import { validAmount } from "@/lib/payments/money";

type Result = { ok: boolean; message: string };

function failure(message: string): Result { return { ok: false, message }; }

function paymentError(code: string, operation: string): Result {
  switch (code) {
    case "42501": return failure("Active admin access is required.");
    case "PM001": return failure("Enter a valid MYR amount with up to two decimal places.");
    case "PM002": return failure("The booking or payment could not be found.");
    case "PM003": return failure("Check the payment details and any required reason.");
    case "PM004": return failure(operation === "reverse"
      ? "Reversal blocked because verified refunds would exceed the remaining verified payments."
      : "The refund exceeds the verified funds available.");
    case "PM005": return failure("This record has already been reviewed or reversed. Refresh to see the latest status.");
    case "PM006": return failure("This request was already used. Refresh the booking before recording another transaction.");
    case "PM007": return failure("Use Legacy booking review to verify or change the agreed price.");
    default:
      console.error("Admin payment request failed", { code });
      return failure("The payment change could not be confirmed. Refresh or retry.");
  }
}

export async function managePayment(booking: string, _previous: Result, form: FormData): Promise<Result> {
  const { status, client } = await checkAccess("admin");
  if (status !== 200) return failure("Active admin access is required.");
  if (!isUuid(booking)) return failure("Invalid booking.");
  const operation = formText(form, "operation");
  const reason = formText(form, "reason");
  let rpc: string;
  let args: Record<string, string | null> = { p_booking: booking };
  let message: string;

  if (operation === "total") {
    const amount = validAmount(formText(form, "amount"), true);
    if (!amount || reason.length > 500) return failure("Enter a valid booking total and a reason of up to 500 characters.");
    rpc = "admin_set_booking_total";
    args = { ...args, p_amount: amount, p_reason: reason || null };
    message = "Booking total saved.";
  } else if (operation === "record") {
    const id = formText(form, "entryId");
    const kind = formText(form, "kind");
    const method = formText(form, "method");
    const date = formText(form, "date");
    const amount = validAmount(formText(form, "amount"), false);
    const reference = formText(form, "reference");
    const remarks = formText(form, "remarks");
    if (!isUuid(id) || !amount || !isCalendarDate(date) || !["payment", "deposit", "refund"].includes(kind)
      || !Object.hasOwn(paymentMethods, method) || reference.length > 120 || remarks.length > 1000) {
      return failure("Check the amount, date, method, and transaction details.");
    }
    rpc = "admin_record_payment";
    args = { ...args, p_id: id, p_kind: kind, p_amount: amount, p_method: method, p_date: date, p_reference: reference || null, p_remarks: remarks || null };
    message = "Entry recorded and awaiting verification.";
  } else if (operation === "verify" || operation === "reject" || operation === "reverse") {
    const id = formText(form, "paymentId");
    if (!isUuid(id) || reason.length > 500 || (operation !== "verify" && !reason)) return failure("Provide a valid entry and reason.");
    rpc = operation === "reverse" ? "admin_reverse_payment" : "admin_review_payment";
    args = { ...args, p_id: id, p_reason: reason || null };
    if (operation !== "reverse") args.p_decision = operation === "verify" ? "verified" : "rejected";
    message = operation === "verify" ? "Entry verified." : operation === "reject" ? "Entry rejected." : "Reversal recorded.";
  } else return failure("Invalid payment operation.");

  const { error } = await client.rpc(rpc, args);
  if (error) return paymentError(error.code, operation);
  revalidatePath("/admin");
  revalidatePath("/admin/payments");
  revalidatePath("/admin/bookings");
  revalidatePath("/admin/bookings/" + booking);
  return { ok: true, message };
}
