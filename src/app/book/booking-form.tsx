"use client";

import { useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { Card } from "@/components/ui";
import { copy } from "@/lib/booking/copy";
import { submissionStorageKey } from "@/lib/booking/receipt";
import { maxSpaces, shuttleLocations, type Booking, type Language } from "@/lib/booking/validation";
import { reviewBooking, submitBooking } from "./actions";

type Labels = (typeof copy)[Language];
type Review = { booking: Booking; available: boolean | null };
type ErrorCode = keyof Labels["errors"];

const input = "mt-1.5 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 focus:outline-2 focus:outline-teal-700";
const grid = "grid gap-4 sm:grid-cols-2";
const button = "min-h-11 rounded-lg bg-teal-700 px-5 py-2.5 font-semibold text-white hover:bg-teal-800 disabled:opacity-60";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block text-sm font-medium text-slate-800">{label}{children}</label>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <Card className="space-y-4 p-4 sm:p-6"><h2 className="text-lg font-semibold">{title}</h2>{children}</Card>;
}

function ShuttleFields({ direction, t }: { direction: "departure" | "return"; t: Labels }) {
  const [enabled, setEnabled] = useState(false);
  const [location, setLocation] = useState(shuttleLocations[0]);
  return (
    <Section title={t[direction]}>
      <fieldset>
        <legend className="text-sm font-medium">{t.required}</legend>
        <div className="mt-2 flex gap-5">
          <label className="flex items-center gap-2"><input type="radio" name={direction} value="no" checked={!enabled} onChange={() => setEnabled(false)} />{t.no}</label>
          <label className="flex items-center gap-2"><input type="radio" name={direction} value="yes" checked={enabled} onChange={() => setEnabled(true)} />{t.yes}</label>
        </div>
      </fieldset>
      {enabled && <>
        <div className={grid}>
          <Field label={direction === "departure" ? t.destination : t.pickupLocation}>
            <select className={input} name={direction + "Location"} value={location} onChange={event => setLocation(event.target.value)}>
              {shuttleLocations.map(option => <option key={option}>{option}</option>)}
            </select>
          </Field>
          <Field label={t.pickup}><input className={input} name={direction + "Pickup"} type="datetime-local" required /></Field>
          <Field label={t.passengers}><input className={input} name={direction + "Passengers"} type="number" min="1" max="100" defaultValue="1" required /></Field>
          <Field label={t.suitcases}><input className={input} name={direction + "Suitcases"} type="number" min="0" max="100" defaultValue="0" required /></Field>
        </div>
        {direction === "return" && location !== "ERL Salak Tinggi" &&
          <Field label={t.flight}><input className={input} name="returnFlight" maxLength={12} placeholder="MH 123" /></Field>}
        <Field label={direction === "departure" ? t.luggage : t.notes}>
          <textarea className={input} name={direction + "Notes"} maxLength={500} rows={2} />
        </Field>
      </>}
    </Section>
  );
}

function Summary({ booking, available, t, language }: Review & { t: Labels; language: Language }) {
  const date = new Intl.DateTimeFormat(language === "ms" ? "ms-MY" : "en-MY", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kuala_Lumpur",
  });
  return (
    <div className="space-y-4 text-sm text-slate-700">
      <div className="rounded-lg bg-teal-50 p-3" role="status">
        <p className="font-semibold">{available === null ? t.unknown : available ? t.available : t.full}</p>
        <p className="mt-1">{t.guarantee}</p>
      </div>
      <dl className={grid}>
        <div><dt className="font-semibold">{t.customer}</dt><dd>{booking.name} · {booking.phone}</dd>{booking.email && <dd>{booking.email}</dd>}</div>
        <div><dt className="font-semibold">{t.parking}</dt><dd>{t[booking.type]} · {booking.vehicles.length} {t.spaces.toLowerCase()}</dd><dd>{date.format(new Date(booking.start))} – {date.format(new Date(booking.end))}</dd><dd>{booking.vehicles.map(vehicle => vehicle.plate + " (" + vehicle.model + ")").join(", ")}</dd></div>
        {(["departure", "return"] as const).map(direction => {
          const leg = booking[direction];
          return <div key={direction}><dt className="font-semibold">{t[direction]}</dt>
            {leg ? <><dd>{leg.location} · {date.format(new Date(leg.pickup))}</dd><dd>{leg.passengers} {t.passengers.toLowerCase()} · {leg.suitcases} {t.suitcases.toLowerCase()}</dd>
              {leg.flight && <dd>{leg.flight}</dd>}{leg.notes && <dd className="break-words">{leg.notes}</dd>}</> : <dd>{t.no}</dd>}
          </div>;
        })}
      </dl>
    </div>
  );
}

export function BookingForm() {
  const [language, setLanguage] = useState<Language>("en");
  const [spaces, setSpaces] = useState(1);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<ErrorCode | null>(null);
  const [pending, startTransition] = useTransition();
  const key = useRef("");
  const t = copy[language];

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      if (review) {
        if (!key.current) {
          try { key.current = sessionStorage.getItem(submissionStorageKey) || ""; } catch {}
          if (!key.current) {
            key.current = crypto.randomUUID();
            try { sessionStorage.setItem(submissionStorageKey, key.current); } catch {}
          }
        }
        form.set("submissionKey", key.current);
        form.set("language", language);
        const result = await submitBooking(form);
        if (!result) return;
        if (result.error === "conflict") {
          key.current = "";
          try { sessionStorage.removeItem(submissionStorageKey); } catch {}
        }
        setError(result.error);
      } else {
        const result = await reviewBooking(form);
        if (result.ok) setReview(result);
        else setError(result.error);
      }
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
      <form onSubmit={handleSubmit} onChange={event => {
        if (!(event.target instanceof HTMLInputElement && event.target.name === "accept")) setReview(null);
        setError(null);
      }}>
        <fieldset disabled={pending} className="space-y-4 disabled:opacity-85">
          <div hidden aria-hidden="true"><input name="website" tabIndex={-1} autoComplete="off" /></div>
          <Section title={t.customer}>
            <div className={grid}>
              <Field label={t.name}><input className={input} name="name" autoComplete="name" minLength={2} maxLength={120} required /></Field>
              <Field label={t.phone}><input className={input} name="phone" type="tel" autoComplete="tel" placeholder="+60 12 345 6789" maxLength={30} required /></Field>
              <Field label={t.email}><input className={input} name="email" type="email" autoComplete="email" maxLength={254} /></Field>
            </div>
          </Section>
          <Section title={t.parking}>
            <div className={grid}>
              <Field label={t.start}><input className={input} name="start" type="datetime-local" required /></Field>
              <Field label={t.end}><input className={input} name="end" type="datetime-local" required /></Field>
              <Field label={t.type}><select className={input} name="parkingType"><option value="covered">{t.covered}</option><option value="uncovered">{t.uncovered}</option></select></Field>
              <Field label={t.spaces}><select className={input} name="spaces" value={spaces} onChange={event => setSpaces(Number(event.target.value))}>
                {Array.from({ length: maxSpaces }, (_, i) => i + 1).map(count => <option key={count}>{count}</option>)}
              </select></Field>
            </div>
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
          <ShuttleFields direction="departure" t={t} />
          <ShuttleFields direction="return" t={t} />
          <Section title={t.review}>
            {review ? <>
              <Summary {...review} t={t} language={language} />
              <details className="text-sm"><summary className="cursor-pointer font-medium">{t.terms}</summary><p className="mt-2 text-slate-700">{t.termsText}</p></details>
              <details className="text-sm"><summary className="cursor-pointer font-medium">{t.privacy}</summary><p className="mt-2 text-slate-700">{t.privacyText}</p></details>
              <label className="flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" name="accept" required />{t.accept}</label>
            </> : <p className="text-sm text-slate-600">{t.guarantee}</p>}
            {error && <p role="alert" className="text-sm font-medium text-red-700">{t.errors[error]}</p>}
            <button className={button} type="submit">{pending ? (review ? t.submitting : t.checking) : (review ? t.submit : t.check)}</button>
          </Section>
        </fieldset>
      </form>
    </div>
  );
}
