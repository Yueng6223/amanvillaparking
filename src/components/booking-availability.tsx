"use client";

import { useEffect, useRef, useState } from "react";
import { TimeSelect } from "@/components/date-time-fields";
import { parsePreview, type BookingQuote, type ParkingType } from "@/lib/booking/pricing";
import { bookingDayTone, malaysiaDate, monthGridOffset, shiftMonth, type CalendarDay } from "@/lib/parking/calendar";
import { copy } from "@/lib/booking/copy";
import type { Language } from "@/lib/booking/validation";

export const emptyDates = { startDate: "", endDate: "", startTime: "", endTime: "" };
export type ParkingDates = typeof emptyDates;

const colors = {
  low: { cell: "bg-[#E7F5E9] text-[#166534]", dot: "bg-green-600" },
  medium: { cell: "bg-[#FFEDD5] text-[#9A3412]", dot: "bg-orange-500" },
  high: { cell: "bg-[#FEE2E2] text-[#991B1B]", dot: "bg-red-600" },
  closed: { cell: "bg-gray-200 text-gray-600", dot: "bg-slate-500" },
};

const dateControl = "min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-teal-800";

export function BookingCalendar({ dates, change, type, spaces, customer, language = "en", available }: {
  dates: ParkingDates; change: (dates: ParkingDates) => void; type: ParkingType; spaces: number;
  customer: boolean; language?: Language; available?: boolean;
}) {
  const t = copy[language];
  const labels = language === "ms"
    ? { title: "Ketersediaan parkir", prev: "Bulan sebelumnya", next: "Bulan seterusnya", first: "Pilih tarikh masuk anda", last: "Pilih tarikh keluar anda",
      in: "Masuk", out: "Keluar", placeholder: "Pilih tarikh", clear: "Kosongkan tarikh", past: "Tarikh lepas",
      details: "Tarikh dan masa parkir", complete: "Tarikh telah dipilih", duration: "Hari parkir dicaj",
      early: "Sebelum tarikh masuk",
      low: "Masih banyak petak", medium: "Petak terhad", high: "Petak sangat terhad", closed: "Tidak tersedia",
      shortage: "Petak tidak mencukupi untuk bilangan kenderaan yang dipilih.",
      load: "Memuatkan ketersediaan...", error: "Ketersediaan gagal dimuatkan. Cuba muat semula." }
    : { title: "Parking availability", prev: "Previous month", next: "Next month", first: "Select your check-in date", last: "Select your check-out date",
      in: "Check-in", out: "Check-out", placeholder: "Choose a date", clear: "Clear dates", past: "Past date",
      details: "Parking dates and times", complete: "Dates selected", duration: "Billable parking days",
      early: "Before check-in",
      low: "Plenty of spaces", medium: "Limited spaces", high: "Very limited spaces", closed: "Unavailable",
      shortage: "Too few spaces for the selected number of vehicles.",
      load: "Loading availability...", error: "Availability could not be loaded. Refresh to try again." };
  const locale = language === "ms" ? "ms-MY" : "en-MY";
  const [today] = useState(() => malaysiaDate(new Date()));
  const [month, setMonth] = useState(today.slice(0, 7));
  const [target, setTarget] = useState<"startDate" | "endDate" | null>("startDate");
  const calendarHeading = useRef<HTMLHeadingElement>(null);
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  const [calendar, setCalendar] = useState<{ key: string; days: CalendarDay[] | null }>();
  const key = month + type;

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/book/availability?" + new URLSearchParams({ month, type }), { signal: controller.signal })
      .then(async response => {
        const days = response.ok ? await response.json() : null;
        if (!controller.signal.aborted) setCalendar({ key, days });
      })
      .catch(() => { if (!controller.signal.aborted) setCalendar({ key, days: null }); });
    return () => controller.abort();
  }, [key, month, type]);

  const days = calendar?.key === key ? calendar.days : undefined;
  const selectedLowCapacity = days?.some(day => (day.day === dates.startDate || day.day === dates.endDate)
    && (day.closed || day.remaining < spaces));
  const badOrder = Boolean(dates.startDate && dates.endDate && (
    dates.endDate < dates.startDate || (dates.endDate === dates.startDate && dates.startTime && dates.endTime
      && dates.endTime <= dates.startTime)));
  // These date strings already represent MYT calendar days. Compare their date
  // ordinals and count both endpoints, regardless of the selected times.
  const billableDays = dates.startDate && dates.endDate && !badOrder
    ? (Date.parse(dates.endDate) - Date.parse(dates.startDate)) / 86_400_000 + 1 : null;
  const formatter = new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone: "UTC" });
  const fieldDate = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const previous = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);
  const firstMonth = (target === "endDate" && dates.startDate > today ? dates.startDate : today).slice(0, 7);

  function activate(field: "startDate" | "endDate") {
    setTarget(field);
    const selectedDate = field === "endDate" && dates.endDate < dates.startDate ? dates.startDate : dates[field];
    if (selectedDate) setMonth((selectedDate < today ? today : selectedDate).slice(0, 7));
    calendarHeading.current?.focus();
  }

  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <section className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4" aria-label={labels.title}>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h3 ref={calendarHeading} tabIndex={-1} className="rounded text-sm font-semibold focus-visible:outline-2 focus-visible:outline-teal-800">{labels.title}</h3>
          {(dates.startDate || dates.endDate) && <button type="button"
            className="rounded text-xs font-medium text-teal-800 underline underline-offset-2"
            onClick={() => {
              change({ ...dates, startDate: "", endDate: "" });
              setTarget("startDate");
              setMonth(today.slice(0, 7));
            }}>{labels.clear}</button>}
        </div>
        <div aria-live="polite">
          {target && <p className="text-sm font-medium text-teal-900">{target === "startDate" ? labels.first : labels.last}</p>}
        </div>
        <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-sm">
          <button type="button" className="grid size-9 place-items-center rounded-md border border-slate-200 text-xl leading-none enabled:hover:bg-slate-50 disabled:opacity-40" aria-label={labels.prev}
            disabled={!previous || previous < firstMonth} onClick={() => previous && setMonth(previous)}>‹</button>
          <strong aria-live="polite">{new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(month + "-01T00:00:00Z"))}</strong>
          <button type="button" className="grid size-9 place-items-center rounded-md border border-slate-200 text-xl leading-none enabled:hover:bg-slate-50 disabled:opacity-40" aria-label={labels.next} disabled={!next} onClick={() => next && setMonth(next)}>›</button>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-xs">
          {Array.from({ length: 7 }, (_, index) => {
            const day = new Date(Date.UTC(2024, 0, index + 1));
            return <span key={index} className="pb-1 font-medium text-slate-600">{new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(day)}</span>;
          })}
          {days && Array.from({ length: monthGridOffset(month) }, (_, index) => <span key={"offset" + index} />)}
          {days?.map(day => {
            const tone = bookingDayTone(day);
            const short = day.remaining < spaces;
            const past = day.day < today;
            const checkIn = day.day === dates.startDate;
            const checkOut = day.day === dates.endDate;
            const selected = checkIn || checkOut;
            const between = day.day > dates.startDate && day.day < dates.endDate && Boolean(dates.startDate);
            const early = target === "endDate" && day.day < dates.startDate;
            const unavailable = tone === "closed" || (customer && short);
            const disabled = !target || past || early || (customer && unavailable);
            const availability = short && tone !== "closed" ? labels.shortage : labels[tone];
            const endpoint = checkIn && checkOut ? "IN/OUT" : checkIn ? "IN" : "OUT";
            const status = [past ? labels.past : availability, early && !past && labels.early,
              checkIn && labels.in, checkOut && labels.out].filter(Boolean).join(", ");
            const indicator = colors[unavailable ? "closed" : tone].dot;
            const highlight = past ? "bg-transparent text-[#B0B7C3]"
              : selected ? "bg-[#115E59] text-white"
              : between ? "bg-[#CCFBF1] text-[#115E59]"
              : colors[unavailable ? "closed" : tone].cell;
            return <button key={day.day} type="button" disabled={disabled} aria-pressed={selected}
              aria-label={formatter.format(new Date(day.day + "T00:00:00Z")) + ", " + status}
              title={status}
              className={highlight + " relative flex h-10 flex-col items-center justify-center rounded-md px-0.5 text-sm font-semibold leading-none enabled:hover:ring-1 enabled:hover:ring-inset enabled:hover:ring-teal-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-800"}
              onClick={() => {
                if (target === "endDate") {
                  change({ ...dates, endDate: day.day });
                  setTarget(null);
                  detailsHeading.current?.focus();
                } else if (target === "startDate") {
                  change({ ...dates, startDate: day.day });
                  setTarget("endDate");
                }
              }}>
              {Number(day.day.slice(-2))}
              {!past && selected && <span aria-hidden="true" className="mt-0.5 text-[8px] font-bold tracking-tight">{endpoint}</span>}
              {!past && (selected || between) && <span aria-hidden="true"
                className={indicator + " absolute right-0.5 top-0.5 size-1.5 rounded-full ring-1 ring-white"} />}
            </button>;
          })}
        </div>
        {days === undefined && <p role="status" className="text-sm">{labels.load}</p>}
        <ul className="grid grid-cols-2 gap-x-2 gap-y-1 text-xs text-slate-700">{(Object.keys(colors) as (keyof typeof colors)[]).map(tone =>
          <li className="flex items-center gap-1.5" key={tone}>
            <span aria-hidden="true" className={colors[tone].dot + " size-2 shrink-0 rounded-full"} />{labels[tone]}
          </li>)}</ul>
      </section>
      <section className="min-w-0 space-y-4 rounded-xl border border-slate-200 bg-white p-3 sm:p-4" aria-label={labels.details}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 ref={detailsHeading} tabIndex={-1} className="rounded text-sm font-semibold focus-visible:outline-2 focus-visible:outline-teal-800">{labels.details}</h3>
          <span aria-live="polite" className="text-xs font-medium text-teal-800">{!target && labels.complete}</span>
        </div>
        {(["start", "end"] as const).map(name => {
          const field = name === "start" ? "startDate" : "endDate";
          const date = dates[field];
          const fieldLabel = name === "start" ? labels.in : labels.out;
          const dateValue = date ? fieldDate.format(new Date(date + "T00:00:00Z")) : labels.placeholder;
          return <fieldset key={name} className="min-w-0">
            <legend className="mb-1.5 text-sm font-semibold text-slate-800">{fieldLabel}</legend>
            <div className="grid grid-cols-2 items-end gap-2">
              <div className="min-w-0">
                <span className="mb-1 block text-xs text-slate-600">{t.dateLabel}</span>
                <button type="button" aria-label={fieldLabel + " " + t.dateLabel + ", " + dateValue}
                  aria-pressed={target === field} disabled={name === "end" && !dates.startDate}
                  className={dateControl + " text-left aria-pressed:border-teal-700 aria-pressed:bg-teal-50 aria-pressed:ring-1 aria-pressed:ring-teal-700 disabled:cursor-not-allowed " + (date ? "font-medium text-slate-950" : "text-slate-500")}
                  onClick={() => activate(field)}>{dateValue}</button>
                <input type="hidden" name={field} value={date} />
              </div>
              <label className="min-w-0">
                <span className="mb-1 block text-xs text-slate-600">{t.timeLabel}</span>
                <TimeSelect name={name + "Time"} label={fieldLabel + " " + t.timeLabel} className={dateControl} required value={dates[`${name}Time`]}
                  onChange={value => change({ ...dates, [name + "Time"]: value })} placeholder={t.selectTime} />
              </label>
            </div>
          </fieldset>;
        })}
        <dl className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
          <dt className="text-slate-700">{labels.duration}</dt>
          <dd className="font-semibold" aria-live="polite">{billableDays === null ? "—" : new Intl.NumberFormat(locale).format(billableDays)}</dd>
        </dl>
        {days !== undefined && !days?.length && <p role="status" className="text-sm text-red-700">{labels.error}</p>}
        {badOrder && <p role="status" className="text-sm text-red-700">{language === "ms"
          ? "Masa keluar mesti selepas masa masuk." : "Check-out must be after check-in."}</p>}
        {available === false && <p role="status" className="text-sm text-red-700">{t.errors.capacity}</p>}
        {!customer && available !== false && selectedLowCapacity && <p role="status" className="text-sm text-amber-800">
          A selected day has limited capacity. Availability is checked for the exact parking times at Review.
        </p>}
      </section>
    </div>
  );
}

type Preview = { quote: BookingQuote; available: boolean };
export function useBookingPreview(type: ParkingType, dates: ParkingDates, spaces: number,
  departure: string | null, returning: string | null, customer: boolean, enabled = true) {
  const start = dates.startDate + "T" + dates.startTime;
  const end = dates.endDate + "T" + dates.endTime;
  const valid = parsePreview(type, start, end, spaces, departure, returning, customer);
  const key = enabled && valid ? new URLSearchParams({
    type, start, end, spaces: String(spaces), departure: departure ?? "", returning: returning ?? "", customer: String(customer),
  }).toString() : "";
  const [result, setResult] = useState<{ key: string; data?: Preview; error?: "pricing" | "routeFare" | "unavailable" }>();
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const timeout = setTimeout(async () => {
      try {
        const response = await fetch("/api/book/availability?" + key, { signal: controller.signal });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok) setResult({ key, data });
        else setResult({ key, error: data.error === "pricing" || data.error === "routeFare" ? data.error : "unavailable" });
      } catch {
        if (!controller.signal.aborted) setResult({ key, error: "unavailable" });
      }
    }, 250);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [key]);
  return { data: key && result?.key === key ? result.data : undefined,
    error: key && result?.key === key ? result.error : undefined, loading: !!key && result?.key !== key };
}

export function PriceBreakdown({ quote, language = "en" }: { quote: BookingQuote; language?: Language }) {
  const t = copy[language];
  const ms = language === "ms";
  const money = (amount: string) => {
    const [whole, fraction = ""] = amount.split(".");
    return "RM " + new Intl.NumberFormat(ms ? "ms-MY" : "en-MY").format(BigInt(whole)) + "." + fraction.padEnd(2, "0");
  };
  return <section aria-label={ms ? "Ringkasan harga" : "Price breakdown"} className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
    <h3 className="font-semibold">{ms ? "Ringkasan harga" : "Price breakdown"}</h3>
    <dl className="space-y-2">
      <div className="flex justify-between gap-3"><dt>{t[quote.type]} · {quote.spaces} {ms ? "kenderaan" : "vehicle(s)"} · {quote.days} {ms ? "hari dicaj" : "billable day(s)"}
        <span className="block text-slate-600">{money(quote.daily)} / {ms ? "kenderaan / hari" : "vehicle / day"}</span></dt><dd>{money(quote.parking)}</dd></div>
      {quote.discountId && <div className="flex justify-between gap-3"><dt>{ms ? "Diskaun parkir jangka panjang" : "Long-stay discount"}
        {" · "}{quote.minDays}{quote.maxDays ? "–" + quote.maxDays : "+"} {ms ? "hari" : "days"} ({Number(quote.percentage)}%)</dt><dd>−{money(quote.discount)}</dd></div>}
      {quote.departure !== null && <div className="flex justify-between gap-3"><dt>{t.departure}</dt><dd>{money(quote.departure)}</dd></div>}
      {quote.returning !== null && <div className="flex justify-between gap-3"><dt>{t.return}</dt><dd>{money(quote.returning)}</dd></div>}
      <div className="flex justify-between gap-3 border-t border-slate-200 pt-2 font-semibold"><dt>{ms ? "Jumlah perlu dibayar" : "Total payable"}</dt><dd>{money(quote.total)}</dd></div>
    </dl>
  </section>;
}
