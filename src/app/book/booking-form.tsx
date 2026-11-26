"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { BookingCalendar, emptyDates, PriceBreakdown, ShuttlePrice, useBookingPreview, useShuttlePairPreview, useShuttlePreview } from "@/components/booking-availability";
import type { BookingQuote, ParkingType, ShuttleQuote, ShuttleSelection } from "@/lib/booking/pricing";
import { ShuttleTransferFields } from "@/components/shuttle-transfer-fields";
import { demandValues, recommendedTransfer, shuttleDemand, transferCopy, transferLabel, transferSavings,
  type ShuttleDirection, type TransferDraft } from "@/lib/booking/transfers";
import { formatMyr } from "@/lib/payments/money";
import { DateTimeFields } from "@/components/date-time-fields";
import { BookingPhoneFields } from "@/components/booking-phone-fields";
import { Card } from "@/components/ui";
import { copy } from "@/lib/booking/copy";
import { bookingPhones } from "@/lib/booking/phone.mjs";
import { submissionStorageKey } from "@/lib/booking/receipt";
import { departureOrigin, maxSpaces, type Booking, type Language } from "@/lib/booking/validation";
import type { ShuttleRoute } from "@/lib/booking/routes";
import { reviewBooking, submitBooking } from "./actions";

type Labels = (typeof copy)[Language];
type Review = { booking: Booking; quote: BookingQuote };
type ErrorCode = keyof Labels["errors"];
type TransferSelection = { route: ShuttleRoute | undefined; pickup?: string; draft: TransferDraft };
type Suggestion = { unavailable: true } | { unavailable: false; savings: string };

const input = "mt-1.5 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 focus:outline-2 focus:outline-teal-700";
const grid = "grid gap-4 sm:grid-cols-2";
const button = "min-h-11 rounded-lg bg-teal-700 px-5 py-2.5 font-semibold text-white hover:bg-teal-800 disabled:opacity-60";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block text-sm font-medium text-slate-800">{label}{children}</label>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <Card className="space-y-4 p-4 sm:p-6"><h2 className="text-lg font-semibold">{title}</h2>{children}</Card>;
}

function ShuttleFields({ direction, t, language, routes, onSelectionChange, pickup, spaces, price, suggestion }: {
  direction: ShuttleDirection; t: Labels; language: Language; routes: ShuttleRoute[];
  onSelectionChange: (selection: TransferSelection | null) => void; pickup: string;
  spaces: number; price?: ShuttleQuote; suggestion?: Suggestion;
}) {
  const [enabled, setEnabled] = useState(false);
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [manualPickup, setManualPickup] = useState<string>();
  const [draft, setDraft] = useState<TransferDraft>({ preference: null, edits: {} });
  const fixedOrigin = direction === "departure";
  const origins = [...new Map(routes.map(route => [route.origin.id, route.origin])).values()]
    .sort((a, b) => a.name.localeCompare(b.name));
  const destinations = routes.filter(route => fixedOrigin ? route.origin.name === departureOrigin : route.origin.id === origin)
    .sort((a, b) => a.destination.name.localeCompare(b.destination.name));
  const selected = destinations.find(route => route.destination.id === destination);
  const airport = direction === "departure" ? selected?.destination.is_airport : selected?.origin.is_airport;
  const transfer = transferCopy[language];
  function chooseShuttle(value: boolean) {
    setEnabled(value);
    onSelectionChange(value ? { route: selected, draft, pickup: manualPickup } : null);
  }
  function changeTransfer(updated: TransferDraft) {
    setDraft(updated);
    onSelectionChange({ route: selected, draft: updated, pickup: manualPickup });
  }
  return (
    <Section title={t[direction]}>
      <fieldset>
        <legend className="text-sm font-medium">{t.required}</legend>
        <div className="mt-2 flex gap-5">
          <label className="flex items-center gap-2"><input type="radio" name={direction} value="no" checked={!enabled} onChange={() => chooseShuttle(false)} />{t.no}</label>
          <label className="flex items-center gap-2"><input type="radio" name={direction} value="yes" checked={enabled} onChange={() => chooseShuttle(true)} />{t.yes}</label>
        </div>
      </fieldset>
      {enabled && <>
        <div className={grid}>
          <Field label={t.origin}>
            {fixedOrigin ? <input className={input + " read-only:bg-slate-50"} value={departureOrigin} readOnly /> :
              <select className={input} name={direction + "Origin"} value={origin} required onChange={event => {
                setOrigin(event.target.value);
                setDestination("");
                onSelectionChange({ route: undefined, draft, pickup: manualPickup });
              }}>
                <option value="">{t.selectLocation}</option>
                {origins.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
              </select>}
          </Field>
          <Field label={t.destination}>
            <select className={input} name={direction + "Destination"} value={destination} required
              onChange={event => {
                const value = event.target.value;
                setDestination(value);
                onSelectionChange({ route: destinations.find(route => route.destination.id === value), draft, pickup: manualPickup });
              }}>
              <option value="">{t.selectLocation}</option>
              {destinations.map(({ destination }) => <option key={destination.id} value={destination.id}>{destination.name}</option>)}
            </select>
          </Field>
          <DateTimeFields value={manualPickup ?? pickup} onChange={value => {
            setManualPickup(value);
            onSelectionChange({ route: selected, draft, pickup: value });
          }} label={t.pickup} name={direction + "Pickup"} className={input} required
            dateLabel={t.dateLabel} timeLabel={t.timeLabel} timePlaceholder={t.selectTime} />
        </div>
        {!(fixedOrigin ? destinations.length : routes.length) && <p role="status" className="text-sm text-slate-600">{t.noRoutes}</p>}
        <ShuttleTransferFields direction={direction} airport={airport} draft={draft} change={changeTransfer}
          parkingSpaces={spaces} language={language} input={input} prefix={direction} />
        {price && <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
          <p role="status" className="font-medium text-teal-800">{t.shuttleAvailable}</p>
          <ShuttlePrice leg={price} label={t[direction]} language={language} />
        </div>}
        {suggestion && <div className="space-y-2 rounded-lg bg-teal-50 p-3 text-sm text-teal-950">
          <p>{suggestion.unavailable ? transfer[direction].unavailable : <><strong>{transfer.save} {formatMyr(suggestion.savings)}</strong>. {transfer.fewer}</>}</p>
          <button type="button" className="font-semibold underline underline-offset-2"
            onClick={() => changeTransfer({ ...draft, preference: recommendedTransfer(direction) })}>{transfer[direction].switch}</button>
        </div>}
        <Field label={t.flight}><input className={input} name={direction + "Flight"} maxLength={12} placeholder="MH 123" /></Field>
        {(direction === "departure" || !selected || selected.origin.is_airport) && (
          <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
            <h3 className="font-semibold text-slate-900">{t.waitingPolicy}</h3>
            <p>{direction === "departure" ? t.departureWait : t.airportWait}</p>
          </div>
        )}
        <Field label={t.notes}>
          <textarea className={input} name={direction + "Notes"} maxLength={500} rows={2} />
        </Field>
      </>}
    </Section>
  );
}

function priceSelection(selected: TransferSelection | null, spaces: number, defaultPickup: string): ShuttleSelection | null {
  if (!selected) return null;
  return { routeId: selected.draft.preference ? selected.route?.id ?? "" : "",
    pickup: selected.pickup ?? defaultPickup, demand: shuttleDemand(demandValues(selected.draft, spaces)) };
}

function useTransferSuggestion(direction: ShuttleDirection, selected: TransferSelection | null, trip: ShuttleSelection | null,
  otherTrip: ShuttleSelection | null, price: ShuttleQuote | undefined, otherPrice: ShuttleQuote | undefined,
  unavailable: boolean, spaces: number): Suggestion | undefined {
  const alternative = selected && trip && selected.route
    && selected.draft.preference === "together" && (unavailable || (price?.requiredVehicles ?? 0) > 1)
    ? { ...trip, demand: shuttleDemand(demandValues({ ...selected.draft, preference: recommendedTransfer(direction) }, spaces)) }
    : null;
  const single = useShuttlePreview(alternative, !otherTrip);
  const pair = useShuttlePairPreview(direction === "departure" ? alternative : otherTrip,
    direction === "departure" ? otherTrip : alternative, !!otherTrip);
  const alternativePrice = otherTrip ? pair.data?.[direction === "departure" ? "departure" : "returning"] : single.data;
  if (!alternativePrice) return;
  if (unavailable) return { unavailable: true };
  if (!price) return;
  const savings = transferSavings(price, alternativePrice, otherPrice, pair.data?.[direction === "departure" ? "returning" : "departure"]);
  if (savings) return { unavailable: false, savings };
}

function Summary({ booking, t, language, routes }: { booking: Booking; t: Labels; language: Language; routes: ShuttleRoute[] }) {
  const date = new Intl.DateTimeFormat(language === "ms" ? "ms-MY" : "en-MY", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kuala_Lumpur",
  });
  const transfer = transferCopy[language];
  return (
    <div className="space-y-4 text-sm text-slate-700">
      <dl className={grid}>
        <div><dt className="font-semibold">{t.customer}</dt><dd>{booking.name} · {booking.phone}</dd>
          {booking.secondaryPhone && <dd>{t.alternatePhone} · {booking.secondaryPhone}</dd>}{booking.email && <dd>{booking.email}</dd>}</div>
        <div><dt className="font-semibold">{t.parking}</dt><dd>{t[booking.type]} · {booking.vehicles.length} {t.spaces.toLowerCase()}</dd><dd>{date.format(new Date(booking.start))} – {date.format(new Date(booking.end))}</dd><dd>{booking.vehicles.map(vehicle => vehicle.plate + " (" + vehicle.model + ")").join(", ")}</dd></div>
        {(["departure", "return"] as const).map(direction => {
          const leg = booking[direction];
          const route = routes.find(item => item.id === leg?.routeId);
          const airport = direction === "departure" ? route?.destination.is_airport : route?.origin.is_airport;
          const routeText = airport ? transfer[direction] : transfer.otherRoute[direction];
          return <div key={direction}><dt className="font-semibold">{t[direction]}</dt>
            {leg ? <><dd>{leg.origin} → {leg.destination} · {date.format(new Date(leg.pickup))}</dd><dd>{t.estimatedEnd} {date.format(new Date(leg.estimatedEnd))}</dd><dd>{leg.passengers} {transfer.passengers.toLowerCase()} · {leg.suitcases} {transfer.suitcases.toLowerCase()} · {leg.smallSuitcases} {transfer.smallSuitcases.toLowerCase()}</dd>
              {leg.transferPreference && <dd>{transfer.arrangement} · {transferLabel(leg.transferPreference, direction, language)}</dd>}
              {leg.transferPreference === recommendedTransfer(direction) && <dd>{routeText.reminder}</dd>}
              {leg.transferPreference === "together" && <dd>{routeText.togetherDescription}</dd>}
              {leg.flight && <dd>{leg.flight}</dd>}{leg.notes && <dd className="break-words">{leg.notes}</dd>}</> : <dd>{t.no}</dd>}
          </div>;
        })}
      </dl>
    </div>
  );
}

export function BookingForm({ routes }: { routes: ShuttleRoute[] }) {
  const [language, setLanguage] = useState<Language>("en");
  const [spaces, setSpaces] = useState(1);
  const [type, setType] = useState<ParkingType>("covered");
  const [dates, setDates] = useState(emptyDates);
  const [departure, setDeparture] = useState<TransferSelection | null>(null);
  const [returning, setReturning] = useState<TransferSelection | null>(null);
  const outbound = priceSelection(departure, spaces, dates.startDate + "T" + dates.startTime);
  const inbound = priceSelection(returning, spaces, dates.endDate + "T" + dates.endTime);
  const preview = useBookingPreview(type, dates, spaces, outbound, inbound, true);
  const pairPreview = useShuttlePairPreview(outbound, inbound, !preview.requested);
  const departurePreview = useShuttlePreview(outbound, !preview.requested && !inbound);
  const returnPreview = useShuttlePreview(inbound, !preview.requested && !outbound);
  const departurePrice = preview.data?.quote.departureShuttle ?? pairPreview.data?.departure ?? departurePreview.data;
  const returnPrice = preview.data?.quote.returnShuttle ?? pairPreview.data?.returning ?? returnPreview.data;
  const shuttleError = preview.error ?? pairPreview.error ?? departurePreview.error ?? returnPreview.error;
  const loading = preview.loading || pairPreview.loading || departurePreview.loading || returnPreview.loading;
  const departureSuggestion = useTransferSuggestion("departure", departure, outbound, inbound, departurePrice, returnPrice, shuttleError === "shuttleCapacity", spaces);
  const returnSuggestion = useTransferSuggestion("return", returning, inbound, outbound, returnPrice, departurePrice, shuttleError === "shuttleCapacity", spaces);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<ErrorCode | null>(null);
  const [pending, startTransition] = useTransition();
  const key = useRef("");
  const dialog = useRef<HTMLDialogElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const reviewedForm = useRef<FormData>(null);
  const t = copy[language];
  const shuttleLabel = (label: string, selection: ShuttleSelection | null) => {
    const route = routes.find(route => route.id === selection?.routeId);
    return route ? label + " · " + route.origin.name + " → " + route.destination.name : label;
  };
  const shuttleLabels = { departure: shuttleLabel(t.departure, outbound), returning: shuttleLabel(t.return, inbound) };

  useEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    if (review && !modal.open) {
      modal.showModal();
      reviewHeading.current?.focus();
    } else if (!review && modal.open) {
      modal.close();
    }
  }, [review]);

  function handleReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const phones = bookingPhones(form);
    if (phones.error) {
      setError(phones.error);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await reviewBooking(form);
      if (result.ok) {
        reviewedForm.current = form;
        setReview(result);
      } else setError(result.error);
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = reviewedForm.current;
    if (pending || !review || !form) return;
    const consent = new FormData(event.currentTarget);
    if (consent.get("accept") !== "on") return;
    setError(null);
    startTransition(async () => {
      if (!key.current) {
        try { key.current = sessionStorage.getItem(submissionStorageKey) || ""; } catch {}
        if (!key.current) {
          key.current = crypto.randomUUID();
          try { sessionStorage.setItem(submissionStorageKey, key.current); } catch {}
        }
      }
      form.set("accept", "on");
      form.set("submissionKey", key.current);
      form.set("language", language);
      const result = await submitBooking(form, review.quote);
      if (!result) return;
      if (result.error === "quoteChanged") {
        form.delete("accept");
        const updated = await reviewBooking(form);
        if (updated.ok) {
          setReview(updated);
          setError("quoteChanged");
        } else {
          setReview(null);
          setError(updated.error);
        }
        return;
      }
      if (result.error === "conflict") {
        key.current = "";
        try { sessionStorage.removeItem(submissionStorageKey); } catch {}
      }
      if (result.error === "capacity" || result.error === "shuttleCapacity" || result.error === "routeFare" || result.error === "transfer" || result.error === "pricing") setReview(null);
      setError(result.error);
    });
  }

  return (
    <div lang={language} className="mx-auto max-w-5xl px-4 py-7 sm:px-6 sm:py-10">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div><h1 className="text-2xl font-semibold tracking-tight text-slate-950 sm:text-3xl">{t.title}</h1><p className="mt-2 text-sm text-slate-600">{t.timezone}</p></div>
        <div className="flex gap-2">
          <button type="button" lang="en" aria-pressed={language === "en"} onClick={() => setLanguage("en")} className="rounded-lg border px-3 py-2 text-sm aria-pressed:border-teal-700 aria-pressed:bg-teal-50">English</button>
          <button type="button" lang="ms" aria-pressed={language === "ms"} onClick={() => setLanguage("ms")} className="rounded-lg border px-3 py-2 text-sm aria-pressed:border-teal-700 aria-pressed:bg-teal-50">Bahasa Malaysia</button>
        </div>
      </div>
      <form onSubmit={handleReview} onChange={() => setError(null)}>
        <fieldset disabled={pending} className="space-y-4 disabled:opacity-85">
          <div hidden aria-hidden="true"><input name="website" tabIndex={-1} autoComplete="off" /></div>
          <Section title={t.customer}>
            <div className={grid}>
              <Field label={t.name}><input className={input} name="name" autoComplete="name" minLength={2} maxLength={120} required /></Field>
              <Field label={t.email}><input className={input} name="email" type="email" autoComplete="email" maxLength={254} /></Field>
              <BookingPhoneFields input={input} language={language} />
            </div>
          </Section>
          <Section title={t.parking}>
            <div className={grid}>
              <Field label={t.type}><select className={input} name="parkingType" value={type} onChange={event => setType(event.target.value as ParkingType)}><option value="covered">{t.covered}</option><option value="uncovered">{t.uncovered}</option></select></Field>
              <Field label={t.spaces}><select className={input} name="spaces" value={spaces} onChange={event => setSpaces(Number(event.target.value))}>
                {Array.from({ length: maxSpaces }, (_, i) => i + 1).map(count => <option key={count}>{count}</option>)}
              </select></Field>
            </div>
            <BookingCalendar dates={dates} type={type} spaces={spaces} customer language={language} available={preview.data?.available}
              change={value => { setDates(value); setError(null); }} />
            {Array.from({ length: spaces }, (_, i) => (
              <fieldset className="rounded-lg border border-slate-200 px-3 pb-3" key={i}>
                <legend className="px-1 text-sm font-medium">{t.vehicle} {i + 1}</legend>
                <div className={grid}>
                  <Field label={t.plate}><input className={input} name="plate" maxLength={20} placeholder="WXY 1234" required /></Field>
                  <Field label={t.model}><input className={input} name="model" maxLength={80} placeholder="Perodua Myvi" required /></Field>
                </div>
              </fieldset>
            ))}
          </Section>
          <ShuttleFields direction="departure" t={t} language={language} routes={routes} onSelectionChange={setDeparture}
            pickup={dates.startDate + "T" + dates.startTime} spaces={spaces} price={departurePrice} suggestion={departureSuggestion} />
          <ShuttleFields direction="return" t={t} language={language} routes={routes} onSelectionChange={setReturning}
            pickup={dates.endDate + "T" + dates.endTime} spaces={spaces} price={returnPrice} suggestion={returnSuggestion} />
          <Section title={t.review}>
            {!review && error && <p role="alert" className="text-sm font-medium text-red-700">{t.errors[error]}</p>}
            {preview.data?.quote && <PriceBreakdown quote={preview.data.quote} language={language} shuttleLabels={shuttleLabels} detailedShuttles={false} />}
            {!review && loading && <p role="status" className="text-sm">{t.checking}</p>}
            {!review && (preview.data?.quote.departureShuttle || preview.data?.quote.returnShuttle || departurePrice || returnPrice)
              && <p className="text-sm text-slate-700">{t.shuttleAvailability}</p>}
            {!review && shuttleError && <p role="status" className="text-sm text-red-700">{t.errors[shuttleError]}</p>}
            <button className={button} type="submit" disabled={loading || shuttleError === "shuttleCapacity" || shuttleError === "routeFare"}>{pending && !review ? t.checking : t.check}</button>
          </Section>
        </fieldset>
      </form>
      <dialog ref={dialog} aria-labelledby="booking-review-heading"
        className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 shadow-xl backdrop:bg-slate-950/50 sm:p-6"
        onCancel={event => { if (pending) event.preventDefault(); else setError(null); }}
        onClose={() => { setReview(null); reviewedForm.current = null; }}>
        {review && <form onSubmit={handleSubmit} className="space-y-4">
          <h2 ref={reviewHeading} tabIndex={-1} id="booking-review-heading" className="text-xl font-semibold">{t.review}</h2>
          <Summary booking={review.booking} t={t} language={language} routes={routes} />
          <PriceBreakdown quote={review.quote} language={language} shuttleLabels={shuttleLabels} />
          {(review.booking.departure || review.booking.return) && <p className="text-sm text-slate-600">{t.shuttleAvailability}</p>}
          <details className="text-sm"><summary className="cursor-pointer font-medium">{t.terms}</summary><p className="mt-2 text-slate-700">{t.termsText}</p></details>
          <details className="text-sm"><summary className="cursor-pointer font-medium">{t.privacy}</summary><p className="mt-2 text-slate-700">{t.privacyText}</p></details>
          <label className="flex items-start gap-2 text-sm"><input key={JSON.stringify(review.quote)} className="mt-1" type="checkbox" name="accept" required disabled={pending} />{t.accept}</label>
          {error && <p role="alert" className="text-sm font-medium text-red-700">{t.errors[error]}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" disabled={pending}
              className="min-h-11 rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-teal-800 disabled:opacity-60"
              onClick={() => { setError(null); dialog.current?.close(); }}>{t.edit}</button>
            <button className={button} type="submit" disabled={pending}>{pending ? t.submitting : t.submit}</button>
          </div>
          <p className="text-sm text-slate-600">{t.confirmationNotice}</p>
        </form>}
      </dialog>
    </div>
  );
}
