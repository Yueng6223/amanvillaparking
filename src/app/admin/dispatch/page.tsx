import type { Metadata } from "next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { Card, PageHeader } from "@/components/ui";
import { isUuid } from "@/lib/admin-bookings/input";
import { requirePageRole } from "@/lib/auth/authorize";
import { dispatchAvailability } from "@/lib/dispatch/availability";
import { readDispatchJob } from "@/lib/dispatch/job";
import { hasReviewedShortfall, isOpenTrip, matchesDispatchFilter, readDispatchBoard, readStaffingQueue, readTripReports, tripNeedsAttention, upcomingTrips } from "@/lib/dispatch/board";
import { dispatchFilters, type DispatchJob } from "@/lib/dispatch/model";
import { addDays, weekStart } from "@/lib/operations/dates";
import type { OperationsDashboard } from "@/lib/operations/model";
import { dayLabel, isCalendarDate, malaysiaDate } from "@/lib/parking/calendar";
import { CustomRange } from "../operations/custom-range";
import { AssignmentToast } from "./assignment-toast";
import { DriverTimeline } from "./driver-timeline";
import { DispatchEditor } from "./editor";
import { DispatchJobFeedback } from "./job-feedback";
import { ExportTripsButton } from "./export-trips-button";
import { TripList } from "./trip-list";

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

function WeekOverview({ from, reports, href, reviewed }: {
  reviewed: DispatchJob[];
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
        // The dashboard counts physical shortfalls, even when already reviewed.
        const accepted = reviewed.filter(job => job.scheduled_pickup_at && job.expected_end_at &&
          Date.parse(job.scheduled_pickup_at) < dayEnd && Date.parse(job.expected_end_at) > dayStart).length;
        const pending = Math.max(0, (counts?.understaffed ?? 0) - accepted);
        const assigned = new Set(report?.timeline?.filter(entry =>
          Date.parse(entry.starts) < dayEnd && Date.parse(entry.ends) > dayStart).map(entry => entry.job_id)).size;
        return <li key={date} className="min-w-0">
          <Link href={href(date)} prefetch={false} className="block h-full space-y-1 px-3 py-2 text-sm hover:bg-slate-50">
            <p className="font-semibold text-teal-800 underline">{shortDate.format(new Date(date + "T00:00:00Z"))}</p>
            {counts ? <div className="space-y-1 text-xs text-slate-700">
              <p>{counts.jobs} {counts.jobs === 1 ? "trip" : "trips"}</p>
              <p className={pending ? "font-semibold text-amber-900" : ""}>{pending} {pending === 1 ? "trip pending" : "trips pending"}</p>
              <p>{assigned} {assigned === 1 ? "trip assigned" : "trips assigned"}</p>
            </div> : <p className="text-xs text-slate-600">Counts unavailable</p>}
          </Link>
        </li>;
      })}
    </ul>
  </Card>;
}

async function SelectedTrip({ client, id, closeHref, savedHref }: {
  client: Awaited<ReturnType<typeof requirePageRole>>; id: string; closeHref: string; savedHref: string;
}) {
  const job = await readDispatchJob(client, id);
  if (!job) return <DispatchJobFeedback closeHref={closeHref} failed />;
  const initial = job.editable ? await dispatchAvailability(client, job) : {};
  return <DispatchEditor key={id} job={job} initial={initial} closeHref={closeHref} savedHref={savedHref} />;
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
  // Keep the calendar, exports and driver schedule scoped to the selected date.
  // The landing page also surfaces the first page of staffing work on other dates.
  const overview = !filter && !fromInput && !toInput && !rawView;
  const rawPage = value(query, "page");
  const requestedPage = /^\d{1,7}$/.test(rawPage) ? Math.max(1, Number(rawPage)) : 1;
  const rawJob = value(query, "job");
  const selected = isUuid(rawJob) ? rawJob : null;
  const week = weekStart(from);
  const weeks = view === "week" && weekStart(to) !== week ? [week, weekStart(to)] : [week];

  const [board, planning] = await Promise.all([
    (async () => {
      const [staffing, dateJobs] = await Promise.all([
        readStaffingQueue(client, staffingQueue ? requestedPage : 1),
        !staffingQueue && from <= to ? readDispatchBoard(client, from, to) : null,
      ]);
      const queue = staffingQueue ? staffing : null;
      const jobs = staffingQueue ? queue?.jobs ?? null : dateJobs;
      const onBoard = new Set(jobs?.map(job => job.id));
      const otherDates = overview ? staffing?.jobs.filter(job => !onBoard.has(job.id)) ?? [] : [];
      return { jobs, queue, otherDates, staffingTotal: staffing?.total,
        ...(await readTripReports(client, [...(jobs ?? []), ...otherDates])) };
    })(),
    Promise.all((staffingQueue ? [] : weeks).map(week => client.rpc("admin_operations_dashboard", {
      p_from: week, p_to: addDays(week, 6), p_week: week, p_day: week, p_driver_start: null, p_driver_end: null,
    }))),
  ]);
  const { jobs, queue, otherDates, staffingTotal, reports, failed } = board;

  const weekly = Object.fromEntries(planning.flatMap((result, index) =>
    result.data && !result.error ? [[weeks[index], result.data as OperationsDashboard]] : []));
  const matching = (jobs ?? []).filter(job => matchesDispatchFilter(job, filter));
  const needsAttention = (job: DispatchJob) => tripNeedsAttention(job, reports.get(job.id), now);
  const upcoming = upcomingTrips(jobs ?? [], reports, filter, now);
  const ordered = [...matching.filter(needsAttention), ...upcoming,
    ...matching.filter(job => !isOpenTrip(job))];
  const lastPage = Math.max(1, Math.ceil((queue?.total ?? ordered.length) / pageSize));
  const page = queue?.page ?? Math.min(requestedPage, lastPage);
  const rows = queue?.jobs ?? ordered.slice((page - 1) * pageSize, page * pageSize);
  const actionRows = staffingQueue ? rows : rows.filter(needsAttention);
  const extraRows = page === 1 ? otherDates.filter(needsAttention) : [];
  const upcomingRows = rows.filter(job => !needsAttention(job) && isOpenTrip(job));
  const closedRows = rows.filter(job => !isOpenTrip(job));

  function href(overrides: Record<string, string> = {}) {
    const filters = new URLSearchParams({ view, from, to: view === "range" ? to : "", filter, ...overrides });
    for (const [name, text] of [...filters.entries()]) if (!text) filters.delete(name);
    return path + "?" + filters.toString();
  }
  // Preserve the requested page even when a save shrinks the outstanding queue.
  const selectedPage = requestedPage > 1 ? String(requestedPage) : "";
  const closeHref = href({ page: selectedPage });
  const jobHref = (id: string) => {
    const extra = extraRows.find(job => job.id === id);
    const pickup = extra?.scheduled_pickup_at ?? extra?.requested_pickup_at;
    return pickup ? href({ view: "day", from: malaysiaDate(new Date(pickup)), job: id })
      : href({ job: id, page: selectedPage });
  };
  const previous = addDays(from, -7);
  const next = addDays(from, 7);
  const dateFilter = staffingQueue ? "" : filter;
  const presets = [
    { label: "Today", href: href({ view: "day", from: today, to: "", filter: dateFilter }), selected: view === "day" && from === today },
    { label: "Tomorrow", href: href({ view: "day", from: tomorrow, to: "", filter: dateFilter }), selected: view === "day" && from === tomorrow },
    { label: "Week", href: href({ view: "week", from: week, to: "", filter: dateFilter }), selected: view === "week" },
  ];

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
          {view === "week" && <WeekOverview from={from} reports={weekly} reviewed={jobs.filter(job => isOpenTrip(job) && hasReviewedShortfall(job) && !needsAttention(job))} href={day => href({ view: "day", from: day })} />}
        </section>}

        {!staffingQueue && from > to ? <p className="text-sm text-red-800" role="alert">Choose an end date on or after the start date.</p>
          : !jobs ? <p className="text-sm text-red-800" role="alert">Dispatch jobs could not be loaded. Refresh to try again.</p> : <>
          <section aria-labelledby="dispatch-attention" className="space-y-2">
            <h2 id="dispatch-attention" className="text-lg font-semibold">
              {staffingQueue ? "Trips needing staffing (" + queue?.total + ")" : "Trips requiring action"}
            </h2>
            {failed && <p role="alert" className="text-sm text-amber-900">Some driver reports could not be loaded.</p>}
            {overview && staffingTotal === undefined && <p role="alert" className="text-sm text-amber-900">Staffing on other dates could not be loaded.</p>}
            {overview && (!!extraRows.length || (staffingTotal ?? 0) > pageSize) && <div className="flex flex-wrap justify-between gap-2 text-sm text-slate-700">
              <span>Today’s alerts and trips needing staff on other dates</span>
              <Link href={href({ filter: "needs-staffing" })} prefetch={false} className="font-medium text-teal-800 underline">
                All dates ({staffingTotal})
              </Link>
            </div>}
            <TripList jobs={[...actionRows, ...extraRows]} reports={reports} now={now} jobHref={jobHref}
              empty={staffingQueue ? "No unassigned or partially staffed trips."
                : lastPage > 1 ? "No trips requiring action on this page." : "No trips requiring action for these dates."} />
          </section>
          {!staffingQueue && <section aria-labelledby="dispatch-upcoming" className="space-y-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h2 id="dispatch-upcoming" className="text-lg font-semibold">Upcoming trips</h2>
              <ExportTripsButton key={`${from}:${to}:${filter}`} from={from} to={to} filter={filter} disabled={!upcoming.length} />
            </div>
            <TripList jobs={upcomingRows} reports={reports} now={now} jobHref={jobHref}
              empty={lastPage > 1 ? "No upcoming trips on this page." : "No upcoming trips."} />
            {!!closedRows.length && <details className="space-y-2" open={closedRows.some(row => row.id === selected) || undefined}>
              <summary className="w-fit cursor-pointer text-sm font-medium text-teal-800 underline">Past, completed and cancelled trips ({closedRows.length})</summary>
              <TripList jobs={closedRows} reports={reports} now={now} jobHref={jobHref} empty="" />
            </details>}
          </section>}
          {lastPage > 1 && <nav aria-label="Dispatch pages" className="flex flex-wrap items-center justify-end gap-2 text-sm">
            <span>Page {page} of {lastPage}</span>
            {page > 1 && <Link className={navButton} href={href({ page: String(page - 1) })} prefetch={false}>Previous page</Link>}
            {page < lastPage && <Link className={navButton} href={href({ page: String(page + 1) })} prefetch={false}>Next page</Link>}
          </nav>}
        </>}

        {!staffingQueue && <details className="min-w-0 space-y-2" id="driver-planning">
          <summary className="w-fit cursor-pointer text-sm font-semibold text-teal-800 underline">Driver Schedule</summary>
          {weekly[week] ? <DriverTimeline entries={weekly[week].timeline ?? []} days={weekly[week].week ?? []} />
            : <p role="alert" className="text-sm text-slate-600">Driver schedule could not be loaded.</p>}
        </details>}
      </div>
      {selected && <Suspense key={selected} fallback={<DispatchJobFeedback closeHref={closeHref} />}>
        <SelectedTrip client={client} id={selected} closeHref={closeHref} savedHref={href({ page: selectedPage, notice: "assignment-saved" })} />
      </Suspense>}
    </>
  );
}

export default function DispatchPage({ searchParams }: { searchParams: Promise<Query> }) {
  return <Suspense fallback={<p role="status">Loading dispatch...</p>}>
    <DispatchPageContent searchParams={searchParams} />
  </Suspense>;
}
