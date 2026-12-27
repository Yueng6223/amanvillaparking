"use client";

import { useEffect, useRef, useState } from "react";
import { RequiredMark } from "./ui";
import { ParkingPlanNotice } from "./parking-plan";
import { TimeSelect } from "@/components/date-time-fields";
import { parsePreview, type BookingQuote, type ParkingType, type ShuttleQuote } from "@/lib/booking/pricing";
import { loadPricePreview, type PricePreviewResult } from "@/lib/booking/price-preview";
import { formatMyr, sumMyr } from "@/lib/payments/money";
import { transferCopy } from "@/lib/booking/transfers";
import { bookingDayTone, malaysiaDate, monthGridOffset, shiftMonth, type CalendarDay } from "@/lib/parking/calendar";
import { copy } from "@/lib/booking/copy";
import { previewParkingDays, type Language } from "@/lib/booking/validation";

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
    : { title: "Parking availability", prev: "Previous month", next: "Next month", first: "Select your parking entry date", last: "Select your parking exit date",
      in: t.start, out: t.end, placeholder: "Choose a date", clear: "Clear dates", past: "Past date",
      details: "Parking dates and times", complete: "Dates selected", duration: "Billable parking days",
      early: "Before parking entry",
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
  const billableDays = previewParkingDays(dates.startDate + "T" + dates.startTime, dates.endDate + "T" + dates.endTime);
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
            // Customers can inspect alternatives on full dates. Review still checks the requested type.
            const disabled = !target || past || early;
            const availability = short && tone !== "closed" ? labels.shortage : labels[tone];
            const endpoint = checkIn && checkOut ? "IN/OUT" : checkIn ? "IN" : "OUT";
            const status = [past ? labels.past : availability, early && !past && labels.early,
              checkIn && labels.in, checkOut && labels.out].filter(Boolean).join(", ");
            const indicator = colors[unavailable ? "closed" : tone].dot;
            const highlight = past ? "bg-transparent text-[#B0B7C3]"
              : customer && unavailable && (selected || between) ? "bg-amber-100 text-amber-950 ring-1 ring-inset ring-amber-500"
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
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] items-end gap-2">
              <div className="min-w-0">
                <span className="mb-1 block text-xs text-slate-600">{t.dateLabel}{customer && <RequiredMark />}</span>
                <button type="button" aria-label={fieldLabel + " " + t.dateLabel + ", " + dateValue
                  + (customer ? language === "ms" ? ", wajib" : ", required" : "")}
                  aria-pressed={target === field} disabled={name === "end" && !dates.startDate}
                  className={dateControl + " text-left aria-pressed:border-teal-700 aria-pressed:bg-teal-50 aria-pressed:ring-1 aria-pressed:ring-teal-700 disabled:cursor-not-allowed " + (date ? "font-medium text-slate-950" : "text-slate-500")}
                  onClick={() => activate(field)}>{dateValue}</button>
                <input type="hidden" name={field} value={date} />
              </div>
              <label className="min-w-0">
                <span className="mb-1 block text-xs text-slate-600">{t.timeLabel}{customer && <RequiredMark />}</span>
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
          ? "Masa keluar mesti selepas masa masuk." : "Parking exit must be after parking entry."}</p>}
        {customer && dates.startDate && dates.endDate && !badOrder &&
          <ParkingPlanNotice key={[dates.startDate, dates.endDate, type, spaces].join("/")}
            first={dates.startDate} last={dates.endDate} type={type} spaces={spaces}
            language={language} available={available} />}
        {!customer && available === false && <p role="status" className="text-sm text-red-700">{t.errors.capacity}</p>}
        {!customer && available !== false && selectedLowCapacity && <p role="status" className="text-sm text-amber-800">
          A selected day has limited capacity. Availability is checked for the exact parking times at Review.
        </p>}
      </section>
    </div>
  );
}

type Preview = { quote: BookingQuote; available: boolean };
export function useBookingPreview(type: ParkingType, dates: ParkingDates, spaces: number) {
  const start = dates.startDate + "T" + dates.startTime;
  const end = dates.endDate + "T" + dates.endTime;
  const valid = parsePreview(type, start, end, spaces, null, null, true);
  const query = new URLSearchParams({ type, start, end, spaces: String(spaces), customer: "true" });
  return usePricePreview<Preview>(valid ? query.toString() : "");
}

function usePricePreview<T>(key: string) {
  const [request, setRequest] = useState({ key });
  if (request.key !== key) setRequest({ key });
  const [result, setResult] = useState<PricePreviewResult<T> & { request: typeof request }>();
  useEffect(() => {
    if (!request.key) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      void loadPricePreview<T>(request.key, controller.signal, result => setResult({ request, ...result }));
    }, 250);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [request]);
  const current = result?.request === request ? result : undefined;
  return { data: current?.data, error: current?.error, loading: !!key && !current, requested: !!key };
}

export function ShuttlePrice({ leg, label, language = "en" }: { leg: ShuttleQuote; label: string; language?: Language }) {
  const t = copy[language];
  const load = transferCopy[language];
  return <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
    <div>
      <p className="font-medium">{label}</p>
      <p className="text-slate-600">{load.passengers} {leg.passengers} · {load.suitcases} {leg.largeSuitcases} · {load.smallSuitcases} {leg.smallSuitcases}</p>
      <p>{leg.quotedVehicles} {language === "ms" ? "kenderaan" : leg.quotedVehicles === 1 ? "vehicle" : "vehicles"} × {formatMyr(leg.farePerVehicle)} {t.vehicleFareUnit}</p>
      {leg.requiredVehicles > leg.quotedVehicles && <p className="font-medium text-amber-900">
        {language === "ms" ? "Kenderaan diperlukan untuk semua penumpang dan bagasi" : "Vehicles needed for all passengers and luggage"} · {leg.requiredVehicles}
      </p>}
    </div>
    <p className="font-semibold">{formatMyr(leg.charge)}</p>
  </div>;
}

export function PriceBreakdown({ quote, language = "en", shuttleLabels, detailedShuttles = true, parkingOnly = false }: {
  quote: BookingQuote; language?: Language; shuttleLabels?: { departure: string; returning: string };
  detailedShuttles?: boolean; parkingOnly?: boolean;
}) {
  const t = copy[language];
  const ms = language === "ms";
  const parkingTotal = parkingOnly || quote.shuttlePricingPending;
  const money = (amount: string) => {
    const [whole, fraction = ""] = amount.split(".");
    return "RM " + new Intl.NumberFormat(ms ? "ms-MY" : "en-MY").format(BigInt(whole)) + "." + fraction.padEnd(2, "0");
  };
  const seasonal = quote.parkingGroups?.some(group => group.promotionId);
  const date = new Intl.DateTimeFormat(ms ? "ms-MY" : "en-MY", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  // Node and browsers can use different space characters around the range separator.
  const dateRange = (first: string, last: string) =>
    date.formatRange(new Date(first + "T00:00:00Z"), new Date(last + "T00:00:00Z")).replace(/\s+/g, " ");
  const savings = quote.parkingSavings ?? "0";
  const savedMoney = !savings.startsWith("-") && /[1-9]/.test(savings);
  return <section aria-label={ms ? "Ringkasan harga" : "Price breakdown"} className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
    <h3 className="font-semibold">{ms ? "Ringkasan harga" : "Price breakdown"}</h3>
    {quote.billingMethod === "rounded_24_hour" && <p className="text-slate-700">{t.parkingBilling}</p>}
    <dl className="space-y-2">
      {quote.parkingGroups && quote.standardParking !== undefined && quote.parkingCharge !== undefined ? <>
        <div className="flex justify-between gap-3"><dt>{t[quote.type]} · {quote.spaces} {ms ? "kenderaan" : "vehicle(s)"} · {quote.days} {ms ? "hari dicaj" : "billable day(s)"}
          <span className="block text-slate-600">{ms ? "Kadar biasa" : "Standard rate"} · {money(quote.daily)} / {ms ? "kenderaan / 24 jam" : "vehicle / 24 hours"}</span>
        </dt><dd className="shrink-0">{money(quote.standardParking)}</dd></div>
        {seasonal && quote.parkingGroups.map(group => <div key={group.startsAt} className="flex justify-between gap-3 border-l-2 border-teal-200 pl-2">
          <dt>{group.promotion ?? (ms ? "Kadar biasa" : "Standard rate")}
            <span className="block text-slate-600">{dateRange(group.firstDate, group.lastDate)} · {group.days} {ms ? "hari" : "day(s)"} × {money(group.rate)}
              {quote.spaces > 1 && " × " + quote.spaces}</span>
            {group.promotionStart && group.promotionEnd && <span className="block text-xs text-slate-600">
              {ms ? "Tempoh promosi" : "Promotion dates"} · {dateRange(group.promotionStart, group.promotionEnd)}
            </span>}
          </dt><dd className="shrink-0">{money(group.subtotal)}</dd>
        </div>)}
        {seasonal && quote.scheduledAdjustment && /[1-9]/.test(quote.scheduledAdjustment) && <div className="flex justify-between gap-3">
          <dt>{ms ? "Pelarasan kadar parkir" : "Scheduled rate adjustment"}</dt>
          <dd>{quote.scheduledAdjustment.startsWith("-") ? "−" : "+"}{money(quote.scheduledAdjustment.replace(/^-/, ""))}</dd>
        </div>}
        {seasonal && <div className="flex justify-between gap-3"><dt>{ms ? "Subjumlah parkir" : "Parking subtotal"}</dt><dd>{money(quote.parking)}</dd></div>}
        {quote.parkingGroups.filter(group => group.discountId && /[1-9]/.test(group.discount)).map(group =>
          <div key={group.startsAt} className="flex justify-between gap-3">
            <dt>{ms ? "Diskaun parkir jangka panjang" : "Long-stay discount"} · {group.freeDays !== undefined
                ? (ms ? group.freeDays + " hari percuma setiap petak (1 bagi setiap 10 hari)"
                  : group.freeDays + (group.freeDays === 1 ? " free day" : " free days") + " per space (1 per 10 days)")
                : Number(group.percentage) + "%"}
              <span className="block text-slate-600">{dateRange(group.firstDate, group.lastDate)} · {group.minDays}{group.maxDays ? "–" + group.maxDays : "+"} {ms ? "hari" : "days"}
                {group.discountStart && group.discountEnd && " · " + (ms ? "Sah " : "Valid ") + dateRange(group.discountStart, group.discountEnd)}</span>
            </dt><dd className="shrink-0">−{money(group.discount)}</dd>
          </div>)}
        <div className="flex justify-between gap-3 font-medium"><dt>{ms ? "Caj parkir" : "Parking charge"}</dt><dd>{money(quote.parkingCharge)}</dd></div>
      </> : <>
        <div className="flex justify-between gap-3"><dt>{t[quote.type]} · {quote.spaces} {ms ? "kenderaan" : "vehicle(s)"} · {quote.days} {ms ? "hari dicaj" : "billable day(s)"}
          <span className="block text-slate-600">{money(quote.daily)} / {ms ? "kenderaan / hari" : "vehicle / day"}</span></dt><dd>{money(quote.parking)}</dd></div>
        {quote.discountId && <div className="flex justify-between gap-3"><dt>{ms ? "Diskaun parkir jangka panjang" : "Long-stay discount"}
        {" · "}{quote.minDays}{quote.maxDays ? "–" + quote.maxDays : "+"} {ms ? "hari" : "days"} ({Number(quote.percentage)}%)</dt><dd>−{money(quote.discount)}</dd></div>}
      </>}
      {!parkingTotal && ([
        [shuttleLabels?.departure ?? t.departure, quote.departure, quote.departureShuttle],
        [shuttleLabels?.returning ?? t.return, quote.returning, quote.returnShuttle],
      ] as const).map(([label, charge, leg]) => charge != null && <div key={label} className={leg && detailedShuttles ? "" : "flex justify-between gap-3"}>
        <dt className={leg && detailedShuttles ? "sr-only" : undefined}>{label}
          {!leg && <span className="block text-slate-600">{t.legacyShuttleFare}</span>}</dt>
        <dd>{leg && detailedShuttles ? <ShuttlePrice leg={leg} label={label} language={language} /> : money(charge)}</dd>
      </div>)}
      {!parkingTotal && quote.departure != null && quote.returning != null && <div className="flex justify-between gap-3">
        <dt>{ms ? "Jumlah caj ulang-alik" : "Total shuttle charges"}</dt>
        <dd>{money(sumMyr([quote.departure, quote.returning]))}</dd>
      </div>}
      <div className="flex justify-between gap-3 border-t border-slate-200 pt-2 font-semibold"><dt>{parkingTotal ? (ms ? "Jumlah parkir" : "Parking total") : (ms ? "Jumlah perlu dibayar" : "Total payable")}</dt><dd>{money(quote.total)}</dd></div>
    </dl>
    {savedMoney && <p className="font-medium text-teal-800">{ms ? "Anda jimat " + money(savings) + " untuk parkir." : "You saved " + money(savings) + " on parking."}</p>}
    {quote.shuttlePricingPending && <p className="text-slate-700">{t.shuttlePricingPending}</p>}
    {!quote.capacityReview && !parkingTotal && (quote.departureShuttle || quote.returnShuttle) && <p className="text-slate-700">{t.shuttlePricing}</p>}
  </section>;
}
