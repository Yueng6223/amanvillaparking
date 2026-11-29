"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { Badge, Card } from "@/components/ui";
import { driverCopy, type DriverLanguage } from "@/lib/driver/copy";
import { contactLinks, progressNext, tripsInWindow, type DriverJob, type DriverSchedule, type ScheduleView } from "@/lib/driver/model";
import { transferCopy, transferLabel } from "@/lib/booking/transfers";
import { saveTripUpdate } from "./actions";

const timeZone = "Asia/Kuala_Lumpur";
const dates = {
  en: new Intl.DateTimeFormat("en-MY", { dateStyle: "medium", timeZone }),
  ms: new Intl.DateTimeFormat("ms-MY", { dateStyle: "medium", timeZone }),
};
const time = new Intl.DateTimeFormat("en-MY", { hour: "numeric", minute: "2-digit", hour12: true, timeZone });
const primary = "min-h-12 w-full rounded-lg bg-teal-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-60";
const secondary = "min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-60";
const tabs = ["today", "tomorrow", "week"] as const;

function dateTimeLabel(timestamp: string, language: DriverLanguage) {
  const date = new Date(timestamp);
  return dates[language].format(date) + ", " + time.format(date).toUpperCase();
}

function TripActions({ job, refresh, language }: { job: DriverJob; refresh: () => Promise<void>; language: DriverLanguage }) {
  const t = driverCopy[language];
  const next = progressNext[job.progress];
  const [pending, run] = useTransition();
  const [message, setMessage] = useState<{ error?: string; message?: string }>({});
  const issueForm = useRef<HTMLFormElement>(null);

  function submit(form: FormData) {
    if (pending) return;
    setMessage({});
    form.set("language", language);
    run(async () => {
      try {
        const result = await saveTripUpdate(job.assignment_id, form);
        setMessage(result);
        if (result.message && form.get("operation") === "issue") issueForm.current?.reset();
        await refresh();
      } catch {
        setMessage({ error: t.sendError });
      }
    });
  }

  function report(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    form.set("operation", "issue");
    submit(form);
  }

  return (
    <div className="space-y-3 border-t border-slate-200 pt-4">
      {next && <button type="button" className={primary} disabled={pending} onClick={() => {
        const form = new FormData();
        form.set("operation", "progress");
        form.set("progress", next);
        submit(form);
      }}>{pending ? t.saving : next === "on_the_way" ? t.startTrip : t.endTrip}</button>}
      <details className="rounded-lg border border-slate-200 px-3">
        <summary className="cursor-pointer py-3 text-sm font-semibold">{t.report}</summary>
        <form method="post" ref={issueForm} onSubmit={report} className="space-y-3 pb-3">
          <fieldset className="space-y-3" disabled={pending}>
            <label className="block text-sm font-medium">{t.issueType}
              <select name="kind" className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3" required>
                <option value="delay">{t.delay}</option><option value="problem">{t.problem}</option>
              </select>
            </label>
            <label className="block text-sm font-medium">{t.description}
              <textarea name="description" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" rows={3} maxLength={1000} required />
            </label>
            <button className={secondary}>{t.send}</button>
          </fieldset>
        </form>
      </details>
      {message.error && <p role="alert" className="text-sm text-red-700">{message.error}</p>}
      {message.message && <p role="status" className="text-sm text-teal-800">{message.message}</p>}
    </div>
  );
}

function TripCard({ job, refresh, language }: { job: DriverJob; refresh: () => Promise<void>; language: DriverLanguage }) {
  const t = driverCopy[language];
  if (job.state !== "active" && job.state !== "completed") {
    const details = t.notice[job.state];
    return <Card className="space-y-2 border-amber-200 bg-amber-50 p-4">
      <h2 className="font-semibold text-amber-950">{details.title}</h2>
      <p className="text-sm text-amber-950">{dateTimeLabel(job.scheduled_pickup_at, language)}</p>
      <p className="text-sm text-amber-950">{details.text}</p>
    </Card>;
  }
  return (
    <Card className="space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold tabular-nums">{dateTimeLabel(job.scheduled_pickup_at, language)}</p>
        <Badge tone={job.state === "completed" ? "teal" : "blue"}>{t.progress[job.progress]}</Badge>
      </div>
      <p className="text-sm text-slate-600">{t.end} {dateTimeLabel(job.expected_end_at, language)}</p>
      {job.booking_reference && <p className="text-sm text-slate-600">{t.bookingReference} <span className="font-medium tabular-nums">{job.booking_reference}</span></p>}
      {job.overdue && <p className="text-sm font-medium text-amber-900">{t.overdue}</p>}
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt className="font-semibold">{t.pickup}</dt><dd>{job.pickup_location ?? "—"}</dd></div>
        <div><dt className="font-semibold">{t.destination}</dt><dd>{job.destination ?? "—"}</dd></div>
        <div><dt className="font-semibold">{t.load}</dt><dd>{job.passengers ?? "—"} {t.passengers} · {job.suitcases ?? "—"} {t.suitcases} · {job.small_suitcases ?? 0} {t.smallSuitcases}</dd></div>
        <div><dt className="font-semibold">{transferCopy[language].arrangement}</dt>
          <dd>{transferLabel(job.transfer_preference, job.transfer_preference === "car_collection_first" ? "return" : job.direction ?? "departure", language)}</dd></div>
        {job.quoted_vehicle_count != null && <div>
          <dt className="font-semibold">{language === "ms" ? "Kenderaan dalam sebut harga" : "Vehicles in the quote"}</dt>
          <dd>{job.quoted_vehicle_count}</dd>
        </div>}
        <div><dt className="font-semibold">{t.vehicle}</dt><dd>{job.vehicle_name ?? "—"}{job.vehicle_plate && " · " + job.vehicle_plate}</dd></div>
        {job.flight && <div><dt className="font-semibold">{t.flight}</dt><dd>{job.flight}</dd></div>}
        {job.other_drivers.length > 0 && <div><dt className="font-semibold">{t.otherDrivers}</dt><dd>{job.other_drivers.join(", ")}</dd></div>}
      </dl>
      <div className="rounded-lg bg-slate-50 p-3">
        <h2 className="text-sm font-semibold">{job.customer_name ?? t.customer}</h2>
        {([["primaryPhone", job.customer_phone], ["secondaryPhone", job.customer_secondary_phone]] as const).map(([kind, phone]) => {
          if (!phone) return null;
          const links = contactLinks(phone);
          return <div key={kind} className="mt-2">
            <p className="text-sm text-slate-600">{t[kind]} · {phone}</p>
            {links && <div className="mt-2 grid grid-cols-2 gap-2">
              <a href={links.call} aria-label={t.call + " · " + t[kind]} className={secondary + " flex items-center justify-center text-teal-800"}>{t.call}</a>
              <a href={links.whatsapp} aria-label={"WhatsApp · " + t[kind]} target="_blank" rel="noreferrer" className={secondary + " flex items-center justify-center text-teal-800"}>WhatsApp</a>
            </div>}
          </div>;
        })}
      </div>
      {job.state === "active" && <TripActions job={job} refresh={refresh} language={language} />}
    </Card>
  );
}

export function DriverPortal({ initialSchedule, initialDenied, language }: { initialSchedule: DriverSchedule | null; initialDenied: boolean; language: DriverLanguage }) {
  const t = driverCopy[language];
  const [schedule, setSchedule] = useState(initialSchedule);
  const [denied, setDenied] = useState(initialDenied);
  const [view, setView] = useState<ScheduleView>("today");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<"scheduleError" | "refreshError" | "">(!initialSchedule && !initialDenied ? "scheduleError" : "");
  const inFlight = useRef<AbortController>(null);

  const refresh = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setLoading(true);
    try {
      const response = await fetch("/api/driver/jobs", { cache: "no-store", signal: controller.signal });
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        setSchedule(null);
        setDenied(true);
        setError("");
        return;
      }
      if (!response.ok) throw new Error("Schedule unavailable");
      const data = await response.json() as DriverSchedule;
      if (controller.signal.aborted) return;
      setSchedule(data);
      setDenied(false);
      setError("");
    } catch {
      if (!controller.signal.aborted) {
        setSchedule(null);
        setError("refreshError");
      }
    } finally {
      if (inFlight.current === controller) {
        setLoading(false);
        inFlight.current = null;
      }
    }
  }, []);

  useEffect(() => {
    if (denied) return;
    function updateWhenVisible() {
      if (document.visibilityState === "visible") void refresh();
    }
    const timer = window.setInterval(updateWhenVisible, 30000);
    window.addEventListener("focus", updateWhenVisible);
    document.addEventListener("visibilitychange", updateWhenVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", updateWhenVisible);
      document.removeEventListener("visibilitychange", updateWhenVisible);
      const controller = inFlight.current;
      inFlight.current = null;
      controller?.abort();
    };
  }, [denied, refresh]);

  const jobs = schedule ? tripsInWindow(schedule, view) : [];
  return (
    <section className="space-y-4" aria-busy={loading}>
      <div className="grid grid-cols-3 gap-2" aria-label={t.schedulePeriod} role="group">
        {tabs.map(tab => <button type="button" key={tab} aria-pressed={view === tab}
          onClick={() => setView(tab)}
          className="min-h-11 rounded-lg border border-slate-300 px-1 py-2 text-sm font-medium aria-pressed:border-teal-700 aria-pressed:bg-teal-50">{t.tabs[tab]}</button>)}
      </div>
      <button type="button" className={secondary + " inline-flex size-11 items-center justify-center"} disabled={loading}
        aria-label={loading ? t.refreshing : t.refresh} title={t.refresh} onClick={() => void refresh()}>
        <span aria-hidden="true" className={"text-2xl leading-none " + (loading ? "motion-safe:animate-spin motion-safe:[animation-direction:reverse]" : "")}>↺</span>
      </button>
      {denied && <p role="alert" className="text-sm">{t.denied} <Link className="font-semibold text-teal-800 underline" href="/login">{t.signInAgain}</Link> {t.contactDispatch}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{t[error]} {t.retry}</p>}
      {schedule && (jobs.length ? <ul className="space-y-3">
        {jobs.map(job => <li key={job.assignment_id}><TripCard job={job} refresh={refresh} language={language} /></li>)}
      </ul> : <Card className="p-4"><p className="text-sm text-slate-600">{t.empty}</p></Card>)}
    </section>
  );
}
