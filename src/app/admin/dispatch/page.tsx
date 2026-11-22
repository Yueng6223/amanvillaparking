import Link from "next/link";
import { Badge, Card, PageHeader, Table } from "@/components/ui";
import { isUuid } from "@/lib/admin-bookings/input";
import { displayDate } from "@/lib/admin-bookings/model";
import { requirePageRole } from "@/lib/auth/authorize";
import { dayLabel, isCalendarDate, malaysiaDate } from "@/lib/parking/calendar";
import { dispatchFilters, type DispatchJob } from "@/lib/dispatch/model";
import { resourceIssues } from "@/lib/resources/model";
import { DispatchEditor } from "./editor";

type Query = Record<string, string | string[] | undefined>;
const path = "/admin/dispatch";
const input = "mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm";
const navButton = "rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50";

function value(query: Query, key: string) {
  return typeof query[key] === "string" ? query[key].trim() : "";
}

function shiftDate(date: string, delta: number) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + delta);
  const formatted = value.toISOString().slice(0, 10);
  return isCalendarDate(formatted) ? formatted : null;
}

function StaffingBadge({ job }: { job: DispatchJob }) {
  if (job.conflicts) return <Badge tone="red">Conflicts</Badge>;
  if (job.fully_staffed) return <Badge tone="teal">Fully Staffed</Badge>;
  return job.assignment_count ? <Badge tone="amber">Partially Staffed</Badge> : <Badge>Unassigned</Badge>;
}

function JobOverview({ job }: { job: DispatchJob }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{job.pickup_location} to {job.destination}</h2>
          <p className="text-sm text-slate-600">
            {job.customer ?? "Unknown customer"} · <Link className="text-teal-800 underline" href={"/admin/bookings/" + job.booking_id}>{job.reference ?? "View booking"}</Link>
          </p>
        </div>
        <StaffingBadge job={job} />
      </div>
      <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <div><dt className="font-medium">Requested pickup</dt><dd>{displayDate(job.requested_pickup_at)}</dd></div>
        <div><dt className="font-medium">Scheduled interval</dt><dd>{displayDate(job.scheduled_pickup_at)} to {displayDate(job.expected_end_at)}</dd></div>
        <div><dt className="font-medium">Demand</dt><dd>{job.passengers} passengers · {job.suitcases} large suitcases</dd></div>
        {job.flight && <div><dt className="font-medium">Flight</dt><dd>{job.flight}</dd></div>}
        {job.notes && <div><dt className="font-medium">Notes</dt><dd className="whitespace-pre-wrap break-words">{job.notes}</dd></div>}
      </dl>
      {job.assignment_conflict && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">{job.assignment_conflict}</p>}
      {job.pairs.length > 0 && (
        <ul className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm">
          {job.pairs.map(pair => <li key={pair.id}>
            {pair.driver_name ?? "Driver missing"} · {pair.vehicle_name ?? "Vehicle missing"}{pair.plate && " (" + pair.plate + ")"}
            {pair.seats !== null && " · " + pair.seats + " seats · " + pair.luggage + " large suitcases"}
            {pair.driver_issue && <span className="block text-red-700">Driver · {resourceIssues[pair.driver_issue]}</span>}
            {pair.vehicle_issue && <span className="block text-red-700">Vehicle · {resourceIssues[pair.vehicle_issue]}</span>}
          </li>)}
        </ul>
      )}
      {job.editable && !job.fully_staffed && <p className="text-sm font-medium text-amber-900">
        Staffing needs review. Paired capacity is {job.seats} / {job.passengers} passengers and {job.luggage} / {job.suitcases} large suitcases.
      </p>}
      {!!job.issues?.length && <section className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm">
        <h3 className="font-semibold">Driver reports</h3>
        <ul className="space-y-2">
          {job.issues.map(issue => <li key={issue.id}><p className="font-medium capitalize">{issue.kind} · {issue.driver ?? "Driver"} · {displayDate(issue.created_at)}</p>
            <p className="whitespace-pre-wrap break-words">{issue.description}</p></li>)}
        </ul>
      </section>}
    </div>
  );
}

export default async function DispatchPage({ searchParams }: { searchParams: Promise<Query> }) {
  const client = await requirePageRole("admin");
  const query = await searchParams;
  const today = malaysiaDate(new Date());
  const view = ["day", "week", "range"].includes(value(query, "view")) ? value(query, "view") : "day";
  const fromInput = value(query, "from");
  const toInput = value(query, "to");
  const from = isCalendarDate(fromInput) ? fromInput : today;
  const to = view === "day" ? from : view === "week" ? shiftDate(from, 6) ?? from : isCalendarDate(toInput) ? toInput : from;
  const rawFilter = value(query, "filter");
  const filter = Object.hasOwn(dispatchFilters, rawFilter) ? rawFilter : "";
  const rawPage = value(query, "page");
  const page = /^\d{1,7}$/.test(rawPage) ? Math.max(1, Math.min(1000000, Number(rawPage))) : 1;
  const rawJob = value(query, "job");
  const selected = isUuid(rawJob) ? rawJob : null;
  const [board, record] = await Promise.all([
    from <= to ? client.rpc("admin_dispatch_board", { p_from: from, p_to: to, p_filter: filter || null, p_page: page }) : null,
    selected ? client.rpc("admin_dispatch_job", { p_job: selected }) : null,
  ]);
  const data = board?.data as { total: number; jobs: DispatchJob[] } | null | undefined;
  const job = record?.data as DispatchJob | null | undefined;
  const lastPage = Math.max(1, Math.ceil((data?.total ?? 0) / 40));

  function href(overrides: Record<string, string>) {
    const filters = new URLSearchParams({ view, from, to, filter, ...overrides });
    for (const [name, text] of [...filters.entries()]) if (!text) filters.delete(name);
    return path + "?" + filters.toString();
  }

  return (
    <>
      <PageHeader title="Shuttle dispatch" description="Schedule shuttle jobs and assign drivers and vehicles. Times shown in Malaysia time." />
      <div className="space-y-4">
        <Card className="space-y-3 p-4 sm:p-5">
          <nav aria-label="Dispatch views" className="flex flex-wrap gap-2">
            <Link className={navButton} aria-current={view === "day" ? "page" : undefined} href={href({ view: "day" })}>Daily</Link>
            <Link className={navButton} aria-current={view === "week" ? "page" : undefined} href={href({ view: "week" })}>Weekly</Link>
            <Link className={navButton} href={href({ from: today, to: today })}>Today</Link>
          </nav>
          <form action={path} method="get" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <input name="view" type="hidden" value="range" />
            <label className="text-sm font-medium">From<input name="from" type="date" className={input} defaultValue={from} required /></label>
            <label className="text-sm font-medium">Through<input name="to" type="date" className={input} defaultValue={to} required /></label>
            <label className="text-sm font-medium">Staffing
              <select name="filter" className={input} defaultValue={filter}>
                <option value="">All</option>
                {Object.entries(dispatchFilters).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <div className="flex items-end"><button className={navButton}>Apply range and filters</button></div>
          </form>
        </Card>

        {job && <section id="dispatch-editor" className="scroll-mt-6">
          <Card className="space-y-4 p-4 sm:p-5">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-semibold capitalize text-teal-800">{job.kind} shuttle</p>
              <Link href={href({ page: String(page) })} className="text-sm text-teal-800 underline">Close job</Link>
            </div>
            <JobOverview job={job} />
            {job.editable ? <DispatchEditor job={job} key={job.id + ":" + job.version} />
              : <p className="text-sm text-slate-600">This job is read-only in its current status.</p>}
          </Card>
        </section>}
        {selected && !job && <p role="alert">This shuttle job could not be loaded.</p>}

        <Card>
          <h2 className="px-4 py-3 font-semibold">{dayLabel(from)}{to !== from && " to " + dayLabel(to)}</h2>
          {from > to ? <p className="p-4" role="alert">Choose an end date on or after the start date.</p>
          : !data ? <p className="p-4" role="alert">Dispatch jobs could not be loaded. Refresh to try again.</p>
          : data.jobs.length === 0 ? <p className="p-4 text-sm text-slate-600">No jobs match this range and filter.</p>
          : <Table headers={["Booking / Customer", "Route", "Pickup / End", "Demand", "Staffing"]} rows={data.jobs.map(item => [
            <div key="booking"><Link className="font-semibold text-teal-800 underline" href={href({ job: item.id, page: String(page) }) + "#dispatch-editor"}>{item.reference ?? "Open job"}</Link>
              <p>{item.customer ?? "—"}</p></div>,
            <div key="route"><p>{item.pickup_location} to {item.destination}</p><p className="capitalize text-xs text-slate-500">{item.kind} · {item.status.replaceAll("_", " ")}{item.flight && " · " + item.flight}</p></div>,
            <div key="time"><p>{item.scheduled_pickup_at ? displayDate(item.scheduled_pickup_at) : item.requested_pickup_at ? "Requested " + displayDate(item.requested_pickup_at) : "Unscheduled"}</p>
              {item.expected_end_at && <p>End {displayDate(item.expected_end_at)}</p>}</div>,
            <div key="demand"><p>{item.passengers} passengers</p><p>{item.suitcases} large suitcases</p></div>,
            <div key="staff"><StaffingBadge job={item} /><p className="mt-1 text-xs text-slate-600">{item.pair_count} paired · {item.seats} seats · {item.luggage} suitcases</p></div>,
          ])} />}
          {data && <nav aria-label="Dispatch pages" className="flex items-center justify-between gap-3 border-t p-4 text-sm">
            <p>{data.total} {data.total === 1 ? "job" : "jobs"} · Page {page} of {lastPage}</p>
            <div className="flex gap-4">
              {page > 1 && <Link href={href({ page: String(Math.min(page - 1, lastPage)) })} className="text-teal-800 underline">Previous</Link>}
              {page < lastPage && <Link href={href({ page: String(page + 1) })} className="text-teal-800 underline">Next</Link>}
            </div>
          </nav>}
        </Card>
      </div>
    </>
  );
}
