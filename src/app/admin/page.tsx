import Link from "next/link";
import { Card, CardHeader, PageHeader, Table } from "@/components/ui";
import { Suspense } from "react";
import { DispatchEditor } from "@/app/admin/dispatch/editor";
import { isUuid } from "@/lib/admin-bookings/input";
import { displayDate, parkingLabels } from "@/lib/admin-bookings/model";
import { requirePageRole } from "@/lib/auth/authorize";
import type { DispatchJob } from "@/lib/dispatch/model";
import { dayLabel, isCalendarDate, malaysiaDate } from "@/lib/parking/calendar";
import { addDays, datePresets, driverWindow, operationsDates, type DatePreset } from "@/lib/operations/dates";
import type { OperationsDashboard } from "@/lib/operations/model";
import type { Outstanding } from "@/lib/payments/model";
import { formatMyr } from "@/lib/payments/money";
import { DailyOperations, DriverTimeline, HighDemand, WeeklyPlanner, dispatchLink } from "./operations/planner";

type Query = Record<string, string | string[] | undefined>;
const input = "mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm";
const button = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-50";

function read(query: Query, key: string) {
  return typeof query[key] === "string" ? query[key].trim().slice(0, 100) : "";
}

function date(query: Query, key: string) {
  const value = read(query, key);
  return isCalendarDate(value) ? value : undefined;
}

function Metric({ label, value, detail }: { label: string; value: number | string; detail?: string }) {
  return <Card className="p-4">
    <p className="text-sm text-slate-600">{label}</p>
    <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
    {detail && <p className="mt-1 text-xs text-slate-600">{detail}</p>}
  </Card>;
}

function DashboardMetrics({ data, day, interval, range }: {
  data: OperationsDashboard; day: string; interval: ReturnType<typeof driverWindow>; range: string;
}) {
  const { kpis, parking } = data;
  return (
    <>
      <section aria-labelledby="live-kpis" className="space-y-2">
        <h2 id="live-kpis" className="font-semibold">Live parking and today’s movements</h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <Metric label="Occupied spaces now" value={kpis.occupied} />
          {parking.map(item => (
            <Metric key={item.parking_type} label={parkingLabels[item.parking_type] + " spaces available now"}
              value={item.available ?? "—"} detail={item.capacity === null ? "Capacity is not configured" : item.occupied + " occupied / " + item.capacity + " total"} />
          ))}
          <Metric label="Today’s confirmed check-ins" value={kpis.check_ins} />
          <Metric label="Today’s confirmed check-outs" value={kpis.check_outs} />
        </div>
      </section>
      <section aria-labelledby="dispatch-kpis" className="space-y-2">
        <div><h2 id="dispatch-kpis" className="font-semibold">Dispatch in selected range</h2><p className="text-sm text-slate-600">{range}</p></div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Metric label="Unassigned shuttle jobs" value={kpis.unassigned} />
          <Metric label="Partially staffed shuttle jobs" value={kpis.partial} />
          <Metric label="Jobs with driver or vehicle conflicts" value={kpis.conflicts} />
          <Metric label="Drivers available for selected interval" value={kpis.available_drivers ?? "—"}
            detail={interval ? day + " · " + interval.start + "–" + interval.end + (interval.overnight ? " next day" : "") + " MYT · " + kpis.active_drivers + " active drivers" : "Choose an interval below"} />
        </div>
      </section>
    </>
  );
}

function Attention({ data, from, to }: { data: OperationsDashboard; from: string; to: string }) {
  const { kpis } = data;
  const rows = [
    { label: "Pending booking requests", value: kpis.pending_bookings, href: "/admin/bookings?status=pending_confirmation" },
    { label: "Pending payment verification", value: kpis.pending_payments, href: "/admin/payments?status=unverified" },
    { label: "Unassigned jobs in range", value: kpis.unassigned, href: dispatchLink(from, to, { filter: "unassigned" }) },
    { label: "Partially staffed jobs in range", value: kpis.partial, href: dispatchLink(from, to, { filter: "partial" }) },
    { label: "Driver or vehicle conflicts in range", value: kpis.conflicts, href: dispatchLink(from, to, { filter: "conflicts" }) },
  ];
  return <Card className="space-y-3 p-4 sm:p-5">
    <h2 className="font-semibold">Attention Required</h2>
    <ul className="divide-y text-sm">
      {rows.map(row => <li key={row.label} className="flex items-center justify-between gap-3 py-2">
        <Link href={row.href} className="font-medium text-teal-800 underline">{row.label}</Link>
        <span className={"rounded-full px-2 py-1 tabular-nums " + (row.value ? "bg-amber-100 text-amber-950" : "bg-slate-100 text-slate-700")}>{row.value}</span>
      </li>)}
    </ul>
    {rows.every(row => row.value === 0) && <p className="text-sm text-slate-600">Nothing needs attention in these queues.</p>}
  </Card>;
}

function OutstandingBalances({ data }: { data: Outstanding | null }) {
  return <Card>
    <CardHeader title="Outstanding balances" description="Bookings with a total set and a positive balance after verified transactions." />
    {data ? <>
      <div className="px-5 py-4">
        <p className="text-2xl font-semibold tabular-nums">{formatMyr(data.total)}</p>
        <p className="text-sm text-slate-600">{data.count} {data.count === 1 ? "booking" : "bookings"} with a balance due</p>
      </div>
      {data.records.length > 0 && <Table headers={["Booking", "Customer", "Balance due"]} rows={data.records.map(row => [
        <Link key={row.id} href={"/admin/bookings/" + row.id} className="font-semibold text-teal-800 underline">{row.reference ?? "View booking"}</Link>,
        row.customer ?? "—", formatMyr(row.balance),
      ])} />}
    </> : <p className="p-5 text-sm" role="alert">Outstanding balances could not be loaded.</p>}
  </Card>;
}

async function OperationsPage({ searchParams }: { searchParams: Promise<Query> }) {
  const client = await requirePageRole("admin");
  const query = await searchParams;
  const today = malaysiaDate(new Date());
  const key = read(query, "period");
  const preset = Object.hasOwn(datePresets, key) ? key as DatePreset : "today";
  const { from, to, week, day } = operationsDates(today, preset, {
    from: date(query, "from"), to: date(query, "to"), day: date(query, "day"), week: date(query, "week"),
  });
  const intervalStart = read(query, "driverStart");
  const intervalEnd = read(query, "driverEnd");
  const interval = driverWindow(intervalStart, intervalEnd);
  const rangeInvalid = from > to;
  const jobInput = read(query, "job");
  const jobId = isUuid(jobInput) ? jobInput : null;
  const [report, balances, jobRecord] = await Promise.all([
    rangeInvalid ? null : client.rpc("admin_operations_dashboard", {
      p_from: from, p_to: to, p_week: week, p_day: day, p_driver_start: interval?.start ?? null, p_driver_end: interval?.end ?? null,
    }),
    client.rpc("admin_outstanding_balances"),
    jobId ? client.rpc("admin_dispatch_job", { p_job: jobId }) : null,
  ]);
  const data = report?.error ? null : report?.data as OperationsDashboard | null | undefined;
  const outstanding = balances.error ? null : balances.data as Outstanding | null;
  const job = jobRecord?.error ? null : jobRecord?.data as DispatchJob | null | undefined;
  const previous = addDays(week, -7);
  const next = addDays(week, 7);
  const range = dayLabel(from) + (to === from ? "" : " to " + dayLabel(to));
  const state = { period: preset, from, to, week, day, driverStart: intervalStart, driverEnd: intervalEnd };

  function href(overrides: Record<string, string>) {
    const params = new URLSearchParams({ ...state, ...overrides });
    for (const [name, text] of [...params]) if (!text) params.delete(name);
    return "/admin?" + params.toString();
  }

  return (
    <>
      <PageHeader title="Operations dashboard" description="AmanVilla Parking · Malaysia time"
        action={<nav aria-label="Operations shortcuts" className="flex flex-wrap gap-2">
          <Link href="/admin/bookings/new" className="rounded-lg bg-teal-700 px-3 py-2 text-sm font-semibold text-white">New booking</Link>
          <Link href="/admin/bookings" className={button}>Bookings</Link>
          <Link href={rangeInvalid ? "/admin/dispatch" : dispatchLink(from, to)} className={button}>Dispatch board</Link>
        </nav>} />
      <div className="space-y-5">
        <Card className="space-y-4 p-4 sm:p-5">
          <nav aria-label="Date presets" className="flex flex-wrap gap-2">
            {Object.entries(datePresets).filter(([key]) => key !== "custom").map(([period, label]) => (
              <Link key={period} href={href({ period, from: "", to: "", week: "", day: "" })} prefetch={false}
                aria-current={preset === period ? "page" : undefined}
                className={button + (preset === period ? " border-teal-700 bg-teal-50 text-teal-900" : "")}>{label}</Link>
            ))}
          </nav>
          <form action="/admin" method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input type="hidden" name="period" value="custom" />
            {interval && <><input type="hidden" name="driverStart" value={interval.start} /><input type="hidden" name="driverEnd" value={interval.end} /></>}
            <label className="text-sm font-medium">From<input type="date" name="from" className={input} defaultValue={from} required /></label>
            <label className="text-sm font-medium">Through<input type="date" name="to" className={input} defaultValue={to} required /></label>
            <div className="flex items-end"><button className={button}>Apply custom range</button></div>
          </form>
        </Card>

        {rangeInvalid ? <p role="alert" className="rounded-lg bg-red-50 p-4 text-red-900">Choose an end date on or after the start date.</p>
        : !data ? <Card className="space-y-2 p-4"><p role="alert">Operations data could not be loaded.</p><Link className="text-sm text-teal-800 underline" href={href({})}>Retry</Link></Card>
        : <>
          <DashboardMetrics data={data} day={day} interval={interval} range={range} />
          <div className="grid gap-4 xl:grid-cols-2"><Attention data={data} from={from} to={to} /><HighDemand rows={data.high_demand} /></div>

          <Card className="space-y-3 p-4 sm:p-5">
            <div><h2 className="font-semibold">Driver availability window</h2>
              <p className="text-sm text-slate-600">Checked for {dayLabel(day)} and applied to each planner day. An earlier end time continues into the next day.</p></div>
            <form action="/admin" method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {Object.entries({ period: preset, from, to, week, day }).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
              <label className="text-sm font-medium">Window start (MYT)<input type="time" name="driverStart" className={input} defaultValue={intervalStart} required /></label>
              <label className="text-sm font-medium">Window end (MYT)<input type="time" name="driverEnd" className={input} defaultValue={intervalEnd} required /></label>
              <div className="flex flex-wrap items-end gap-3">
                <button className={button}>Check driver availability</button>
                {interval && <Link href={href({ driverStart: "", driverEnd: "" })} className="mb-2 text-sm text-teal-800 underline">Clear</Link>}
              </div>
            </form>
            {!interval && (intervalStart || intervalEnd) && <p role="alert" className="text-sm text-red-700">Enter two different times for the driver window.</p>}
          </Card>

          <WeeklyPlanner days={data.week} selected={day} dayHref={selected => href({ day: selected })}
            previous={isCalendarDate(previous) ? href({ week: previous, day: previous }) : undefined}
            next={isCalendarDate(next) ? href({ week: next, day: next }) : undefined} />
          {jobId && <Card className="scroll-mt-6 space-y-3 p-4 sm:p-5">
            <div id="quick-assignment" className="scroll-mt-6 flex items-center justify-between gap-2">
              <h2 className="font-semibold">Quick assignment</h2>
              <Link href={href({}) + "#daily-operations"} className="text-sm text-teal-800 underline">Close</Link>
            </div>
            {job ? <>
              <p className="text-sm">{job.reference ?? "Shuttle job"} · {job.pickup_location} to {job.destination}</p>
              <p className="text-sm text-slate-600">Requested pickup {displayDate(job.requested_pickup_at)} · {job.passengers} passengers · {job.suitcases} large suitcases</p>
              {job.editable ? <DispatchEditor job={job} key={job.id + ":" + job.version} /> : <p className="text-sm">This job is read-only in its current status.</p>}
              <Link href={dispatchLink(day, day, { job: job.id })} className="text-sm text-teal-800 underline">Open full dispatch details</Link>
            </> : <p role="alert">This shuttle job could not be loaded.</p>}
          </Card>}
          <DailyOperations day={day} data={data} quickHref={id => href({ job: id })} />
          <DriverTimeline entries={data.timeline} days={data.week} />
        </>}
        <OutstandingBalances data={outstanding} />
      </div>
    </>
  );
}

export default function AdminPage({ searchParams }: { searchParams: Promise<Query> }) {
  return <Suspense fallback={<Card className="p-4"><p role="status">Loading live operations…</p></Card>}>
    <OperationsPage searchParams={searchParams} />
  </Suspense>;
}
