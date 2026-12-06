import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { isUuid } from "@/lib/admin-bookings/input";
import { basePath, displayDate, displayStatus, parkingLabels, paymentLabels, statusLabels, type BookingDetail } from "@/lib/admin-bookings/model";
import { requirePageRole } from "@/lib/auth/authorize";
import type { LegacyReview } from "@/app/admin/bookings/legacy-review";
import type { BookingQuote } from "@/lib/booking/pricing";
import type { PaymentSummary } from "@/lib/payments/model";
import { formatMyr, sumMyr } from "@/lib/payments/money";
import { PrintButton } from "./print-button";

export const metadata: Metadata = { title: "Booking summary | AmanVilla Parking" };

type Props = { params: Promise<{ id: string }> };

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-xs font-semibold text-slate-600">{label}</dt><dd className="mt-1 wrap-break-word">{children ?? "—"}</dd></div>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="space-y-3 border-t border-slate-300 pt-4">
    <h2 className="break-after-avoid text-base font-semibold">{title}</h2>
    {children}
  </section>;
}

function FeeRow({ label, detail, amount, total = false }: {
  label: string; detail?: ReactNode; amount: string; total?: boolean;
}) {
  return <div className={"flex break-inside-avoid justify-between gap-4 py-2 " + (total ? "border-t border-slate-400 text-base font-semibold" : "")}>
    <dt>{label}{detail && <span className="block text-xs text-slate-600">{detail}</span>}</dt>
    <dd className="shrink-0 text-right tabular-nums">{amount}</dd>
  </div>;
}

function PaymentBreakdown({ quote, legacy, hasShuttle, payment }: {
  quote?: BookingQuote; legacy?: LegacyReview["historical_price"]; hasShuttle: boolean; payment: PaymentSummary | null;
}) {
  const format = (amount: string | null | undefined) => amount == null ? "Unavailable" : formatMyr(amount);
  const parking = quote ? quote.parking : legacy?.parking;
  const discount = quote ? quote.discount : legacy?.discount;
  const departure = quote ? quote.departure : legacy?.departure;
  const returning = quote ? quote.returning : legacy?.returning;
  const combined = !quote ? legacy?.shuttle : null;
  const showCombined = combined != null && (departure == null || returning == null || sumMyr([departure, returning]) !== sumMyr([combined]));
  const quoteTotal = quote?.total ?? legacy?.agreed;
  const total = payment?.total ?? quoteTotal;
  const cents = (amount: string) => Math.round(Number(amount) * 100);
  const adjustment = payment?.total != null && quoteTotal != null ? cents(payment.total) - cents(quoteTotal) : 0;
  const count = (value: number, unit: string) => `${value} ${unit}${value === 1 ? "" : "s"}`;
  const parkingDetail = quote && <>{count(quote.days, "billable day")} × {count(quote.spaces, "vehicle")}
    {quote.parkingGroups?.some(group => group.promotionId)
      ? quote.parkingGroups.map(group => <span className="block" key={group.startsAt}>
        {group.promotion ?? "Standard rate"} · {count(group.days, "day")} at {formatMyr(group.rate)} per vehicle per day
      </span>)
      : <> × {formatMyr(quote.daily)} per vehicle per day</>}
  </>;
  function fareDetail(leg: BookingQuote["departureShuttle"]) {
    return leg ? `${count(leg.quotedVehicles, "vehicle")} × ${formatMyr(leg.farePerVehicle)}` : undefined;
  }

  return <>
    <dl className="divide-y divide-slate-200">
      <FeeRow label={quote ? parkingLabels[quote.type] + " parking" : "Parking"} detail={parkingDetail} amount={format(parking)} />
      {discount != null && cents(discount) > 0 && <FeeRow label={quote ? "Parking discount" : "Recorded discount"} amount={`−${formatMyr(discount)}`} />}
      {showCombined ? <FeeRow label="Shuttle fares" amount={formatMyr(combined)} /> : <>
        {departure != null && <FeeRow label="Departure shuttle" detail={fareDetail(quote?.departureShuttle)} amount={formatMyr(departure)} />}
        {returning != null && <FeeRow label="Return shuttle" detail={fareDetail(quote?.returnShuttle)} amount={formatMyr(returning)} />}
      </>}
      {hasShuttle && departure == null && returning == null && !showCombined && <FeeRow label="Shuttle fares"
        amount={quote?.shuttlePricingPending ? "Pending staff confirmation" : "Unavailable"} />}
      {adjustment !== 0 && <FeeRow label="Booking total adjustment" amount={`${adjustment < 0 ? "−" : "+"}${formatMyr((Math.abs(adjustment) / 100).toFixed(2))}`} />}
    </dl>
    <dl>
      <FeeRow label={quote?.shuttlePricingPending ? "Parking total (shuttle fare pending)" : "Total booking fees"} amount={format(total)} total />
    </dl>
    {payment && <p className="text-xs text-slate-600">Payment status · {paymentLabels[payment.state]}</p>}
  </>;
}

async function PrintableBooking({ params }: Props) {
  const client = await requirePageRole("admin");
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const [detailResult, paymentResult, quoteResult] = await Promise.all([
    client.rpc("admin_booking_detail", { p_id: id }),
    client.rpc("admin_booking_payments", { p_booking: id }),
    client.from("booking_price_snapshots").select("quote").eq("booking_id", id).order("revision", { ascending: false }).limit(1),
  ]);
  if (detailResult.error) {
    return <main className="mx-auto max-w-3xl space-y-3 p-6">
      <p role="alert">The booking could not be loaded. Refresh to try again.</p>
      <Link href={basePath + "/" + id} className="text-teal-800 underline">Back to booking</Link>
    </main>;
  }
  if (!detailResult.data) notFound();
  const { booking, vehicles, jobs } = detailResult.data as BookingDetail;
  const quote = quoteResult.data?.[0]?.quote as BookingQuote | undefined;
  const legacy = !quote && booking.legacy_booking_id
    ? (await client.from("legacy_booking_review").select("historical_price").eq("booking_id", id).maybeSingle()).data?.historical_price as LegacyReview["historical_price"] | undefined
    : undefined;
  const payment = paymentResult.error ? null : paymentResult.data as PaymentSummary | null;
  const detailHref = basePath + "/" + booking.id;

  return <main className="mx-auto max-w-3xl p-4 sm:p-8 print:max-w-none print:p-0">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
      <Link href={detailHref} className="text-sm font-medium text-teal-800 underline">Back to booking</Link>
      <PrintButton />
    </div>
    <article className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 text-sm sm:p-8 print:rounded-none print:border-0 print:p-0">
      <header className="flex break-inside-avoid items-center gap-3 sm:gap-5 print:gap-5">
        <Image src="/amanvilla-logo.jpeg" alt="AmanVilla Parking logo" width={120} height={120} loading="eager" unoptimized
          className="size-16 shrink-0 object-contain sm:size-28 print:size-[120px]" />
        <div>
          <p className="font-semibold text-teal-800 print:text-black">AmanVilla Parking</p>
          <h1 className="mt-1 text-2xl font-semibold">Booking summary</h1>
          <p className="mt-2">{booking.reference ?? booking.id} · {statusLabels[displayStatus(booking)]}</p>
          <p className="text-xs text-slate-600">Submitted {displayDate(booking.created_at)} · Malaysia time (MYT)</p>
        </div>
      </header>

      <Section title="Customer">
        <dl className="grid gap-3 sm:grid-cols-3 print:grid-cols-3">
          <Field label="Full name">{booking.customer_name}</Field>
          <Field label="Primary phone">{booking.customer_phone}</Field>
          {booking.secondary_phone && <Field label="Secondary phone">{booking.secondary_phone}</Field>}
          <Field label="Email">{booking.customer_email}</Field>
        </dl>
      </Section>

      <Section title="Parking and vehicles">
        <dl className="grid gap-3 sm:grid-cols-3 print:grid-cols-3">
          <Field label="Parking type">{booking.parking_type ? parkingLabels[booking.parking_type] : null}</Field>
          <Field label="Check-in">{displayDate(booking.parking_start_at)}</Field>
          <Field label="Check-out">{displayDate(booking.parking_end_at)}</Field>
        </dl>
        {vehicles.length ? <table className="w-full table-fixed text-left">
          <thead><tr className="border-b border-slate-300 text-xs text-slate-600">
            <th scope="col" className="py-1">Number plate</th><th scope="col" className="py-1">Vehicle</th>
          </tr></thead>
          <tbody>{vehicles.map(vehicle => <tr key={vehicle.id} className="break-inside-avoid border-b border-slate-200">
            <td className="wrap-break-word py-1.5">{vehicle.registration_number}</td>
            <td className="wrap-break-word py-1.5">{[vehicle.make, vehicle.model].filter(Boolean).join(" ") || "—"}</td>
          </tr>)}</tbody>
        </table> : <p>No vehicles recorded.</p>}
      </Section>

      <Section title="Shuttle trips">
        {jobs.length ? jobs.map(job => <div key={job.id} className="break-inside-avoid space-y-2 border-l border-slate-300 pl-3">
          <p className="font-medium">{job.job_type === "departure" ? "Departure" : "Return"} · {job.pickup_location} → {job.destination}</p>
          <dl>
            <Field label="Requested pickup">{displayDate(job.requested_pickup_at)}</Field>
          </dl>
          <p>{job.requested_passengers ?? booking.passenger_count} passengers · {job.requested_large_suitcases ?? booking.large_suitcase_count} large suitcases · {job.requested_small_suitcases ?? 0} small suitcases
            {job.flight_number && " · Flight " + job.flight_number}</p>
          {job.notes && <p className="whitespace-pre-wrap wrap-break-word">{job.notes}</p>}
        </div>) : <p>No shuttle trips recorded.</p>}
      </Section>

      <Section title="Payment summary">
        <PaymentBreakdown quote={quote} legacy={legacy} hasShuttle={jobs.some(job => job.status !== "cancelled")} payment={payment} />
      </Section>
    </article>
  </main>;
}

export default function PrintBookingPage(props: Props) {
  return <Suspense fallback={<p role="status" className="p-6">Loading booking summary...</p>}>
    <PrintableBooking {...props} />
  </Suspense>;
}
