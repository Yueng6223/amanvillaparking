import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { isUuid } from "@/lib/admin-bookings/input";
import { basePath, displayDate, displayStatus, parkingLabels, paymentLabels, statusLabels, type BookingDetail } from "@/lib/admin-bookings/model";
import { requirePageRole } from "@/lib/auth/authorize";
import type { PaymentSummary } from "@/lib/payments/model";
import { formatMyr } from "@/lib/payments/money";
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

async function PrintableBooking({ params }: Props) {
  const client = await requirePageRole("admin");
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const [detailResult, paymentResult] = await Promise.all([
    client.rpc("admin_booking_detail", { p_id: id }),
    client.rpc("admin_booking_payments", { p_booking: id }),
  ]);
  if (detailResult.error) {
    return <main className="mx-auto max-w-3xl space-y-3 p-6">
      <p role="alert">The booking could not be loaded. Refresh to try again.</p>
      <Link href={basePath + "/" + id} className="text-teal-800 underline">Back to booking</Link>
    </main>;
  }
  if (!detailResult.data) notFound();
  const { booking, vehicles, jobs } = detailResult.data as BookingDetail;
  const payment = paymentResult.error ? null : paymentResult.data as PaymentSummary | null;
  const detailHref = basePath + "/" + booking.id;

  return <main className="mx-auto max-w-3xl p-4 sm:p-8 print:max-w-none print:p-0">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
      <Link href={detailHref} className="text-sm font-medium text-teal-800 underline">Back to booking</Link>
      <PrintButton />
    </div>
    <article className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 text-sm sm:p-8 print:rounded-none print:border-0 print:p-0">
      <header className="break-inside-avoid">
        <p className="font-semibold text-teal-800 print:text-black">AmanVilla Parking</p>
        <h1 className="mt-1 text-2xl font-semibold">Booking summary</h1>
        <p className="mt-2">{booking.reference ?? booking.id} · {statusLabels[displayStatus(booking)]}</p>
        <p className="text-xs text-slate-600">Submitted {displayDate(booking.created_at)} · Malaysia time (MYT)</p>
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
            <th scope="col" className="py-1">Number plate</th><th scope="col" className="py-1">Vehicle</th><th scope="col" className="py-1">Parking bay</th>
          </tr></thead>
          <tbody>{vehicles.map(vehicle => <tr key={vehicle.id} className="break-inside-avoid border-b border-slate-200">
            <td className="wrap-break-word py-1.5">{vehicle.registration_number}</td>
            <td className="wrap-break-word py-1.5">{[vehicle.make, vehicle.model].filter(Boolean).join(" ") || "—"}</td>
            <td className="wrap-break-word py-1.5">{vehicle.parking_space_code ?? "—"}</td>
          </tr>)}</tbody>
        </table> : <p>No vehicles recorded.</p>}
      </Section>

      <Section title="Shuttle trips">
        {jobs.length ? jobs.map(job => <div key={job.id} className="break-inside-avoid space-y-2 border-l border-slate-300 pl-3">
          <p className="font-medium">{job.job_type === "departure" ? "Departure" : "Return"} · {job.pickup_location} → {job.destination}</p>
          <dl className="grid gap-2 sm:grid-cols-3 print:grid-cols-3">
            <Field label="Requested pickup">{displayDate(job.requested_pickup_at)}</Field>
            <Field label="Scheduled pickup">{displayDate(job.scheduled_pickup_at)}</Field>
            <Field label="Expected end">{displayDate(job.expected_end_at)}</Field>
          </dl>
          <p>{job.requested_passengers ?? booking.passenger_count} passengers · {job.requested_large_suitcases ?? booking.large_suitcase_count} large suitcases · {job.requested_small_suitcases ?? 0} small suitcases
            {job.flight_number && " · Flight " + job.flight_number}</p>
          {job.notes && <p className="whitespace-pre-wrap wrap-break-word">{job.notes}</p>}
        </div>) : <p>No shuttle trips recorded.</p>}
      </Section>

      <Section title="Payment summary">
        {payment ? <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 print:grid-cols-4">
          <Field label="Status">{paymentLabels[payment.state]}</Field>
          <Field label="Total">{payment.total === null ? null : formatMyr(payment.total)}</Field>
          <Field label="Verified net payments">{formatMyr(payment.net)}</Field>
          <Field label="Balance due">{payment.balance === null ? null : formatMyr(payment.balance)}</Field>
        </dl> : <p>Payment summary unavailable.</p>}
      </Section>
    </article>
  </main>;
}

export default function PrintBookingPage(props: Props) {
  return <Suspense fallback={<p role="status" className="p-6">Loading booking summary...</p>}>
    <PrintableBooking {...props} />
  </Suspense>;
}
