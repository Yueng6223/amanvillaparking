"use server";

import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { authCookieOptions } from "@/lib/auth/config";
import { createPrivilegedClient, supabaseServerSecret } from "@/lib/auth/privileged-client";
import { activeShuttleRoutes } from "@/lib/booking/route-catalog";
import { validateBooking, type Booking } from "@/lib/booking/validation";
import type { BookingQuote } from "@/lib/booking/pricing";
import { confirmationPath, isBookingReceiptReference, receiptCookie } from "@/lib/booking/receipt";

function fingerprint(value: string) {
  return createHmac("sha256", supabaseServerSecret()).update(value).digest("hex");
}

async function rateKey() {
  const request = await headers();
  // Configure the ingress to overwrite the chosen header with the connecting IP.
  const header = process.env.BOOKING_CLIENT_IP_HEADER || "x-vercel-forwarded-for";
  const address = request.get(header)?.split(",").at(-1)?.trim();
  return fingerprint(address && isIP(address) ? address : "unknown");
}

async function bookingRoutes(form: FormData) {
  if (form.get("departure") !== "yes" && form.get("return") !== "yes") return [];
  return activeShuttleRoutes().catch(() => []);
}

function shuttlePayload(leg: Booking["departure"]) {
  if (!leg) return null;
  const { routeId, pickup, passengers, suitcases, smallSuitcases, flight, notes, transferPreference } = leg;
  // Keep the existing idempotency digest for zero-small-luggage submissions.
  return { routeId, pickup, passengers, suitcases, flight, notes, ...(smallSuitcases ? { smallSuitcases } : {}),
    ...(transferPreference ? { transferPreference } : {}) };
}

function isSpam(form: FormData) {
  return form.get("website") !== null && form.get("website") !== "";
}

export async function reviewBooking(form: FormData) {
  if (isSpam(form)) return { ok: false, error: "invalid" } as const;
  const result = validateBooking(form, Date.now(), false, await bookingRoutes(form));
  if (!result.ok) return result;
  const booking = result.booking;
  try {
    const client = createPrivilegedClient();
    const { data: check, error: checkError } = await client.rpc("check_guest_parking", {
      p_type: booking.type, p_start: booking.start, p_end: booking.end,
      p_spaces: booking.vehicles.length, p_rate_key: await rateKey(),
    });
    if (checkError) return { ok: false, error: "unavailable" } as const;
    if (check?.status === "limited") return { ok: false, error: "limited" } as const;
    if (check?.available === false) return { ok: false, error: "capacity" } as const;
    const { data, error } = await client.rpc("preview_booking_quote", {
      p_type: booking.type, p_start: booking.start, p_end: booking.end, p_spaces: booking.vehicles.length,
      p_departure_route: booking.departure?.routeId ?? null, p_return_route: booking.return?.routeId ?? null, p_customer: true,
      p_departure_demand: shuttlePayload(booking.departure), p_return_demand: shuttlePayload(booking.return),
    });
    if (error?.code === "PR001") return { ok: false, error: "pricing" } as const;
    if (error?.code === "PR005") return { ok: false, error: "routeFare" } as const;
    if (error?.code === "PR006") return { ok: false, error: "shuttleCapacity" } as const;
    if (error?.code === "TR001") return { ok: false, error: "transfer" } as const;
    if (error || !data?.quote) return { ok: false, error: "unavailable" } as const;
    if (!data.available) return { ok: false, error: "capacity" } as const;
    return { ok: true, booking, quote: data.quote as BookingQuote, available: true } as const;
  } catch {
    return { ok: false, error: "unavailable" } as const;
  }
}

export async function submitBooking(form: FormData, reviewedQuote: BookingQuote) {
  const key = form.get("submissionKey");
  if (isSpam(form) || typeof key !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key)) {
    return { ok: false, error: "invalid" } as const;
  }
  const result = validateBooking(form, Date.now(), true, await bookingRoutes(form));
  if (!result.ok) return result;
  if (!reviewedQuote || typeof reviewedQuote !== "object") return { ok: false, error: "quoteChanged" } as const;

  try {
    const { data, error } = await createPrivilegedClient().rpc("submit_guest_booking", {
      p_key: key, p_data: { ...result.booking, reviewedQuote, departure: shuttlePayload(result.booking.departure), return: shuttlePayload(result.booking.return) }, p_rate_key: await rateKey(), p_phone_key: fingerprint(result.booking.phone),
    });
    if (error?.code === "AV001") return { ok: false, error: "capacity" } as const;
    if (error?.code === "PR001") return { ok: false, error: "pricing" } as const;
    if (error?.code === "PR005") return { ok: false, error: "routeFare" } as const;
    if (error?.code === "PR006") return { ok: false, error: "shuttleCapacity" } as const;
    if (error?.code === "TR001") return { ok: false, error: "transfer" } as const;
    if (error?.code === "PR002") return { ok: false, error: "quoteChanged" } as const;
    if (error) console.error("Guest booking submission failed", { code: error.code });
    if (data?.status === "limited" || data?.status === "conflict" || data?.status === "duplicate") {
      return { ok: false, error: data.status as "limited" | "conflict" | "duplicate" } as const;
    }
    if (data?.status !== "ok" || typeof data.reference !== "string" || !isBookingReceiptReference(data.reference)) {
      return { ok: false, error: "unavailable" } as const;
    }
    const language = form.get("language") === "ms" ? "ms" : "en";
    (await cookies()).set(receiptCookie, language + ":" + data.reference, {
      ...authCookieOptions, path: confirmationPath, maxAge: 900,
    });
  } catch {
    return { ok: false, error: "unavailable" } as const;
  }
  redirect(confirmationPath);
}
