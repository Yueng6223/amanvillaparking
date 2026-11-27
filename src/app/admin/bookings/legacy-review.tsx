"use client";

import { useActionState, type ReactNode } from "react";
import { Card } from "@/components/ui";
import { displayDate, localInputDate, type BookingDetail } from "@/lib/admin-bookings/model";
import { formatMyr } from "@/lib/payments/money";
import { reviewLegacyBooking } from "./actions";

type HistoricalPrice = {
  sourceRow?: string | null;
  parking?: string | null;
  departure?: string | null;
  returning?: string | null;
  shuttle?: string | null;
  discount?: string | null;
  agreed?: string | null;
};

export type LegacyReview = {
  source: { submitted: string; phone: string; secondaryPhone?: string; vehicleOriginal: string; raw: Record<string, string>;
    legs: { direction: string; original: string; passengers: number | null; passengerBasis: string; pickup: string | null }[] };
  flags: string[];
  historical_price: HistoricalPrice;
  imported_at: string;
  price_verified_at: string | null;
  payment_verified_at: string | null;
};

const descriptions: Record<string, string> = {
  payment_unknown: "Payment history needs verification",
  legacy_price_unverified: "Agreed price needs verification",
  operational_status_unverified: "Actual arrival or departure needs verification",
  luggage_unknown: "Luggage quantities unknown",
  passenger_review: "Passenger quantities need verification",
  return_pickup_differs: "Return pickup differs from parking checkout",
  phone_review: "Telephone number needs review",
  vehicle_registration_review: "Vehicle details need verification",
  departure_pickup_differs: "Departure pickup differs from parking check-in",
  submission_after_scheduled_arrival: "Submission is later than the scheduled arrival",
  price_breakdown_differs: "Price breakdown differs from the agreed total",
};
const acknowledge = ["operational_status_unverified", "phone_review", "return_pickup_differs",
  "departure_pickup_differs", "submission_after_scheduled_arrival", "price_breakdown_differs"];
const input = "mt-1 block h-10 min-w-0 w-full rounded-md border border-slate-300 px-2";

function ReviewForm({ id, kind, label, children }: { id: string; kind: string; label: string; children: ReactNode }) {
  const [message, action, pending] = useActionState(reviewLegacyBooking.bind(null, id, kind), "");
  return <form action={action} className="space-y-3">
    <fieldset disabled={pending} className="space-y-3">{children}
      <button type="submit" className="rounded-lg border border-teal-700 px-3 py-1.5 text-sm font-medium text-teal-800 disabled:opacity-60">
        {pending ? "Saving…" : label}
      </button>
    </fieldset>
    {message && <p role={message === "Review saved." ? "status" : "alert"} className="text-sm">{message}</p>}
  </form>;
}

const amountFields = [["parking", "Parking fee"], ["departure", "Departure fare"], ["returning", "Return fare"],
  ["discount", "Discount"], ["agreed", "Agreed total"]] as const;

export function LegacyBookingReview({ detail, review, now, capacityReview }: {
  detail: BookingDetail; review: LegacyReview; now: number; capacityReview: boolean;
}) {
  const { booking, jobs, vehicles } = detail;
  const price = review.historical_price;
  const initialPrice = review.source.raw.agreed_price_myr;
  const phase = booking.parking_end_at && Date.parse(booking.parking_end_at) <= now ? "Scheduled parking period ended"
    : booking.parking_start_at && Date.parse(booking.parking_start_at) <= now ? "Scheduled parking period in progress" : "Upcoming parking period";
  return <Card className="space-y-4 p-4 sm:p-5">
    <div>
      <h2 className="font-semibold">Legacy booking {booking.legacy_booking_id}</h2>
      <p className="text-sm text-slate-600">{phase} · Imported {displayDate(review.imported_at)}</p>
      {capacityReview && <p role="alert" className="mt-2 text-sm font-medium text-amber-900">Parking capacity or a shuttle capacity hold needs review.</p>}
    </div>
    {review.flags.length > 0 && <ul className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
      {review.flags.map(flag => <li key={flag} className="flex flex-wrap items-center justify-between gap-2">
        {descriptions[flag] ?? flag.replaceAll("_", " ")}
        {acknowledge.includes(flag) && <ReviewForm id={booking.id} kind="flag" label="Mark reviewed"><input name="flag" type="hidden" value={flag} /></ReviewForm>}
      </li>)}
    </ul>}
    <details className="space-y-3 rounded-lg border border-slate-200 p-3 text-sm">
      <summary className="cursor-pointer font-medium">Original contact and vehicle details</summary>
      <p>Original phone response · {review.source.raw.phone_original || "Unavailable"}</p>
      <p>Vehicle description · {review.source.vehicleOriginal || "Unavailable"}</p>
      {review.source.raw.customer_notes && <p className="whitespace-pre-wrap">{review.source.raw.customer_notes}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        {vehicles.map((vehicle, index) => <div key={vehicle.id} className="rounded border border-slate-200 p-3">
          <ReviewForm id={booking.id} kind="vehicle" label={"Verify vehicle " + (index + 1)}>
            <input type="hidden" name="vehicle" value={vehicle.id} />
            <label className="block">Plate<input name="plate" defaultValue={vehicle.registration_number ?? ""} className={input} required maxLength={20} /></label>
            <label className="block">Model<input name="model" defaultValue={vehicle.model ?? ""} className={input} maxLength={80} /></label>
          </ReviewForm>
        </div>)}
      </div>
    </details>
    <details className="space-y-3 rounded-lg border border-slate-200 p-3 text-sm">
      <summary className="cursor-pointer font-medium">Historical agreed price · {price.agreed == null ? "Unknown" : formatMyr(price.agreed)}</summary>
      <dl className="grid gap-2 sm:grid-cols-3">
        {[...amountFields, ["shuttle", "Total shuttle fees"] as const].map(([key, label]) => <div key={key}>
          <dt>{label}</dt><dd className="font-semibold">{price[key] == null ? "Unknown" : formatMyr(price[key])}</dd>
        </div>)}
      </dl>
      {initialPrice && <p>Original spreadsheet agreed total · {formatMyr(initialPrice)}</p>}
      <ReviewForm id={booking.id} kind="price" label="Save verified agreed price">
        <div className="grid gap-3 sm:grid-cols-3">{amountFields.map(([key, label]) => <label key={key}>
          {label} (MYR)<input name={key} className={input} min="0" step="0.01" type="number" required={key === "agreed"} defaultValue={price[key] ?? ""} />
        </label>)}</div>
        <label className="block">Reason for change<input name="reason" className={input} maxLength={500} required={price.agreed != null} /></label>
        <label className="flex gap-2"><input name="agreedConfirmed" type="checkbox" required />The agreed price has been confirmed.</label>
      </ReviewForm>
    </details>
    {!review.payment_verified_at && <details className="space-y-3 rounded-lg border border-slate-200 p-3 text-sm">
      <summary className="cursor-pointer font-medium">Verify legacy payment status</summary>
      <p>Record and verify any actual transactions in Payments first.</p>
      <ReviewForm id={booking.id} kind="payment" label="Mark payment history verified">
        <label className="flex gap-2"><input name="paymentConfirmed" type="checkbox" required />I checked the payment history and recorded any actual transactions.</label>
      </ReviewForm>
    </details>}
    {review.source.legs.map(leg => {
      const job = jobs.find(item => item.job_type === leg.direction);
      if (!job) return null;
      const past = job.requested_pickup_at && Date.parse(job.requested_pickup_at) <= now;
      return <details key={job.id} className="space-y-3 rounded-lg border border-slate-200 p-3 text-sm">
        <summary className="cursor-pointer font-medium">{job.job_type === "departure" ? "Departure" : "Return"} shuttle review</summary>
        <p>Original requested pickup · {displayDate(leg.pickup)}</p>
        {!leg.pickup && review.source.raw[job.job_type + "_pickup_at"] && <p>Unresolved source time · {review.source.raw[job.job_type + "_pickup_at"]}</p>}
        <p>Original passenger response · {leg.original || "Unknown"}</p>
        <p>Imported passenger count · {leg.passengers ?? "Unknown"}{leg.passengers != null && leg.passengerBasis !== "stated" && " (provisional)"}</p>
        {job.legacy_review_state === "unverified" && <>
          <p>{past ? "The scheduled pickup has passed. Verify what happened before closing this request." : "This trip is held for review before dispatch."}</p>
          <ReviewForm id={booking.id} kind="shuttle" label="Verify for dispatch">
            <input type="hidden" name="job" value={job.id} />
            <label className="block">Pickup (Malaysia time)<input name="pickup" className={input} type="datetime-local" step="1" defaultValue={localInputDate(job.requested_pickup_at)} required /></label>
            <div className="grid gap-3 sm:grid-cols-3">{[
              ["passengers", "Passengers", 1], ["large", "Large suitcases", 0], ["small", "Small suitcases", 0],
            ].map(([key, label, min]) => <label key={key}>{label}<input name={String(key)} className={input} type="number" min={min} max="100" required /></label>)}</div>
          </ReviewForm>
          {(past || !job.requested_pickup_at) && <ReviewForm id={booking.id} kind="historical" label="Mark as historical">
            <input type="hidden" name="job" value={job.id} />
            <label className="flex gap-2"><input name="historicalConfirmed" type="checkbox" required />I verified this request no longer needs dispatch.</label>
          </ReviewForm>}
        </>}
        {job.legacy_review_state === "historical" && <p>Reviewed as historical.</p>}
      </details>;
    })}
  </Card>;
}
