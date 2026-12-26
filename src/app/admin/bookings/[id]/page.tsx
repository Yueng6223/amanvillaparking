import type { Metadata } from "next";
import { PriceBreakdown } from "@/components/booking-availability";
import type { BookingQuote } from "@/lib/booking/pricing";
import { PaymentSection } from "@/app/admin/payments/payment-section";
import type { PaymentSummary } from "@/lib/payments/model";
import { malaysiaDate } from "@/lib/parking/calendar";
import { resourceIssues } from "@/lib/resources/model";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Card, PageHeader } from "@/components/ui";
import { requirePageRole } from "@/lib/auth/authorize";
import { isUuid } from "@/lib/admin-bookings/input";
import { basePath, displayDate, displayStatus, parkingLabels, staffingLabels, statusLabels, type BookingDetail, type UndoOption } from "@/lib/admin-bookings/model";
import { activeShuttleRoutes, savedShuttleRoutes } from "@/lib/booking/route-catalog";
import { transferLabel } from "@/lib/booking/transfers";
import { BookingEditor, BookingOperations } from "../editor";
import { LegacyBookingReview, type LegacyReview } from "../legacy-review";
import { BookingRecordActions, UndoBookingAction } from "../record-actions";

export const metadata: Metadata = { title: "Booking Details | AmanVilla Parking" };


const entityNames: Record<string, string> = { booking_undo: "Booking", bookings: "Booking", booking_vehicles: "Parking vehicle", shuttle_jobs: "Shuttle job", shuttle_assignments: "Shuttle assignment", payments: "Payment" };

function activity(entry: BookingDetail["history"][number]) {
  const previous = entry.old_data;
  const next = entry.new_data;
  if (entry.table_name === "booking_reference_override") return "Approved reuse of " + next?.reference;
  if (entry.table_name === "booking_undo") return "Undid " + String(next?.operation).replace("_", "-");
  if (entry.table_name === "shuttle_issues") return "Driver reported " + (next?.kind === "delay" ? "a delay" : "a problem");
  if (entry.table_name === "shuttle_assignments" && entry.action === "update" && previous && next?.driver_progress !== previous.driver_progress) return "Driver progress updated";
  if (entry.table_name === "shuttle_jobs" && next?.capacity_override_reason) return "Capacity override recorded";
  if (entry.table_name === "payments") {
    if (next?.decision === "rejected") return "Rejection reason recorded";
    if (entry.action === "insert" && next?.kind === "reversal") return "Reversal recorded";
    if (entry.action === "update" && next?.verification_status !== previous?.verification_status) {
      return next?.verification_status === "verified" ? "Verified" : "Rejected";
    }
  }
  if (entry.action === "insert") return "Added";
  if (entry.action === "delete") return "Removed";
  if (entry.table_name === "bookings" && next?.reference !== previous?.reference) return "Booking number changed";
  if (entry.table_name === "bookings" && next?.total_amount_myr !== previous?.total_amount_myr) return "Booking total changed";
  if (next?.rejected_at && !previous?.rejected_at) return "Rejected";
  if (next?.checked_out_at && !previous?.checked_out_at) return "Checked out";
  if (next?.checked_in_at && !previous?.checked_in_at) return "Checked in";
  if (next?.status === "confirmed" && previous?.status !== "confirmed") return "Confirmed";
  if (next?.status === "cancelled" && previous?.status !== "cancelled") return "Cancelled";
  if (next?.released_at && !previous?.released_at) return "Released resource";
  return "Updated";
}

function BookingOverview({ detail, originalNotes }: { detail: BookingDetail; originalNotes?: string }) {
  const { booking, vehicles, staffing } = detail;
  const bookingNotes = booking.notes?.trim() || originalNotes?.trim();
  return (
    <Card className="space-y-4 p-4 sm:p-5">
      <h2 className="font-semibold">Booking overview</h2>
      <dl className="grid gap-4 text-sm sm:grid-cols-2 xl:grid-cols-3">
        <div><dt className="font-medium">Customer</dt><dd>{booking.customer_name ?? "—"} · {booking.customer_phone ?? "—"}</dd>
          {booking.secondary_phone && <dd>Secondary phone · {booking.secondary_phone}</dd>}<dd>{booking.customer_email}</dd></div>
        <div><dt className="font-medium">Parking</dt><dd>{booking.parking_type ? parkingLabels[booking.parking_type] : "—"}</dd><dd>{displayDate(booking.parking_start_at)} to {displayDate(booking.parking_end_at)}</dd></div>
        <div><dt className="font-medium">Vehicles</dt>{vehicles.length ? vehicles.map(vehicle => <dd key={vehicle.id}>{vehicle.registration_number ?? "Plate unknown"}{vehicle.model && " · " + vehicle.model}{vehicle.parking_space_code && " · Bay " + vehicle.parking_space_code}</dd>) : <dd>—</dd>}</div>
        <div><dt className="font-medium">Submitted</dt><dd>{displayDate(booking.created_at)}</dd></div>
        <div><dt className="font-medium">Actual check-in and check-out</dt><dd>{displayDate(booking.checked_in_at)} / {displayDate(booking.checked_out_at)}</dd></div>
        {booking.cancellation_reason && <div><dt className="font-medium">Closure reason</dt><dd>{booking.cancellation_reason}</dd></div>}
        {bookingNotes && <div className="col-span-full">
          <dt className="font-medium">Booking notes</dt><dd className="whitespace-pre-wrap break-words">{bookingNotes}</dd>
        </div>}
        {detail.jobs.map(job => {
          const notes = job.notes?.trim();
          return notes && <div key={job.id} className="col-span-full">
            <dt className="font-medium">{job.job_type === "departure" ? "Departure shuttle notes" : "Return shuttle notes"}</dt>
            <dd className="whitespace-pre-wrap break-words">{notes}</dd>
          </div>;
        })}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Badge tone="teal">{statusLabels[displayStatus(booking)]}</Badge>
        <Badge tone={staffing === "partial" || staffing === "unassigned" ? "amber" : "slate"}>{staffingLabels[staffing]}</Badge>
      </div>
      {(staffing === "partial" || staffing === "unassigned") && (
        <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">Shuttle staffing needs review. Check drivers, vehicle capacity, and any flagged schedule changes.</p>
      )}
    </Card>
  );
}

function ShuttleOverview({ detail }: { detail: BookingDetail }) {
  return (
    <Card className="space-y-4 p-4 sm:p-5">
      <h2 className="font-semibold">Shuttle jobs and assignments</h2>
      {detail.jobs.length === 0 && <p className="text-sm text-slate-600">No shuttle jobs.</p>}
      {detail.jobs.map(job => (
        <section key={job.id} className="space-y-2 rounded-lg border border-slate-200 p-3 text-sm">
          <h3 className="font-semibold">{job.job_type === "departure" ? "Departure" : "Return"} · {
            job.status === "completed" ? "Completed" : job.dispatch_past ? "Past · No dispatch required" : job.legacy_review_state === "unverified" ? "Legacy review required"
              : job.legacy_review_state === "historical" ? "Historical request" : job.status.replaceAll("_", " ")
          }</h3>
          <p>{job.pickup_location} to {job.destination}</p>
          {detail.booking.status === "confirmed" && !job.dispatch_past && !["completed", "cancelled"].includes(job.status)
            && (job.scheduled_pickup_at || job.requested_pickup_at) &&
            <Link className="inline-block font-medium text-teal-800 underline" prefetch={false}
              href={`/admin/dispatch?view=day&from=${malaysiaDate(new Date(job.scheduled_pickup_at ?? job.requested_pickup_at!))}&job=${job.id}`}>
              Open {job.job_type} in Dispatch
            </Link>}
          <p>Transfer arrangement · {transferLabel(job.transfer_preference, job.job_type)}</p>
          <p>Requested pickup {displayDate(job.requested_pickup_at)}</p>
          <p>Scheduled pickup {displayDate(job.scheduled_pickup_at)} · End {displayDate(job.expected_end_at)}</p>
          <p>{job.legacy_review_state && job.legacy_review_state !== "verified"
            ? "See the legacy review for the original passenger and luggage details."
            : <>{job.requested_passengers ?? detail.booking.passenger_count} passengers · {job.requested_large_suitcases ?? detail.booking.large_suitcase_count} large suitcases · {job.requested_small_suitcases ?? 0} small suitcases</>}</p>
          <p>Assigned shuttle vehicles: {new Set(job.assignments.filter(assignment => !assignment.released_at && assignment.vehicle_id).map(assignment => assignment.vehicle_id)).size}</p>
          {job.confirmed_vehicle_count != null && <p>Vehicles confirmed: {job.confirmed_vehicle_count}</p>}
          {job.flight_number && <p>Flight {job.flight_number}</p>}
          {job.notes && <p className="whitespace-pre-wrap break-words">{job.notes}</p>}
          {!job.dispatch_past && job.assignment_conflict && <p role="alert" className="rounded bg-amber-50 p-2 text-amber-950">{job.assignment_conflict}</p>}
          {job.assignments.length ? <ul className="space-y-1 border-t border-slate-200 pt-2">
            {job.assignments.map(assignment => (
              <li key={assignment.id}>
                Driver {assignment.driver_name ?? "—"} · Vehicle {assignment.vehicle_plate ?? "—"}
                {!job.dispatch_past && assignment.driver_issue && <p className="font-medium text-amber-900">Driver needs reassignment · {resourceIssues[assignment.driver_issue]}</p>}
                {!job.dispatch_past && assignment.vehicle_issue && <p className="font-medium text-amber-900">Vehicle needs reassignment · {resourceIssues[assignment.vehicle_issue]}</p>}
                {assignment.released_at && <span className="text-slate-500"> · Pickup {displayDate(assignment.scheduled_pickup_at)} · Released {displayDate(assignment.released_at)}</span>}
              </li>
            ))}
          </ul> : <p className="text-slate-600">No linked resources.</p>}
        </section>
      ))}
    </Card>
  );
}

function AuditHistory({ detail }: { detail: BookingDetail }) {
  return (
    <Card className="space-y-3 p-4 sm:p-5">
      <h2 className="font-semibold">Activity history</h2>
      {detail.history.length === 0 && <p className="text-sm text-slate-600">No recorded activity.</p>}
      {detail.history.length === 100 && <p className="text-sm text-slate-500">Showing the latest 100 events.</p>}
      <ul className="divide-y divide-slate-100">
        {detail.history.map(entry => (
          <li key={entry.id} className="py-2 text-sm">
            <details>
              <summary className="cursor-pointer">
                {activity(entry)} · {entityNames[entry.table_name] ?? entry.table_name} · {entry.actor ?? "System / public booking"} · {displayDate(entry.created_at)}
              </summary>
              <pre className="mt-2 max-h-64 overflow-auto rounded bg-slate-50 p-2 text-xs">{JSON.stringify({ before: entry.old_data, after: entry.new_data }, null, 2)}</pre>
            </details>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default async function BookingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const client = await requirePageRole("admin");
  const { id } = await params;
  const back = <Link href={basePath} className="mb-4 inline-block text-sm font-medium text-teal-800 underline">Back to bookings</Link>;
  if (!isUuid(id)) notFound();

  const [{ data, error }, payment, routes, quotes, undo, discounts] = await Promise.all([
    client.rpc("admin_booking_detail", { p_id: id }),
    client.rpc("admin_booking_payments", { p_booking: id }),
    activeShuttleRoutes().catch(() => []),
    client.from("booking_price_snapshots").select("revision,quote,quoted_at").eq("booking_id", id).order("revision", { ascending: false }).limit(1),
    client.rpc("admin_booking_undo_options", { p_id: id }),
    client.from("long_stay_discounts").select("id,min_days,max_days,percentage,discount_mode,start_date,end_date,manual_only")
      .eq("active", true).order("min_days").order("id"),
  ]);
  if (error) return <>{back}<p role="alert">This booking could not be loaded. Refresh to try again.</p></>;
  if (!data) notFound();
  const detail = data as BookingDetail;
  const options = (undo.data ?? []) as UndoOption[];
  const { booking } = detail;
  const legacy = booking.legacy_booking_id ? await client.rpc("admin_legacy_booking_review", { p_booking: id }) : null;
  const legacyReview = legacy?.data as (LegacyReview & { capacity_review: boolean; evaluated_at: string }) | null;
  const latestQuote = quotes.data?.[0] as { revision: number; quote: BookingQuote; quoted_at: string } | undefined;
  const editable = ["draft", "pending_confirmation", "confirmed"].includes(booking.status)
    && (!booking.legacy_booking_id || detail.vehicles.every(vehicle => vehicle.registration_number !== null));
  const missingRoutes = detail.jobs.flatMap(job => job.route_id && !routes.some(route => route.id === job.route_id) ? [job.route_id] : []);
  const editorRoutes = editable ? [...routes, ...await savedShuttleRoutes(client, missingRoutes)] : routes;
  return (
    <>
      {back}
      <PageHeader title={booking.reference ?? "Booking details"} description="Dates and times are shown in Malaysia time."
        action={<div className="flex flex-wrap gap-2">
          <Link href={basePath + "/" + booking.id + "/print"} prefetch={false}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-teal-800">
            Print / Save as PDF
          </Link>
          {options.map(option => <UndoBookingAction key={option.token} option={option} />)}
          {booking.reference && <BookingRecordActions key={booking.updated_at} id={booking.id} version={booking.updated_at} reference={booking.reference} />}
        </div>} />
      <div className="space-y-4">
        {undo.error && <p role="status">Undo options could not be loaded.</p>}
        <BookingOverview detail={detail} originalNotes={legacyReview?.source.raw.customer_notes} />
        {legacyReview && <LegacyBookingReview detail={detail} review={legacyReview} now={Date.parse(legacyReview.evaluated_at)} capacityReview={legacyReview.capacity_review} />}
        {legacy?.error && <p role="alert">Legacy review information could not be loaded.</p>}
        <BookingOperations detail={{ booking, jobs: detail.jobs }} quote={latestQuote?.quote} key={"actions-" + booking.updated_at} />
        <ShuttleOverview detail={detail} />
        {latestQuote && <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="font-semibold">Saved booking quote</h2>
          <p className="text-sm text-slate-600">Revision {latestQuote.revision} · {displayDate(latestQuote.quoted_at)}</p>
          <PriceBreakdown quote={latestQuote.quote} />
        </section>}
        <PaymentSection booking={id} summary={payment.error ? null : payment.data as PaymentSummary | null}
          today={malaysiaDate(new Date())} legacy={!!booking.legacy_booking_id} />
        {editable && <details className="rounded-xl border border-slate-200 bg-white p-4" key={"editor-" + booking.updated_at}>
          <summary className="cursor-pointer font-semibold">Edit booking details</summary>
          <div className="mt-4"><BookingEditor discounts={discounts.error ? null : discounts.data} routes={editorRoutes} quote={latestQuote?.quote} detail={{ booking, vehicles: detail.vehicles, jobs: detail.jobs }} /></div>
        </details>}
        <AuditHistory detail={detail} />
      </div>
    </>
  );
}
