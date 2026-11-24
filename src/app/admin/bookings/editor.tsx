"use client";

import { startTransition, useActionState, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { BookingCalendar, emptyDates, PriceBreakdown, useBookingPreview } from "@/components/booking-availability";
import type { ParkingType } from "@/lib/booking/pricing";
import { DateTimeFields } from "@/components/date-time-fields";
import { Card } from "@/components/ui";
import { localInputDate, displayDate, operationLabels, type BookingDetail, type BookingJob, type Direction, type Operation } from "@/lib/admin-bookings/model";
import type { ShuttleRoute } from "@/lib/booking/routes";
import { departureOrigin, maxSpaces } from "@/lib/booking/validation";
import { changeBooking, reviewAdminBooking, saveBooking } from "./actions";

const input = "mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const primary = "rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60";
const secondary = "rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold disabled:opacity-60";
const dialogStyle = "fixed inset-0 m-auto max-h-[90vh] w-[min(92vw,28rem)] rounded-xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-950/40";
type EditDetail = Pick<BookingDetail, "booking" | "vehicles" | "jobs">;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block text-sm font-medium">{label}{children}</label>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <Card className="space-y-4 p-4 sm:p-5"><h2 className="font-semibold">{title}</h2>{children}</Card>;
}

function ShuttleEdit({ job, direction, detail, routes, pickup = "", onRouteChange }: {
  job?: BookingJob; direction: Direction; detail?: EditDetail; routes: ShuttleRoute[];
  pickup?: string; onRouteChange: (route: string | null) => void;
}) {
  const [enabled, setEnabled] = useState(!!job && job.status !== "cancelled");
  const fixedOrigin = !detail && direction === "departure";
  const [selectedOrigin, setOrigin] = useState(job?.pickup_location ?? "");
  const origin = fixedOrigin ? departureOrigin : selectedOrigin;
  const [destination, setDestination] = useState(job?.destination ?? "");
  const pairs = routes.map(route => ({ origin: route.origin.name, destination: route.destination.name }));
  if (job?.pickup_location && job.destination) pairs.push({ origin: job.pickup_location, destination: job.destination });
  const origins = [...new Set(pairs.map(pair => pair.origin))].sort();
  const destinations = [...new Set(pairs.filter(pair => pair.origin === origin).map(pair => pair.destination))].sort();
  const prefix = direction + ".";
  const closed = job?.status === "in_transit" || job?.status === "completed";
  function chooseDestination(value: string) {
    setDestination(value);
    onRouteChange(routes.find(route => route.origin.name === origin && route.destination.name === value)?.id ?? "");
  }
  function chooseShuttle(value: boolean) {
    setEnabled(value);
    const selected = routes.find(route => route.origin.name === origin && route.destination.name === destination);
    onRouteChange(value ? selected?.id ?? "" : null);
  }
  return (
    <Section title={direction === "departure" ? "Departure shuttle" : "Return shuttle"}>
      <input type="hidden" name={prefix + "version"} value={job?.updated_at ?? ""} />
      {closed ? <p className="text-sm text-slate-600">This shuttle is {job.status.replaceAll("_", " ")}. Its operational record is protected.</p> : (
        <>
          {detail ? (
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" name={prefix + "enabled"} checked={enabled} onChange={event => chooseShuttle(event.target.checked)} /> Shuttle required
            </label>
          ) : (
            <fieldset>
              <legend className="text-sm font-medium">Shuttle required?</legend>
              <div className="mt-2 flex gap-5">
                <label className="flex items-center gap-2"><input type="radio" name={prefix + "enabled"} value="off" checked={!enabled} onChange={() => chooseShuttle(false)} /> No</label>
                <label className="flex items-center gap-2"><input type="radio" name={prefix + "enabled"} value="on" checked={enabled} onChange={() => chooseShuttle(true)} /> Yes</label>
              </div>
            </fieldset>
          )}
          {enabled && <div className="grid gap-4 sm:grid-cols-2">
            {job?.route_id && <>
              <input type="hidden" name={prefix + "origin"} value={origin} />
              <input type="hidden" name={prefix + "destination"} value={destination} />
            </>}
            <Field label="Origin">
              {fixedOrigin ? <input className={input + " read-only:bg-slate-50"} value={origin} readOnly /> :
                <select className={input} name={prefix + "origin"} value={origin} disabled={!!job?.route_id}
                  required onChange={event => { setOrigin(event.target.value); setDestination(""); onRouteChange(""); }}>
                  <option value="">Select a location</option>
                  {origins.map(name => <option key={name}>{name}</option>)}
                </select>}
            </Field>
            <Field label="Destination">
              <select className={input} name={prefix + "destination"} value={destination} disabled={!!job?.route_id}
                required onChange={event => chooseDestination(event.target.value)}>
                <option value="">Select a location</option>
                {destinations.map(name => <option key={name}>{name}</option>)}
              </select>
            </Field>
            <DateTimeFields key={pickup} label="Requested pickup" name={prefix + "requested"} className={input} required={!job || !!job.route_id}
              defaultValue={job ? localInputDate(job.requested_pickup_at) : pickup} />
            <Field label="Passengers"><input className={input} name={prefix + "passengers"} type="number" min={1} max={100} defaultValue={job?.requested_passengers ?? detail?.booking.passenger_count ?? 1} required /></Field>
            <Field label="Large suitcases"><input className={input} name={prefix + "suitcases"} type="number" min={0} max={100} defaultValue={job?.requested_large_suitcases ?? detail?.booking.large_suitcase_count ?? 0} required /></Field>
            <Field label="Flight number (optional)"><input className={input} name={prefix + "flight"} maxLength={20} defaultValue={job?.flight_number ?? ""} /></Field>
            <Field label="Additional notes (optional)"><textarea className={input} name={prefix + "notes"} maxLength={1000} defaultValue={job?.notes ?? ""} /></Field>
          </div>}
        </>
      )}
    </Section>
  );
}

export function BookingEditor({ detail, routes }: { detail?: EditDetail; routes: ShuttleRoute[] }) {
  const booking = detail?.booking;
  const [error, dispatch, pending] = useActionState(saveBooking.bind(null, booking?.id ?? null, booking?.updated_at ?? null), "");
  const [dates, setDates] = useState(emptyDates);
  const [type, setType] = useState<ParkingType>(booking?.parking_type === "uncovered" ? "uncovered" : "covered");
  const [departure, setDeparture] = useState<string | null>(null);
  const [returning, setReturning] = useState<string | null>(null);
  const [checking, startReview] = useTransition();
  const [review, setReview] = useState<Extract<Awaited<ReturnType<typeof reviewAdminBooking>>, { booking: unknown }> | null>(null);
  const [reviewError, setReviewError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const staged = useRef<FormData>(null);
  const nextVehicle = useRef(0);
  const [vehicles, setVehicles] = useState(() => detail?.vehicles.length
    ? detail.vehicles.map(v => ({ key: v.id, id: v.id, plate: v.registration_number, model: v.model ?? "" }))
    : [{ key: "initial", id: "", plate: "", model: "" }]);

  const preview = useBookingPreview(type, dates, vehicles.length, departure, returning, false, !booking);

  function resizeVehicles(count: number) {
    setVehicles(current => Array.from({ length: count }, (_, index) =>
      current[index] ?? { key: "new-" + index, id: "", plate: "", model: "" }));
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (booking) {
      staged.current = data;
      dialog.current?.showModal();
    } else if (review) {
      data.set("reviewedQuote", JSON.stringify(review.quote));
      startTransition(() => dispatch(data));
    } else {
      setReviewError("");
      startReview(async () => {
        const result = await reviewAdminBooking(data);
        if (result.booking) setReview(result);
        else setReviewError(result.error);
      });
    }
  }

  return (
    <>
      <form method="post" onSubmit={save} onChange={() => {
        setReview(null);
        setReviewError("");
      }}>
        <fieldset disabled={pending || checking} className="space-y-4">
          <Section title="Customer details">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Full name"><input name="name" required maxLength={120} defaultValue={booking?.customer_name ?? ""} className={input} /></Field>
              <Field label="Phone"><input name="phone" type="tel" required maxLength={30} defaultValue={booking?.customer_phone ?? ""} className={input} /></Field>
              <Field label="Email (optional)"><input name="email" type="email" maxLength={254} defaultValue={booking?.customer_email ?? ""} className={input} /></Field>
            </div>
          </Section>
          <Section title="Parking reservation">
            <div className="grid gap-4 sm:grid-cols-2">
              {booking && <><DateTimeFields label="Check-in" name="start" className={input} required defaultValue={localInputDate(booking?.parking_start_at)} />
              <DateTimeFields label="Check-out" name="end" className={input} required defaultValue={localInputDate(booking?.parking_end_at)} /></>}
              <Field label="Parking type"><select name="type" value={type} onChange={event => setType(event.target.value as ParkingType)} className={input}><option value="covered">Covered</option><option value="uncovered">Uncovered</option></select></Field>
              {!booking && <Field label="Parking spaces">
                <select name="spaces" value={vehicles.length} onChange={event => resizeVehicles(Number(event.target.value))} className={input}>
                  {Array.from({ length: maxSpaces }, (_, index) => <option key={index + 1}>{index + 1}</option>)}
                </select>
              </Field>}
            </div>
            {!booking && <BookingCalendar dates={dates} type={type} spaces={vehicles.length} customer={false} available={preview.data?.available}
              change={value => { setDates(value); setReview(null); setReviewError(""); }} />}
            {vehicles.map((vehicle, index) => (
              <fieldset key={vehicle.key} className="rounded-lg border border-slate-200 p-3">
                <input type="hidden" name="vehicleId" value={vehicle.id} />
                <legend className="px-1 text-sm font-medium">Vehicle {index + 1}</legend>
                <div className={booking ? "grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]" : "grid gap-4 sm:grid-cols-2"}>
                  <Field label="Plate number"><input name="plate" defaultValue={vehicle.plate} required maxLength={20} className={input} /></Field>
                  <Field label="Vehicle model"><input name="model" defaultValue={vehicle.model} required={!booking} maxLength={80} className={input} /></Field>
                  {booking && <button type="button" className={secondary} disabled={vehicles.length <= 1} onClick={() => setVehicles(vehicles.filter(item => item.key !== vehicle.key))}>Remove</button>}
                </div>
              </fieldset>
            ))}
            {booking && <button type="button" className={secondary} disabled={vehicles.length >= 100} onClick={() => {
              setVehicles([...vehicles, { key: "new-" + nextVehicle.current++, id: "", plate: "", model: "" }]);
            }}>Add vehicle</button>}
          </Section>
          <ShuttleEdit direction="departure" onRouteChange={setDeparture} pickup={booking ? "" : dates.startDate + "T" + dates.startTime} job={detail?.jobs.find(job => job.job_type === "departure")} detail={detail} routes={routes} />
          <ShuttleEdit direction="return" onRouteChange={setReturning} pickup={booking ? "" : dates.endDate + "T" + dates.endTime} job={detail?.jobs.find(job => job.job_type === "return")} detail={detail} routes={routes} />
          {review && <Card className="space-y-2 p-4 text-sm">
            <h2 className="font-semibold">Review booking</h2>
            <p>{review.booking.name} · {review.booking.phone}{review.booking.email && " · " + review.booking.email}</p>
            <p>{displayDate(review.booking.start)} – {displayDate(review.booking.end)}</p>
            <p>{review.booking.vehicles.map(vehicle => vehicle.plate + " (" + vehicle.model + ")").join(", ")}</p>
            {[review.booking.departure, review.booking.return].map((leg, index) => <p key={index}>
              {index ? "Return shuttle" : "Departure shuttle"} · {leg.enabled
                ? leg.origin + " → " + leg.destination + " · " + displayDate(leg.requested) : "Not selected"}
            </p>)}
            <button type="button" className={secondary} onClick={() => setReview(null)}>Edit details</button>
          </Card>}
          {(review?.quote || preview.data?.quote) && <PriceBreakdown quote={review?.quote ?? preview.data!.quote} />}
          {preview.loading && <p role="status" className="text-sm">Checking availability and price…</p>}
          {!booking && preview.error === "pricing" && <p className="text-sm text-red-700">
            Booking rates are missing. <a href="/admin/settings#pricing" className="underline">Open Pricing &amp; Discounts</a>
          </p>}
          {!booking && preview.error === "routeFare" && <p className="text-sm text-red-700">
            Set a fare for the selected route in <a href="/admin/routes" className="underline">Shuttle Routes</a>.
          </p>}
          {!booking && preview.error === "unavailable" && <p role="status" className="text-sm">The price preview could not be loaded.</p>}
          {(reviewError || error) && <p role="alert" className="text-sm text-red-700">{reviewError || error}</p>}
          <button className={primary} disabled={preview.loading}>{checking ? "Checking..." : pending ? "Saving..." : booking
            ? "Save changes" : review ? "Create pending booking" : "Review"}</button>
        </fieldset>
      </form>
      <dialog ref={dialog} className={dialogStyle} aria-labelledby="save-booking-title">
        <h2 id="save-booking-title" className="font-semibold">Save booking changes?</h2>
        <p className="mt-2 text-sm text-slate-600">{booking?.status === "confirmed"
          ? "Parking capacity will be checked again. Shuttle schedule conflicts will be flagged on the booking."
          : "Shuttle schedule conflicts will be flagged on the booking."}</p>
        <p className="mt-2 text-sm text-slate-600">For bookings with a saved quote, changes to the parking period, vehicle count, parking type, or shuttle selections use current rates and keep the original quote on record.</p>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className={secondary} onClick={() => dialog.current?.close()}>Go back</button>
          <button type="button" className={primary} onClick={() => {
            const data = staged.current;
            dialog.current?.close();
            if (data) startTransition(() => dispatch(data));
          }}>Save changes</button>
        </div>
      </dialog>
    </>
  );
}

export function BookingOperations({ detail }: { detail: Pick<BookingDetail, "booking" | "staffing"> }) {
  const booking = detail.booking;
  const [error, action, pending] = useActionState(changeBooking.bind(null, booking.id, booking.updated_at), "");
  const [operation, setOperation] = useState<Operation>("confirm");
  const dialog = useRef<HTMLDialogElement>(null);
  const canReview = booking.status === "draft" || booking.status === "pending_confirmation";
  const operations: Operation[] = canReview ? ["confirm", "reject", "cancel"]
    : booking.status === "confirmed" ? [booking.checked_in_at ? "check_out" : "check_in", "cancel"] : [];
  const reviewRequired = operation === "confirm" && (detail.staffing === "partial" || detail.staffing === "unassigned");
  const needsReason = operation === "reject" || operation === "cancel";
  if (!operations.length) return null;
  return (
    <Section title="Booking actions">
      <div className="flex flex-wrap gap-2">
        {operations.map(item => <button key={item} type="button" className={secondary} onClick={() => {
          setOperation(item);
          dialog.current?.showModal();
        }}>{operationLabels[item]}</button>)}
      </div>
      <dialog ref={dialog} className={dialogStyle} aria-labelledby="booking-operation-title" onCancel={event => {
        if (pending) event.preventDefault();
      }}>
        <form action={action} className="space-y-4" key={operation}>
          <h2 id="booking-operation-title" className="font-semibold">{operationLabels[operation]}?</h2>
          <input type="hidden" name="operation" value={operation} />
          <input type="hidden" name="confirmed" value="on" />
          {operation === "confirm" && <p className="text-sm text-slate-600">Confirmation checks capacity and reserves the requested spaces. Payment verification is separate.</p>}
          {operation === "cancel" && <p className="text-sm text-slate-600">Cancellation releases reserved parking and shuttle resources. The booking history is kept.</p>}
          {reviewRequired && <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-sm">
            <input type="checkbox" name="reviewed" required className="mt-1" /> I reviewed the shuttle staffing warning and want to continue.
          </label>}
          {needsReason && <Field label="Reason"><textarea name="reason" required maxLength={500} className={input} /></Field>}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={secondary} disabled={pending} onClick={() => dialog.current?.close()}>Go back</button>
            <button className={primary} disabled={pending}>{pending ? "Saving..." : operationLabels[operation]}</button>
          </div>
        </form>
      </dialog>
    </Section>
  );
}
