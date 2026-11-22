"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { Badge, Card } from "@/components/ui";
import { contactLinks, progressLabels, progressNext, tripsInWindow, type DriverJob, type DriverSchedule, type ScheduleView } from "@/lib/driver/model";
import { saveTripUpdate } from "./actions";

const dateTime = new Intl.DateTimeFormat("en-MY", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kuala_Lumpur" });
const primary = "min-h-12 w-full rounded-lg bg-teal-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-60";
const secondary = "min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-60";
const tabs: { key: ScheduleView; label: string }[] = [
  { key: "today", label: "Today" }, { key: "tomorrow", label: "Tomorrow" }, { key: "week", label: "Next 7 days" },
];

const notice = {
  reassigned: { title: "Assignment changed", text: "You are no longer assigned to this trip. Check the refreshed schedule for your next job." },
  cancelled: { title: "Trip cancelled", text: "Dispatch cancelled this trip." },
  unavailable: { title: "Assignment needs review", text: "Contact dispatch to confirm your driver or vehicle assignment before proceeding." },
} as const;

function dateLabel(timestamp: string) {
  return dateTime.format(new Date(timestamp));
}

function TripActions({ job, refresh }: { job: DriverJob; refresh: () => Promise<void> }) {
  const next = progressNext[job.progress];
  const [pending, run] = useTransition();
  const [message, setMessage] = useState<{ error?: string; message?: string }>({});
  const issueForm = useRef<HTMLFormElement>(null);

  function submit(form: FormData) {
    if (pending) return;
    setMessage({});
    run(async () => {
      try {
        const result = await saveTripUpdate(job.assignment_id, form);
        setMessage(result);
        if (result.message && form.get("operation") === "issue") issueForm.current?.reset();
        await refresh();
      } catch {
        setMessage({ error: "The update could not be sent. Refresh and try again." });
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
      }}>{pending ? "Saving update..." : "Mark " + progressLabels[next]}</button>}
      <details className="rounded-lg border border-slate-200 px-3">
        <summary className="cursor-pointer py-3 text-sm font-semibold">Report a problem or delay</summary>
        <form method="post" ref={issueForm} onSubmit={report} className="space-y-3 pb-3">
          <fieldset className="space-y-3" disabled={pending}>
            <label className="block text-sm font-medium">Issue type
              <select name="kind" className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3" required>
                <option value="delay">Delay</option><option value="problem">Problem</option>
              </select>
            </label>
            <label className="block text-sm font-medium">What happened?
              <textarea name="description" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" rows={3} maxLength={1000} required />
            </label>
            <button className={secondary}>Send to dispatch</button>
          </fieldset>
        </form>
      </details>
      {message.error && <p role="alert" className="text-sm text-red-700">{message.error}</p>}
      {message.message && <p role="status" className="text-sm text-teal-800">{message.message}</p>}
    </div>
  );
}

function TripCard({ job, refresh }: { job: DriverJob; refresh: () => Promise<void> }) {
  if (job.state !== "active" && job.state !== "completed") {
    const details = notice[job.state];
    return <Card className="space-y-2 border-amber-200 bg-amber-50 p-4">
      <h2 className="font-semibold text-amber-950">{details.title}</h2>
      <p className="text-sm text-amber-950">{dateLabel(job.scheduled_pickup_at)} MYT</p>
      <p className="text-sm text-amber-950">{details.text}</p>
    </Card>;
  }
  const links = contactLinks(job.customer_phone);
  return (
    <Card className="space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold tabular-nums">{dateLabel(job.scheduled_pickup_at)} MYT</p>
        <Badge tone={job.state === "completed" ? "teal" : "blue"}>{progressLabels[job.progress]}</Badge>
      </div>
      <p className="text-sm text-slate-600">Expected end {dateLabel(job.expected_end_at)} MYT</p>
      {job.overdue && <p className="text-sm font-medium text-amber-900">In progress past the scheduled end.</p>}
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt className="font-semibold">Pickup</dt><dd>{job.pickup_location ?? "—"}</dd></div>
        <div><dt className="font-semibold">Drop-off</dt><dd>{job.destination ?? "—"}</dd></div>
        <div><dt className="font-semibold">Passengers and luggage</dt><dd>{job.passengers ?? "—"} passengers · {job.suitcases ?? "—"} large suitcases</dd></div>
        <div><dt className="font-semibold">Your vehicle</dt><dd>{job.vehicle_name ?? "—"}{job.vehicle_plate && " · " + job.vehicle_plate}</dd></div>
        {job.flight && <div><dt className="font-semibold">Flight</dt><dd>{job.flight}</dd></div>}
        {job.other_drivers.length > 0 && <div><dt className="font-semibold">Other drivers on this trip</dt><dd>{job.other_drivers.join(", ")}</dd></div>}
      </dl>
      <div className="rounded-lg bg-slate-50 p-3">
        <h2 className="text-sm font-semibold">{job.customer_name ?? "Customer"}</h2>
        {job.customer_phone && <p className="text-sm text-slate-600">{job.customer_phone}</p>}
        {links && <div className="mt-2 grid grid-cols-2 gap-2">
          <a href={links.call} className={secondary + " flex items-center justify-center text-teal-800"}>Call</a>
          <a href={links.whatsapp} target="_blank" rel="noreferrer" className={secondary + " flex items-center justify-center text-teal-800"}>WhatsApp</a>
        </div>}
      </div>
      {job.state === "active" && <TripActions job={job} refresh={refresh} />}
    </Card>
  );
}

export function DriverPortal({ initialSchedule, initialDenied }: { initialSchedule: DriverSchedule | null; initialDenied: boolean }) {
  const [schedule, setSchedule] = useState(initialSchedule);
  const [denied, setDenied] = useState(initialDenied);
  const [view, setView] = useState<ScheduleView>("today");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(!initialSchedule && !initialDenied ? "The schedule could not be loaded." : "");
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
        setError("The schedule could not be refreshed.");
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
      <div className="grid grid-cols-3 gap-2" aria-label="Schedule period" role="group">
        {tabs.map(tab => <button type="button" key={tab.key} aria-pressed={view === tab.key}
          onClick={() => setView(tab.key)}
          className="min-h-11 rounded-lg border border-slate-300 px-1 py-2 text-sm font-medium aria-pressed:border-teal-700 aria-pressed:bg-teal-50">{tab.label}</button>)}
      </div>
      <button type="button" className={secondary} disabled={loading} onClick={() => void refresh()}>
        {loading ? "Refreshing..." : "Refresh schedule"}
      </button>
      {denied && <p role="alert" className="text-sm">Driver access is unavailable. <Link className="font-semibold text-teal-800 underline" href="/login">Sign in again</Link> or contact dispatch.</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error} Use Refresh schedule to try again.</p>}
      {schedule && (jobs.length ? <ul className="space-y-3">
        {jobs.map(job => <li key={job.assignment_id}><TripCard job={job} refresh={refresh} /></li>)}
      </ul> : <Card className="p-4"><p className="text-sm text-slate-600">No assigned trips in this view.</p></Card>)}
    </section>
  );
}
