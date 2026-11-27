import type { Metadata } from "next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { Card, PageHeader } from "@/components/ui";
import { isUuid } from "@/lib/admin-bookings/input";
import { displayDate } from "@/lib/admin-bookings/model";
import { transferLabel } from "@/lib/booking/transfers";
import { requirePageRole } from "@/lib/auth/authorize";
import { dispatchAvailability } from "@/lib/dispatch/availability";
import { isOpenTrip, readDispatchBoard, readStaffingQueue, readTripReports, tripNeedsAttention } from "@/lib/dispatch/board";
import { dispatchFilters, type DispatchJob } from "@/lib/dispatch/model";
import { addDays, weekStart } from "@/lib/operations/dates";
import type { OperationsDashboard } from "@/lib/operations/model";
import { dayLabel, isCalendarDate, malaysiaDate } from "@/lib/parking/calendar";
import { resourceIssues } from "@/lib/resources/model";
import { CustomRange } from "../operations/custom-range";
import { AssignmentToast } from "./assignment-toast";
import { DriverTimeline } from "./driver-timeline";
import { DispatchEditor } from "./editor";
import { StaffingBadge, TripList } from "./trip-list";

export const metadata: Metadata = { title: "Shuttle Dispatch | AmanVilla Parking" };

type Query = Record<string, string | string[] | undefined>;
const path = "/admin/dispatch";
const button = "inline-flex min-h-9 items-center justify-center gap-1 rounded-lg border px-3 py-2 text-sm font-medium";
const navButton = button + " border-slate-300 bg-white hover:bg-slate-50";
const selectedButton = button + " border-teal-800 bg-teal-800 text-white hover:bg-teal-900";
const shortDate = new Intl.DateTimeFormat("en-MY", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const pageSize = 40;

function value(query: Query, key: string) {
  return typeof query[key] === "string" ? query[key].trim() : "";
}

function filtersMatch(job: DispatchJob, filter: string) {
  switch (filter) {
    case "assigned": return job.assignment_count > 0;
    case "unassigned": return job.assignment_count === 0;
    case "partial": return job.assignment_count > 0 && (!job.fully_staffed || job.conflicts);
    case "full": return job.fully_staffed && !job.conflicts;
    case "conflicts": return job.conflicts;
    default: return true;
  }
}

function JobOverview({ job }: { job: DispatchJob }) {
  const plan = job.vehicle_plan ?? [];
  const assignedVehicles = job.pairs.filter(pair => pair.vehicle_id).length;
  const assignedDrivers = job.pairs.filter(pair => pair.driver_id && pair.vehicle_id).length;
  const requiredDrivers = Math.max(plan.length, assignedVehicles);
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
        <div><dt className="font-medium">Transfer arrangement</dt><dd>{transferLabel(job.transfer_preference, job.kind)}</dd></div>
        <div><dt className="font-medium">Requested pickup</dt><dd>{displayDate(job.requested_pickup_at)}</dd></div>
        <div><dt className="font-medium">Scheduled interval</dt><dd>{displayDate(job.scheduled_pickup_at)} to {displayDate(job.expected_end_at)}</dd></div>
        <div><dt className="font-medium">Demand</dt><dd>{job.passengers} passengers · {job.suitcases} large suitcases · {job.small_suitcases ?? 0} small suitcases</dd></div>
        {job.flight && <div><dt className="font-medium">Flight</dt><dd>{job.flight}</dd></div>}
        {job.notes && <div><dt className="font-medium">Notes</dt><dd className="whitespace-pre-wrap break-words">{job.notes}</dd></div>}
      </dl>
      {job.assignment_conflict && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">{job.assignment_conflict}</p>}
      {job.vehicle_warning && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">{job.vehicle_warning}</p>}
      {plan.length > 0 && <section className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm">
        <h3 className="font-semibold">Vehicle allocation</h3>
        <p>{plan.length} required · {assignedVehicles} vehicles assigned · {assignedDrivers} of {requiredDrivers} drivers assigned</p>
        {job.quoted_vehicle_count != null && plan.length > job.quoted_vehicle_count &&
          <p className="text-amber-900">Operational changes require more vehicles than the customer’s quote.</p>}
        {assignedVehicles < plan.length && <p className="text-amber-900">Additional vehicles need assignment.</p>}
        {assignedDrivers < requiredDrivers && <p className="text-amber-900">Additional drivers required.</p>}
        <ul>{plan.map(vehicle => <li key={vehicle.id}>
          {vehicle.name} · {vehicle.profile} · {vehicle.passengers} passengers, {vehicle.large} large and {vehicle.small} small suitcases
        </li>)}</ul>
      </section>}
      {job.pairs.length > 0 && (
        <ul className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm">
          {job.pairs.map(pair => <li key={pair.id}>
            {pair.driver_name ?? "Driver missing"} · {pair.vehicle_name ?? "Vehicle missing"}{pair.plate && " (" + pair.plate + ")"}
            {pair.seats !== null && " · " + pair.seats + " seats · " + pair.luggage + " large and " + (pair.small_luggage ?? 0) + " small suitcases"}
            {pair.driver_issue && <span className="block text-red-700">Driver · {resourceIssues[pair.driver_issue]}</span>}
            {pair.vehicle_issue && <span className="block text-red-700">Vehicle · {resourceIssues[pair.vehicle_issue]}</span>}
          </li>)}
        </ul>
      )}
      {job.editable && !job.fully_staffed && <p className="text-sm font-medium text-amber-900">
        Staffing needs review. Paired capacity is {job.seats} / {job.passengers} passengers, {job.luggage} / {job.suitcases} large suitcases, and {job.small_luggage ?? 0} / {job.small_suitcases ?? 0} small suitcases.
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

function WeekOverview({ from, reports, href }: {
  from: string; reports: Record<string, OperationsDashboard>; href: (day: string) => string;
}) {
  const dates = Array.from({ length: 7 }, (_, index) => addDays(from, index));
  return <Card className="overflow-hidden">
    <h3 className="border-b border-slate-200 px-4 py-2 text-sm font-semibold">Week overview</h3>
    <ul className="grid grid-cols-2 divide-y divide-slate-200 sm:grid-cols-4 xl:grid-cols-7 xl:divide-y-0 xl:divide-x">
      {dates.map(date => {
        const report = reports[weekStart(date)];
        const counts = report?.week?.find(row => row.day === date);
        const dayStart = Date.parse(date + "T00:00:00+08:00");
        const dayEnd = Date.parse(addDays(date, 1) + "T00:00:00+08:00");
        const assigned = new Set(report?.timeline?.filter(entry =>
          Date.parse(entry.starts) < dayEnd && Date.parse(entry.ends) > dayStart).map(entry => entry.job_id)).size;
        return <li key={date} className="min-w-0">
          <Link href={href(date)} prefetch={false} className="block h-full space-y-1 px-3 py-2 text-sm hover:bg-slate-50">
            <p className="font-semibold text-teal-800 underline">{shortDate.format(new Date(date + "T00:00:00Z"))}</p>
            {counts ? <div className="space-y-1 text-xs text-slate-700">
              <p>{counts.jobs} {counts.jobs === 1 ? "trip" : "trips"}</p>
              <p className={counts.understaffed ? "font-semibold text-amber-900" : ""}>{counts.understaffed} {counts.understaffed === 1 ? "trip pending" : "trips pending"}</p>
              <p>{assigned} {assigned === 1 ? "trip assigned" : "trips assigned"}</p>
            </div> : <p className="text-xs text-slate-600">Counts unavailable</p>}
          </Link>
        </li>;
      })}
    </ul>
  </Card>;
}

async function DispatchPageContent({ searchParams }: { searchParams: Promise<Query> }) {
  const client = await requirePageRole("admin");
  const query = await searchParams;
  const requestTime = new Date();
  const now = requestTime.getTime();
  const today = malaysiaDate(requestTime);
  const tomorrow = addDays(today, 1);
  const rawView = value(query, "view");
  const fromInput = value(query, "from");
  const toInput = value(query, "to");
  const view = rawView === "week" || rawView === "range" ? rawView
    : !rawView && isCalendarDate(fromInput) && isCalendarDate(toInput) && toInput !== fromInput ? "range" : "day";
  const from = isCalendarDate(fromInput) ? fromInput : view === "week" ? weekStart(today) : today;
  const weekLast = addDays(from, 6);
  const to = view === "week" && isCalendarDate(weekLast) ? weekLast : view === "range" && isCalendarDate(toInput) ? toInput : from;
  const rawFilter = value(query, "filter");
  const staffingQueue = rawFilter === "needs-staffing";
  const filter = staffingQueue || Object.hasOwn(dispatchFilters, rawFilter) ? rawFilter : "";
  const rawPage = value(query, "page");
  const requestedPage = /^\d{1,7}$/.test(rawPage) ? Math.max(1, Number(rawPage)) : 1;
  const rawJob = value(query, "job");
  const selected = isUuid(rawJob) ? rawJob : null;
  const week = weekStart(from);
  const weeks = view === "week" && weekStart(to) !== week ? [week, weekStart(to)] : [week];

  const [board, selectedTrip, planning] = await Promise.all([
    (async () => {
      const [staffing, dateJobs] = await Promise.all([
        readStaffingQueue(client, staffingQueue ? requestedPage : 1),
        !staffingQueue && from <= to ? readDispatchBoard(client, from, to) : null,
      ]);
      const queue = staffingQueue ? staffing : null;
      const jobs = staffingQueue ? queue?.jobs ?? null : dateJobs;
      return { jobs, queue, staffingTotal: staffing?.total, ...(await readTripReports(client, jobs ?? [])) };
    })(),
    selected ? client.rpc("admin_dispatch_job", { p_job: selected }).then(async record => {
      const job = record.error ? null : record.data as DispatchJob | null;
      return { job, initial: job?.editable ? await dispatchAvailability(client, job) : null };
    }) : null,
    Promise.all((staffingQueue ? [] : weeks).map(week => client.rpc("admin_operations_dashboard", {
      p_from: week, p_to: addDays(week, 6), p_week: week, p_day: week, p_driver_start: null, p_driver_end: null,
    }))),
  ]);
  const { jobs, queue, staffingTotal, reports, failed } = board;
  const { job, initial } = selectedTrip ?? { job: null, initial: null };

  const weekly = Object.fromEntries(planning.flatMap((result, index) =>
    result.data && !result.error ? [[weeks[index], result.data as OperationsDashboard]] : []));
  const matching = (jobs ?? []).filter(job => filtersMatch(job, filter));
  const needsAttention = (job: DispatchJob) => tripNeedsAttention(job, reports.get(job.id), now);
  const ordered = [...matching.filter(needsAttention), ...matching.filter(job => !needsAttention(job) && isOpenTrip(job)),
    ...matching.filter(job => !isOpenTrip(job))];
  const lastPage = Math.max(1, Math.ceil((queue?.total ?? ordered.length) / pageSize));
  const page = queue?.page ?? Math.min(requestedPage, lastPage);
  const rows = queue?.jobs ?? ordered.slice((page - 1) * pageSize, page * pageSize);
  const actionRows = staffingQueue ? rows : rows.filter(needsAttention);
  const upcomingRows = rows.filter(job => !needsAttention(job) && isOpenTrip(job));
  const closedRows = rows.filter(job => !isOpenTrip(job));

  function href(overrides: Record<string, string> = {}) {
    const filters = new URLSearchParams({ view, from, to: view === "range" ? to : "", filter, ...overrides });
    for (const [name, text] of [...filters.entries()]) if (!text) filters.delete(name);
    return path + "?" + filters.toString();
  }
  const jobHref = (id: string) => href({ job: id, page: page > 1 ? String(page) : "" }) + "#dispatch-editor";
  const previous = addDays(from, -7);
  const next = addDays(from, 7);
  const dateFilter = staffingQueue ? "" : filter;
  const presets = [
    { label: "Today", href: href({ view: "day", from: today, to: "", filter: dateFilter }), selected: view === "day" && from === today },
    { label: "Tomorrow", href: href({ view: "day", from: tomorrow, to: "", filter: dateFilter }), selected: view === "day" && from === tomorrow },
    { label: "Week", href: href({ view: "week", from: week, to: "", filter: dateFilter }), selected: view === "week" },
  ];

  const inline = job ? rows.some(row => row.id === job.id) : false;
  const panel = job ? <section id="dispatch-editor" className="scroll-mt-6" aria-label="Selected trip">
    <Card className="space-y-4 border-teal-200 p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold capitalize text-teal-800">{job.kind} shuttle</p>
        <Link href={href({ page: page > 1 ? String(page) : "" }) + (inline ? "#trip-" + job.id : "")}
          className="text-sm text-teal-800 underline" prefetch={false}>Close job</Link>
      </div>
      <JobOverview job={job} />
      {job.editable && initial ? <DispatchEditor job={job} initial={initial} key={job.id + ":" + job.version}
        savedHref={href({ page: page > 1 ? String(page) : "", notice: "assignment-saved" })} />
        : <p className="text-sm text-slate-600">This trip is read-only in its current status.</p>}
    </Card>
  </section> : null;
  const expanded = job && inline ? { id: job.id, content: panel } : undefined;

  return (
    <>
      {!selected && query.notice === "assignment-saved" && <AssignmentToast />}
      <PageHeader title="Shuttle dispatch" description="Assign drivers and vehicles. All times are in Malaysia time." />
      <div className="space-y-5">
        <Card className="space-y-3 p-3 sm:p-4">
          <CustomRange key={view + ":" + from + ":" + to + ":" + filter} selected={!staffingQueue && view === "range"} from={from} to={to}
            button={navButton} activeButton={selectedButton} action={path} navLabel="Dispatch views" fields={{ view: "range", filter: dateFilter }}
            endAction={<Link href={href({ filter: "needs-staffing" })} prefetch={false} aria-current={staffingQueue ? "page" : undefined}
              className={"ml-auto " + (staffingQueue ? selectedButton : navButton)}>
              {"Unassigned" + (staffingTotal === undefined ? "" : " (" + staffingTotal + ")")}
            </Link>}>
            {presets.map(item => <Link key={item.label} href={item.href} prefetch={false}
              aria-current={!staffingQueue && item.selected ? "page" : undefined} className={!staffingQueue && item.selected ? selectedButton : navButton}>{item.label}</Link>)}
          </CustomRange>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-slate-800">
              {staffingQueue ? "All dates" : dayLabel(from) + (to !== from ? " to " + dayLabel(to) : "")}
            </p>
            {!staffingQueue && view === "week" && <nav aria-label="Dispatch weeks" className="flex flex-wrap gap-2">
              {isCalendarDate(previous) && <Link className={navButton} href={href({ from: previous })} prefetch={false}>
                <ChevronLeft className="size-4" aria-hidden="true" />Previous week
              </Link>}
              {isCalendarDate(next) && <Link className={navButton} href={href({ from: next })} prefetch={false}>
                Next week<ChevronRight className="size-4" aria-hidden="true" />
              </Link>}
            </nav>}
          </div>
          {filter && <Link href={href({ filter: "" })} className="text-sm text-teal-800 underline" prefetch={false}>
            {staffingQueue ? "Back to date view" : "Show all trips"}
          </Link>}
        </Card>

        {!staffingQueue && jobs && <section aria-labelledby="dispatch-summary" className="space-y-2">
          <h2 id="dispatch-summary" className="text-lg font-semibold">Summary</h2>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            {[
              { label: "Total shuttle jobs", count: jobs.length },
              { label: "Unassigned or understaffed", count: jobs.filter(job => isOpenTrip(job) && !job.fully_staffed).length },
              { label: "Fully assigned", count: jobs.filter(job => job.fully_staffed && !job.conflicts && job.status !== "cancelled").length },
            ].map(metric => <Card key={metric.label} className="min-w-0 p-2.5 sm:p-4">
              <p className="text-xs font-medium text-slate-700 sm:text-sm">{metric.label}</p>
              <p className="mt-1 text-xl font-semibold tabular-nums sm:text-2xl">{metric.count}</p>
            </Card>)}
          </div>
          {view === "week" && <WeekOverview from={from} reports={weekly} href={day => href({ view: "day", from: day })} />}
        </section>}

        {selected && !job && <p role="alert">This shuttle job could not be loaded.</p>}

        {!staffingQueue && from > to ? <p className="text-sm text-red-800" role="alert">Choose an end date on or after the start date.</p>
          : !jobs ? <p className="text-sm text-red-800" role="alert">Dispatch jobs could not be loaded. Refresh to try again.</p> : <>
          <section aria-labelledby="dispatch-attention" className="space-y-2">
            <h2 id="dispatch-attention" className="text-lg font-semibold">
              {staffingQueue ? "Trips needing staffing (" + queue?.total + ")" : "Trips requiring action"}
            </h2>
            {failed && <p role="alert" className="text-sm text-amber-900">Some driver reports could not be loaded.</p>}
            <TripList jobs={actionRows} reports={reports} now={now} jobHref={jobHref} expanded={expanded}
              empty={staffingQueue ? "No unassigned or partially staffed trips."
                : lastPage > 1 ? "No trips requiring action on this page." : "No trips requiring action."} />
          </section>
          {!staffingQueue && <section aria-labelledby="dispatch-upcoming" className="space-y-2">
            <h2 id="dispatch-upcoming" className="text-lg font-semibold">Upcoming trips</h2>
            <TripList jobs={upcomingRows} reports={reports} now={now} jobHref={jobHref} expanded={expanded}
              empty={lastPage > 1 ? "No upcoming trips on this page." : "No upcoming trips."} />
            {!!closedRows.length && <details className="space-y-2" open={closedRows.some(row => row.id === expanded?.id) || undefined}>
              <summary className="w-fit cursor-pointer text-sm font-medium text-teal-800 underline">Completed and cancelled trips ({closedRows.length})</summary>
              <TripList jobs={closedRows} reports={reports} now={now} jobHref={jobHref} expanded={expanded} empty="" />
            </details>}
          </section>}
          {lastPage > 1 && <nav aria-label="Dispatch pages" className="flex flex-wrap items-center justify-end gap-2 text-sm">
            <span>Page {page} of {lastPage}</span>
            {page > 1 && <Link className={navButton} href={href({ page: String(page - 1) })} prefetch={false}>Previous page</Link>}
            {page < lastPage && <Link className={navButton} href={href({ page: String(page + 1) })} prefetch={false}>Next page</Link>}
          </nav>}
        </>}

        {!inline && panel}
        {!staffingQueue && <details className="min-w-0 space-y-2" id="driver-planning">
          <summary className="w-fit cursor-pointer text-sm font-semibold text-teal-800 underline">Driver Schedule</summary>
          {weekly[week] ? <DriverTimeline entries={weekly[week].timeline ?? []} days={weekly[week].week ?? []} />
            : <p role="alert" className="text-sm text-slate-600">Driver schedule could not be loaded.</p>}
        </details>}
      </div>
    </>
  );
}

export default function DispatchPage({ searchParams }: { searchParams: Promise<Query> }) {
  return <Suspense fallback={<p role="status">Loading dispatch...</p>}>
    <DispatchPageContent searchParams={searchParams} />
  </Suspense>;
}
