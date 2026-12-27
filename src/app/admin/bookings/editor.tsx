"use client";

import { startTransition, useActionState, useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { DateTimeFields } from "@/components/date-time-fields";
import { PriceBreakdown } from "@/components/booking-availability";
import { BookingPhoneFields } from "@/components/booking-phone-fields";
import { Card } from "@/components/ui";
import { displayDate, localInputDate, operationLabels, type BookingDetail, type BookingJob, type Direction, type Operation } from "@/lib/admin-bookings/model";
import type { ShuttleRoute } from "@/lib/booking/routes";
import type { Discount } from "../pricing/pricing-forms";
import type { BookingQuote } from "@/lib/booking/pricing";
import { bookingPhones } from "@/lib/booking/phone.mjs";
import { copy } from "@/lib/booking/copy";
import { formatMyr } from "@/lib/payments/money";
import { changeBooking, checkOutstandingBalance, reviewBookingEdit, reviewVehicleConfirmation, saveBooking } from "./actions";

const input = "mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const primary = "rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60";
const secondary = "rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold disabled:opacity-60";
const dialogStyle = "fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-950/40";
type EditDetail = Pick<BookingDetail, "booking" | "vehicles" | "jobs">;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block text-sm font-medium">{label}{children}</label>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <Card className="space-y-4 p-4 sm:p-5"><h2 className="font-semibold">{title}</h2>{children}</Card>;
}

function ShortfallReview({ quote, checked, onChange }: {
  quote: BookingQuote; checked: boolean; onChange: (accepted: boolean) => void;
}) {
  if (!quote.capacityReview) return null;
  return <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
    <p className="font-semibold">Understaffed · Dispatch review required</p>
    {(["departure", "return"] as const).map(direction => {
      const needed = quote.capacityReview?.[direction];
      const leg = direction === "departure" ? quote.departureShuttle : quote.returnShuttle;
      return needed && leg ? <p key={direction}>
        {direction === "departure" ? "Departure" : "Return"} · {leg.quotedVehicles} billed · {needed} needed for {leg.passengers} passengers and luggage
      </p> : null;
    })}
    <p>Dispatch must arrange enough seats and luggage space before pickup. No vehicle has been reassigned.</p>
    <label className="flex items-start gap-2 font-medium">
      <input type="checkbox" name="reviewShortfall" className="mt-1" required checked={checked}
        onChange={event => onChange(event.target.checked)} />
      I approve the lower vehicle charge and will review capacity in Dispatch.
    </label>
  </div>;
}

function ShuttleEdit({ job, direction, detail, routes, quotedVehicles }: {
  quotedVehicles?: number;
  job?: BookingJob; direction: Direction; detail: EditDetail; routes: ShuttleRoute[];
}) {
  const [enabled, setEnabled] = useState(!!job && job.status !== "cancelled");
  const [origin, setOrigin] = useState(job?.pickup_location ?? "");
  const [destination, setDestination] = useState(job?.destination ?? "");
  const selectable = routes.filter(route => route.is_active !== false || route.id === job?.route_id);
  const selected = selectable.find(route => job?.route_id ? route.id === job.route_id
    : route.origin.name === origin && route.destination.name === destination);
  const pairs = selectable.map(route => ({ origin: route.origin.name, destination: route.destination.name }));
  if (job?.pickup_location && job.destination) pairs.push({ origin: job.pickup_location, destination: job.destination });
  const origins = [...new Set(pairs.map(pair => pair.origin))].sort();
  const destinations = [...new Set(pairs.filter(pair => pair.origin === origin).map(pair => pair.destination))].sort();
  const prefix = direction + ".";
  const closed = job?.status === "in_transit" || job?.status === "completed";
  const needsDefaultTransfer = !job?.transfer_preference && (!job || job.status === "cancelled" || (!job.route_id && !!selected));
  const editCount = detail.booking.status === "confirmed" && !detail.booking.legacy_booking_id && !job?.dispatch_past;
  const confirmed = job?.status === "cancelled" ? undefined : job?.confirmed_vehicle_count ?? quotedVehicles;
  const counts = [
    ["passengers", copy.en.passengers, job?.requested_passengers ?? detail.booking.passenger_count ?? 1, 1],
    ["suitcases", copy.en.suitcases, job?.requested_large_suitcases ?? detail.booking.large_suitcase_count ?? 0, 0],
    ["smallSuitcases", copy.en.smallSuitcases, job?.requested_small_suitcases ?? 0, 0],
  ] as const;
  return (
    <Section title={direction === "departure" ? "Departure shuttle" : "Return shuttle"}>
      <input type="hidden" name={prefix + "version"} value={job?.updated_at ?? ""} />
      {closed ? <p className="text-sm text-slate-600">This shuttle is {job.status.replaceAll("_", " ")}. Its operational record is protected.</p> : (
        <>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" name={prefix + "enabled"} checked={enabled} onChange={event => setEnabled(event.target.checked)} /> Shuttle required
          </label>
          {enabled && <div className="grid gap-4 sm:grid-cols-2">
            {job?.route_id && <>
              <input type="hidden" name={prefix + "origin"} value={origin} />
              <input type="hidden" name={prefix + "destination"} value={destination} />
            </>}
            <Field label="Origin">
              <select className={input} name={prefix + "origin"} value={origin} disabled={!!job?.route_id}
                required onChange={event => { setOrigin(event.target.value); setDestination(""); }}>
                <option value="">Select a location</option>
                {origins.map(name => <option key={name}>{name}</option>)}
              </select>
            </Field>
            <Field label="Destination">
              <select className={input} name={prefix + "destination"} value={destination} disabled={!!job?.route_id}
                required onChange={event => setDestination(event.target.value)}>
                <option value="">Select a location</option>
                {destinations.map(name => <option key={name}>{name}</option>)}
              </select>
            </Field>
            <DateTimeFields label="Requested pickup" name={prefix + "requested"} className={input} required={!job || !!job.route_id}
              defaultValue={localInputDate(job?.requested_pickup_at)} />
            {editCount && <div>
              <Field label={direction === "departure" ? "Vehicles needed for departure" : "Vehicles needed for return"}>
                <input className={input} type="number" name={prefix + "vehicleCount"} min={1} max={100}
                  step={1} required defaultValue={confirmed ?? 1} aria-describedby={prefix + "vehicleHelp"} />
              </Field>
              <p id={prefix + "vehicleHelp"} className="mt-1.5 text-xs text-slate-600">
                This sets the fare and vehicle count in Dispatch. Check that passengers and luggage fit.
              </p>
            </div>}
            {needsDefaultTransfer && <input type="hidden" name={prefix + "transferPreference"} value="together" />}
            <div className="grid gap-4 sm:col-span-2 sm:grid-cols-3">
              {counts.map(([name, label, count, minimum]) => <Field key={name} label={label}>
                <input className={input} name={prefix + name} type="number" defaultValue={count} min={minimum} max={100} required />
              </Field>)}
            </div>
            <Field label="Flight number (optional)"><input className={input} name={prefix + "flight"} maxLength={20} defaultValue={job?.flight_number ?? ""} /></Field>
            <Field label="Additional notes (optional)"><textarea className={input} name={prefix + "notes"} maxLength={1000} defaultValue={job?.notes ?? ""} /></Field>
          </div>}
        </>
      )}
    </Section>
  );
}

type DiscountOption = Omit<Discount, "active" | "validity_type">;

function ParkingDiscount({ discounts, quote, start, end }: {
  discounts: DiscountOption[] | null; quote?: BookingQuote; start: string; end: string;
}) {
  const original = quote?.discountChoice ?? "auto";
  const [selected, setSelected] = useState(original);
  const first = Date.parse(start + "+08:00");
  const days = Math.ceil((Date.parse(end + "+08:00") - first) / 86400000);
  const valid = Number.isFinite(days) && days > 0;
  const dayAt = (i: number) => new Date(first + 28800000 + i * 86400000).toISOString().slice(0, 10);
  function eligible(tier: DiscountOption) {
    if (!valid || days < tier.min_days || (tier.max_days !== null && days > tier.max_days)) return false;
    if (tier.discount_mode !== "free_every_10" && Number(tier.percentage) <= 0) return false;
    if (!tier.start_date || !tier.end_date) return true;
    if (tier.discount_mode !== "free_every_10") return dayAt(0) <= tier.end_date && dayAt(days - 1) >= tier.start_date;
    const offset = Math.round((Date.parse(tier.start_date) - Date.parse(dayAt(0))) / 86400000);
    const milestone = Math.max(10, Math.ceil((offset + 1) / 10) * 10);
    return milestone <= days && dayAt(milestone - 1) <= tier.end_date;
  }
  if (!discounts || !quote?.parkingGroups?.length) {
    return <p className="self-end text-sm text-slate-600">{!discounts ? "Discounts could not be loaded. Refresh to retry."
      : "A detailed parking quote is required to change discounts."}</p>;
  }
  const savedOnly = original !== "auto" && original !== "none" && !discounts.some(t => t.id === original);
  return <div className="min-w-0">
    <Field label="Parking discount">
      <select name="discountChoice" className={input} value={selected} aria-describedby="discount-help"
        onChange={event => setSelected(event.target.value)}>
        <option value="auto">Automatic (pricing rules)</option>
        <option value="none">No long-stay discount</option>
        {savedOnly && <option value={original}>Keep saved discount (no longer active)</option>}
        {discounts.map(tier => {
          const label = tier.discount_mode === "free_every_10" ? "1 free day per 10 days" : Number(tier.percentage) + "% off";
          const stay = tier.max_days === null ? tier.min_days + "+" : tier.min_days + "–" + tier.max_days;
          const dates = tier.start_date ? " · " + tier.start_date + " to " + tier.end_date : "";
          const unavailable = !eligible(tier);
          return <option key={tier.id} value={tier.id} disabled={unavailable && tier.id !== selected}>
            {label} · {stay} days{dates}{tier.manual_only ? " · Manual" : ""}{unavailable ? " (not eligible)" : ""}
          </option>;
        })}
      </select>
    </Field>
    <p id="discount-help" className="mt-1.5 text-xs text-slate-600">
      {valid && (days + (days === 1 ? " billable day. " : " billable days. "))}
      {selected === "auto" ? "Use the automatic rules for each day." : "Only this booking changes. Scheduled parking rates still apply."}
    </p>
  </div>;
}

export function BookingEditor({ detail, routes, quote, discounts }: {
  detail: EditDetail; routes: ShuttleRoute[]; quote?: BookingQuote; discounts: DiscountOption[] | null;
}) {
  const { booking } = detail;
  const [error, dispatch, pending] = useActionState(saveBooking.bind(null, booking.id, booking.updated_at), "");
  const [formError, setFormError] = useState("");
  const [reviewing, review] = useTransition();
  const [revisedQuote, setRevisedQuote] = useState<BookingQuote | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [approved, setApproved] = useState(false);
  const [start, setStart] = useState(localInputDate(booking.parking_start_at));
  const [end, setEnd] = useState(localInputDate(booking.parking_end_at));
  const [revision, setRevision] = useState(0);
  const [preview, setPreview] = useState<{ key: string; result: Awaited<ReturnType<typeof reviewBookingEdit>> }>();
  const formRef = useRef<HTMLFormElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const staged = useRef<FormData>(null);
  const nextVehicle = useRef(0);
  const [vehicles, setVehicles] = useState(() => detail.vehicles.length
    ? detail.vehicles.map(v => ({ key: v.id, id: v.id, plate: v.registration_number ?? "", model: v.model ?? "" }))
    : [{ key: "initial", id: "", plate: "", model: "" }]);
  const previewKey = revision || vehicles.length !== Math.max(1, detail.vehicles.length) ? revision + ":" + vehicles.length : "";
  const currentPreview = preview?.key === previewKey ? preview.result : undefined;

  useEffect(() => {
    if (!previewKey) return;
    let fresh = true;
    const timeout = setTimeout(async () => {
      if (!formRef.current) return;
      const result = await reviewBookingEdit(booking.id, booking.updated_at, new FormData(formRef.current));
      if (fresh) setPreview({ key: previewKey, result });
    }, 400);
    return () => { fresh = false; clearTimeout(timeout); };
  }, [booking.id, booking.updated_at, previewKey]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || reviewing) return;
    const data = new FormData(event.currentTarget);
    const phones = bookingPhones(data, booking.customer_phone);
    if (phones.error) {
      setFormError(copy.en.errors[phones.error]);
      return;
    }
    setFormError("");
    review(async () => {
      const result = await reviewBookingEdit(booking.id, booking.updated_at, data);
      if (result.error) {
        setFormError(result.error);
        return;
      }
      staged.current = data;
      setRevisedQuote(result.quote ?? null);
      setApproved(false);
      setAccepted(false);
      if (result.quote) data.set("reviewedQuote", JSON.stringify(result.quote));
      dialog.current?.showModal();
    });
  }

  return (
    <>
      <form ref={formRef} method="post" onSubmit={save} onChange={event => {
        setFormError("");
        if (event.target instanceof Element && /^(discountChoice$|type$|start|end|(?:departure|return)\.(?:enabled|origin|destination|requestedDate|requestedTime|vehicleCount|passengers|suitcases|smallSuitcases)$)/.test(event.target.getAttribute("name") ?? "")) {
          setRevision(value => value + 1);
        }
      }}>
        <fieldset disabled={pending || reviewing} className="space-y-4">
          <Section title="Customer details">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Full name"><input name="name" required maxLength={120} defaultValue={booking.customer_name ?? ""} className={input} /></Field>
              <Field label="Email (optional)"><input name="email" type="email" maxLength={254} defaultValue={booking.customer_email ?? ""} className={input} /></Field>
              <BookingPhoneFields input={input} primary={booking.customer_phone ?? ""} secondary={booking.secondary_phone ?? ""} />
            </div>
          </Section>
          <Section title="Parking reservation">
            <div className="grid gap-4 sm:grid-cols-2">
              <DateTimeFields label="Check-in" name="start" className={input} required value={start} onChange={setStart} />
              <DateTimeFields label="Check-out" name="end" className={input} required value={end} onChange={setEnd} />
              <Field label="Parking type"><select name="type" defaultValue={booking.parking_type ?? "covered"} className={input}><option value="covered">Covered</option><option value="uncovered">Uncovered</option></select></Field>
              <ParkingDiscount discounts={discounts} quote={quote} start={start} end={end} />
            </div>
            {vehicles.map((vehicle, index) => (
              <fieldset key={vehicle.key} className="rounded-lg border border-slate-200 p-3">
                <input type="hidden" name="vehicleId" value={vehicle.id} />
                <legend className="px-1 text-sm font-medium">Vehicle {index + 1}</legend>
                <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
                  <Field label="Plate number"><input name="plate" defaultValue={vehicle.plate} required maxLength={20} className={input} /></Field>
                  <Field label="Vehicle model"><input name="model" defaultValue={vehicle.model} maxLength={80} className={input} /></Field>
                  <button type="button" className={secondary} disabled={vehicles.length <= 1} onClick={() => setVehicles(vehicles.filter(item => item.key !== vehicle.key))}>Remove</button>
                </div>
              </fieldset>
            ))}
            <button type="button" className={secondary} disabled={vehicles.length >= 100} onClick={() => {
              setVehicles([...vehicles, { key: "new-" + nextVehicle.current++, id: "", plate: "", model: "" }]);
            }}>Add vehicle</button>
          </Section>
          {(["departure", "return"] as const).map(direction => {
            const job = detail.jobs.find(job => job.job_type === direction);
            if (job?.legacy_review_state === "unverified" || job?.legacy_review_state === "historical") return null;
            return <ShuttleEdit key={direction} direction={direction} job={job} detail={detail} routes={routes}
              quotedVehicles={(direction === "departure" ? quote?.departureShuttle : quote?.returnShuttle)?.quotedVehicles} />;
          })}
          {currentPreview?.quote ? <PriceBreakdown quote={currentPreview.quote} />
            : !previewKey || (currentPreview && !currentPreview.error) ? quote && <PriceBreakdown quote={quote} /> : null}
          {previewKey && !currentPreview && <p role="status" className="text-sm text-slate-600">Checking revised pricing…</p>}
          {currentPreview?.error && !formError && <p role="status" className="text-sm text-red-700">{currentPreview.error}</p>}
          {(formError || error) && <p role="alert" className="text-sm text-red-700">{formError || error}</p>}
          <button className={primary}>{pending ? "Saving..." : reviewing ? "Checking pricing…" : "Review changes"}</button>
        </fieldset>
      </form>
      <dialog ref={dialog} className={dialogStyle} aria-labelledby="save-booking-title">
        <h2 id="save-booking-title" className="font-semibold">Save booking changes?</h2>
        <p className="mt-2 text-sm text-slate-600">{booking.status === "confirmed"
          ? "Parking capacity will be checked again. Shuttle schedule conflicts will be flagged on the booking."
          : "Shuttle schedule conflicts will be flagged on the booking."}</p>
        {revisedQuote && <div className="mt-3 space-y-3">
          <div className="grid gap-3 lg:grid-cols-2">
            {quote && <div className="space-y-2"><h3 className="text-sm font-semibold">Original quote</h3><PriceBreakdown quote={quote} /></div>}
            <div className="space-y-2"><h3 className="text-sm font-semibold">Revised quote</h3><PriceBreakdown quote={revisedQuote} /></div>
          </div>
          <ShortfallReview quote={revisedQuote} checked={accepted} onChange={setAccepted} />
          <label className="flex items-start gap-2 text-sm">
            <input className="mt-1" type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} />
            The customer has approved this revised quote.
          </label>
        </div>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className={secondary} onClick={() => dialog.current?.close()}>Go back</button>
          <button type="button" className={primary} disabled={revisedQuote !== null && (!approved || (!!revisedQuote.capacityReview && !accepted))} onClick={() => {
            const data = staged.current;
            if (approved && revisedQuote) data?.set("discountApproved", "on");
            if (revisedQuote?.capacityReview && accepted) data?.set("reviewShortfall", "on");
            dialog.current?.close();
            if (data) startTransition(() => dispatch(data));
          }}>Save changes</button>
        </div>
      </dialog>
    </>
  );
}

export function BookingOperations({ detail, quote }: { detail: Pick<BookingDetail, "booking" | "jobs">; quote?: BookingQuote }) {
  const booking = detail.booking;
  const [error, action, pending] = useActionState(changeBooking.bind(null, booking.id, booking.updated_at), "");
  const [operation, setOperation] = useState<Operation>("confirm");
  const [balance, setBalance] = useState<string | null>(null);
  const [checkingBalance, refreshBalance] = useTransition();
  const [backdate, setBackdate] = useState(false);
  const [checking, check] = useTransition();
  const [confirmation, setConfirmation] = useState<Awaited<ReturnType<typeof reviewVehicleConfirmation>>>();
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  // The confirmation RPC returns a new quote only when pricing changes.
  const reviewedQuote = confirmation?.quote ?? quote;
  const shuttleJobs = detail.jobs.filter(job => !job.dispatch_past && (!job.legacy_review_state || job.legacy_review_state === "verified")
    && ["draft", "scheduled", "in_transit"].includes(job.status));
  const canReview = booking.status === "draft" || booking.status === "pending_confirmation";
  const operations: Operation[] = canReview ? ["confirm", "reject", "cancel"]
    : booking.status === "confirmed" ? [booking.checked_in_at ? "check_out" : "check_in", "cancel"] : [];
  const attendance = operation === "check_in" || operation === "check_out";
  const needsReason = operation === "reject" || operation === "cancel";
  function reviewConfirmation(data: FormData) {
    check(async () => setConfirmation(await reviewVehicleConfirmation(booking.id, booking.updated_at, data)));
  }
  if (!operations.length) return null;
  return (
    <Section title="Booking actions">
      <div className="flex flex-wrap gap-2">
        {operations.map(item => <button key={item} type="button" className={secondary} onClick={() => {
          setOperation(item);
          setBackdate(false);
          if (item === "check_in" || item === "check_out") {
            setBalance(null);
            refreshBalance(async () => {
              try { setBalance(await checkOutstandingBalance(booking.id)); }
              catch { setBalance(null); }
            });
          }
          setConfirmation(undefined);
          dialog.current?.showModal();
        }}>{operationLabels[item]}</button>)}
      </div>
      <dialog ref={dialog} className={dialogStyle + (operation === "confirm" ? " md:max-w-3xl" : "")} aria-labelledby="booking-operation-title" onCancel={event => {
        if (pending || checking) event.preventDefault();
      }}>
        <form action={action} ref={form} className="space-y-4" key={operation}>
          <h2 id="booking-operation-title" className="font-semibold">{operationLabels[operation]}?</h2>
          <input type="hidden" name="operation" value={operation} />
          <input type="hidden" name="confirmed" value="on" />
          {operation === "confirm" && <p className="text-sm text-slate-600">Confirmation reserves parking spaces. Trips without assignments show as Unassigned in Dispatch.</p>}
          {operation === "confirm" && <div className="space-y-3">
            {shuttleJobs.map(job => <Field key={job.id} label={job.job_type === "departure" ? "Vehicles needed for departure" : "Vehicles needed for return"}>
              <input className={input} name={"vehicles." + job.job_type} type="number" min={1} max={100} step={1} required
                readOnly={checking || pending} onChange={() => setConfirmation(undefined)} />
            </Field>)}
            <p className="text-sm text-slate-600">{shuttleJobs.length
              ? "These counts will be used to calculate the shuttle fare and plan assignments in Dispatch."
              : detail.jobs.length ? "No active shuttle trips need a vehicle count."
              : "Parking only. To add a shuttle, go back and open Edit booking details."}</p>
            <button type="button" className={secondary} disabled={checking || pending || (!!confirmation && !confirmation.error)}
              onClick={() => { if (form.current?.reportValidity()) reviewConfirmation(new FormData(form.current)); }}>
              Review pricing
            </button>
          </div>}
          {operation === "cancel" && <p className="text-sm text-slate-600">Cancellation releases reserved parking and shuttle resources. The booking history is kept.</p>}
          {operation === "confirm" && checking && <p role="status">Reviewing pricing…</p>}
          {operation === "confirm" && confirmation?.error && <p role="alert" className="text-sm text-red-700">{confirmation.error}</p>}
          {operation === "confirm" && confirmation?.singleVehicleWarnings?.map(direction => (
            <p key={direction} role="status" className="text-sm text-amber-800">
              One vehicle can’t carry all the passengers and luggage for the {direction} shuttle. Confirm the arrangement with the customer.
            </p>
          ))}
          {operation === "confirm" && confirmation && !confirmation.error && <div className="space-y-3">
            <p role="status" className="text-sm font-semibold">{confirmation.quote
              ? "The quote has changed. Share the revised pricing with the customer before confirming."
              : quote ? "Pricing reviewed. The total is unchanged at " + formatMyr(quote.total) + "."
              : "No saved quote is available for comparison. Verify the agreed price before confirming."}</p>
            <div className="grid gap-3 md:grid-cols-2">
              {quote && <div className="space-y-2"><h3 className="text-sm font-semibold">Submitted quote</h3><PriceBreakdown quote={quote} /></div>}
              {reviewedQuote && <div className="space-y-2">
                <h3 className="text-sm font-semibold">{confirmation.quote ? "Revised quote" : "Reviewed quote"}</h3>
                <PriceBreakdown quote={reviewedQuote} />
              </div>}
            </div>
            {confirmation.quote && <>
              <input type="hidden" name="approvedQuote" value={JSON.stringify(confirmation.quote)} />
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" name="customerApproved" required className="mt-1" /> The customer approved this revised quote.
              </label>
            </>}
          </div>}
          {attendance && <>
            {checkingBalance ? <p role="status" className="text-sm">Checking payment balance…</p>
              : balance === null ? <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                Balance unavailable. Check the payment records before continuing.</p>
              : /[1-9]/.test(balance) && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                <strong>Outstanding payment of {formatMyr(balance)}</strong>
                <span className="mt-1 block">You can continue. The balance will remain unpaid.</span>
              </p>}
            <fieldset className="space-y-2 text-sm">
              <legend className="font-medium">Actual {operation === "check_in" ? "check-in" : "check-out"} time (MYT)</legend>
              <label className="flex items-center gap-2"><input type="radio" name="timing" value="now"
                checked={!backdate} onChange={() => setBackdate(false)} />Use current time</label>
              <label className="flex items-center gap-2"><input type="radio" name="timing" value="earlier"
                checked={backdate} onChange={() => setBackdate(true)} />Enter an earlier date and time</label>
              {backdate && <Field label="Date and time in Malaysia">
                <input className={input} type="datetime-local" name="actualTime" required />
              </Field>}
              {operation === "check_out" && booking.checked_in_at &&
                <p className="text-slate-600">Actual check-in · {displayDate(booking.checked_in_at)}</p>}
            </fieldset>
          </>}
          {needsReason && <Field label="Reason"><textarea name="reason" required maxLength={500} className={input} /></Field>}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={secondary} disabled={pending || checking} onClick={() => dialog.current?.close()}>Go back</button>
            <button className={primary} disabled={pending || (attendance && checkingBalance) || (operation === "confirm" && (checking || !confirmation || !!confirmation.error))}>
              {pending ? "Saving..." : operationLabels[operation]}
            </button>
          </div>
        </form>
      </dialog>
    </Section>
  );
}
