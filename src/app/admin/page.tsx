import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import { Suspense } from "react";
import { Badge, Card, PageHeader } from "@/components/ui";
import { requirePageRole } from "@/lib/auth/authorize";
import { dispatchLink } from "@/lib/dispatch/links";
import { addDays, dashboardDates, dashboardHref, dashboardPageDates, weekStart, type DashboardView } from "@/lib/operations/dates";
import type { OperationsDashboard } from "@/lib/operations/model";
import { dayLabel, highOccupancy, isCalendarDate, malaysiaDate } from "@/lib/parking/calendar";
import type { Overview } from "@/lib/parking/model";
import { CustomRange } from "./operations/custom-range";
import { ParkingAvailability, parkingHref } from "./operations/parking-availability";
import { DailyOperations, RangePlanner } from "./operations/planner";

export const metadata: Metadata = { title: "Operations Dashboard | AmanVilla Parking" };

type Query = Record<string, string | string[] | undefined>;
const buttonBase = "inline-flex min-h-10 items-center justify-center gap-1 rounded-lg border px-3 py-2 text-sm font-medium";
const button = buttonBase + " border-slate-300 bg-white hover:bg-slate-50";
const selectedButton = buttonBase + " border-teal-800 bg-teal-800 text-white hover:bg-teal-900";
function selectedDate(value: Query[string]) {
  return typeof value === "string" && isCalendarDate(value) ? value : undefined;
}

function Summary({ data, from, to, parking }: {
  data: OperationsDashboard; from: string; to: string; parking: Parameters<typeof ParkingAvailability>[0];
}) {
  const { kpis } = data;
  const cards = [
    { label: "Pending bookings", value: kpis.pending_bookings, href: "/admin/bookings?status=pending_confirmation" },
    { label: "Unassigned shuttle jobs", value: kpis.unassigned, href: dispatchLink(from, to, { filter: "unassigned" }) },
    { label: "Pending payment verification", value: kpis.pending_payments, scope: "Unverified payment records across all dates", href: "/admin/payments?status=unverified" },
  ];
  return <section aria-labelledby="ops-summary" className="space-y-2">
    <h2 id="ops-summary" className="text-lg font-semibold">Summary</h2>
    <div className={"grid grid-cols-2 gap-2 lg:gap-3 " + (parking.dates.length > 1 ? "lg:grid-cols-3" : "lg:grid-cols-4")}>
      {cards.map(card => <Card key={card.label} className="min-w-0">
        <Link href={card.href} prefetch={false} className="block h-full rounded-xl p-3 hover:bg-slate-50 sm:p-4">
          <div className="flex items-start justify-between gap-2 text-sm font-medium text-slate-700">
            <span>{card.label}</span><ArrowUpRight aria-hidden="true" className="h-4 w-4 shrink-0 text-teal-700" />
          </div>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-950">{card.value}</p>
          {card.scope && <p className="mt-1 text-xs text-slate-600">{card.scope}</p>}
        </Link>
      </Card>)}
      <ParkingAvailability {...parking} />
    </div>
  </section>;
}

type VehicleAlert = { job_id: string; reference: string };

function NeedsAttention({ data, from, to, today, vehicleAlerts }: {
  data: OperationsDashboard; from: string; to: string; today: string; vehicleAlerts: VehicleAlert[];
}) {
  const { kpis } = data;
  const rows = [
    { label: "Driver or vehicle conflicts", count: kpis.conflicts, critical: true, href: dispatchLink(from, to, { filter: "conflicts" }) },
    { label: "Unassigned shuttle jobs", count: kpis.unassigned, href: dispatchLink(from, to, { filter: "unassigned" }) },
    { label: "Partially staffed shuttle jobs", count: kpis.partial, href: dispatchLink(from, to, { filter: "partial" }) },
    { label: "Pending booking approvals", count: kpis.pending_bookings, href: "/admin/bookings?status=pending_confirmation" },
    { label: "Pending payment verification", count: kpis.pending_payments, href: "/admin/payments?status=unverified" },
  ].filter(row => row.count > 0);
  const warning = (data.high_demand ?? []).find(row => row.day >= today && row.day >= from && row.day <= to)
    ?? (data.week ?? []).flatMap(day => day.parking.map(row => ({ ...row, day: day.day })))
      .find(row => row.day >= today && row.day >= from && row.day <= to && row.configured && row.demand_percent >= highOccupancy);
  return <section aria-labelledby="ops-attention" className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="ops-attention" className="text-lg font-semibold">Needs Attention</h2>
      <Link href="/admin/dispatch?filter=needs-staffing" prefetch={false} className="text-sm font-medium text-teal-800 underline">
        Trips needing staffing across all dates
      </Link>
    </div>
    <Card>
      {!rows.length && !warning && !vehicleAlerts.length ? <p className="p-4 text-sm text-slate-600">Nothing needs attention for this view.</p> :
        <ul className="divide-y divide-slate-200">
          {vehicleAlerts.map(alert => <li key={alert.job_id}>
            <Link href={dispatchLink(from, to, { job: alert.job_id })} prefetch={false}
              className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm font-medium text-teal-800 hover:bg-slate-50">
              Confirmed booking needs vehicle capacity review <Badge tone="red">{alert.reference}</Badge>
            </Link>
          </li>)}
          {rows.map(row => <li key={row.label}>
            <Link href={row.href} prefetch={false} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm font-medium text-teal-800 hover:bg-slate-50">
              {row.label}<Badge tone={row.critical ? "red" : "amber"}>{row.count}</Badge>
            </Link>
          </li>)}
          {warning && <li>
            <Link href={parkingHref(warning.day) + "#selected-day"} prefetch={false}
              className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm font-medium text-teal-800 hover:bg-slate-50">
              Parking demand warning <Badge tone="amber">{warning.demand_percent}% projected</Badge>
            </Link>
          </li>}
        </ul>}
    </Card>
  </section>;
}

async function OperationsPage({ searchParams }: { searchParams: Promise<Query> }) {
  const client = await requirePageRole("admin");
  const query = await searchParams;
  const now = new Date();
  const today = malaysiaDate(now);
  const tomorrow = addDays(today, 1);
  const view: DashboardView = query.view === "next7" || query.view === "custom" || query.view === "week" ? query.view
    : query.period === "week" ? "week" : query.period === "custom" ? "custom" : "day";
  const explicitDate = view === "custom" ? selectedDate(query.from) : selectedDate(query.date)
    ?? selectedDate(view === "week" ? query.week ?? query.day : query.day)
    ?? selectedDate(query.from) ?? (query.period === "tomorrow" ? tomorrow : undefined);
  const { day, from, to } = dashboardDates(today, view, explicitDate, selectedDate(query.to));
  const rangeValid = from <= to && isCalendarDate(to);
  const label = from === to ? dayLabel(from) : rangeValid ? dayLabel(from) + " to " + dayLabel(to) : "Select a valid date range";
  const requestedPage = typeof query.page === "string" && /^[1-9]\d{0,6}$/.test(query.page) ? Number(query.page) : 1;
  const { dates, page, pages } = dashboardPageDates(from, rangeValid ? to : from, requestedPage);
  const firstWeek = weekStart(dates[0]);
  const weeks = [...new Set(dates.map(weekStart))];
  const liveParking = view === "day" && day === today;
  const months = liveParking ? [] : [...new Set(dates.map(date => date.slice(0, 7) + "-01"))];
  const loadReport = (start: string, end: string, week: string, date: string) => client.rpc("admin_operations_dashboard", {
    p_from: start, p_to: end, p_week: week, p_day: date, p_driver_start: null, p_driver_end: null,
  });
  const [primary, additional, parkingMonths, vehicleAlerts] = rangeValid ? await Promise.all([
    loadReport(from, to, firstWeek, weekStart(day) === firstWeek ? day : dates[0]),
    Promise.all(weeks.slice(1).map(week => loadReport(week, addDays(week, 6), week, week))),
    Promise.all(months.map(month => client.rpc("admin_parking_overview", { p_month: month, p_day: month }))),
    client.rpc("admin_vehicle_commitment_alerts", { p_from: dates[0], p_to: dates.at(-1) ?? dates[0] }),
  ]) : [null, [], [], null] as const;
  const report = primary?.error ? null : primary?.data as OperationsDashboard | null;
  const reports: Record<string, OperationsDashboard> = Object.fromEntries(
    [primary, ...additional].flatMap((response, index) => response?.data && !response.error
      ? [[weeks[index], response.data as OperationsDashboard]] : []));
  const parking = {
    dates, now, current: liveParking ? report?.parking ?? [] : undefined,
    calendar: parkingMonths.flatMap(response => response.error ? [] : (response.data as Overview | null)?.calendar ?? []),
  };

  const previous = addDays(day, -1);
  const next = addDays(day, 1);
  const views = [
    { label: "Today", href: dashboardHref("day"), selected: view === "day" && day === today },
    { label: "Tomorrow", href: dashboardHref("day", tomorrow), selected: view === "day" && day === tomorrow },
    { label: "Next 7 Days", href: dashboardHref("next7"), selected: view === "next7" },
  ];

  return <>
    <PageHeader title="Operations dashboard" description={"Malaysia today · " + dayLabel(today)}
      action={<Link href="/book" className="inline-flex min-h-10 items-center rounded-lg bg-teal-700 px-3 py-2 text-sm font-semibold text-white">New booking</Link>} />
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-2">
          <CustomRange key={view + ":" + from + ":" + to} selected={view === "custom"} from={from} to={rangeValid ? to : from} button={button}>
            {views.map(item => <Link key={item.label} href={item.href} prefetch={false}
              className={item.selected ? selectedButton : button}
              aria-current={item.selected ? "page" : undefined}>{item.label}</Link>)}
          </CustomRange>
          <p className="text-sm font-semibold text-slate-700">{label}</p>
        </div>
        <nav aria-label="Navigate operations dates" className="flex flex-wrap gap-2">
          {view === "day" && isCalendarDate(previous) && <Link href={dashboardHref(view, previous)} className={button} prefetch={false}>
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />Previous day</Link>}
          {view === "day" && isCalendarDate(next) && <Link href={dashboardHref(view, next)} className={button} prefetch={false}>
            Next day<ChevronRight className="h-4 w-4" aria-hidden="true" /></Link>}
          {(view !== "day" || day !== today) && <Link href={dashboardHref("day")} className={button}>Back to Today</Link>}
        </nav>
      </div>
      {!rangeValid ? <p role="alert" className="rounded-lg bg-red-50 p-4 text-sm text-red-900">Choose an end date on or after the start date.</p>
        : !report ? <Card className="p-4"><p role="alert">Operations data could not be loaded. Refresh to try again.</p></Card> : <>
        <Summary data={report} from={from} to={to} parking={parking} />
        {pages > 1 && <nav aria-label="Date range pages" className="flex flex-wrap items-center justify-end gap-2 text-sm">
          <span>Showing {dayLabel(dates[0])} to {dayLabel(dates.at(-1) ?? dates[0])}</span>
          {page > 1 && <Link className={button} href={dashboardHref(view, from, to, page - 1)} prefetch={false}>Previous dates</Link>}
          {page < pages && <Link className={button} href={dashboardHref(view, from, to, page + 1)} prefetch={false}>Next dates</Link>}
        </nav>}
        <NeedsAttention data={report} from={from} to={to} today={today}
          vehicleAlerts={vehicleAlerts?.error ? [] : (vehicleAlerts?.data ?? []) as VehicleAlert[]} />
        {vehicleAlerts?.error && <p role="status" className="text-sm text-amber-900">Shuttle vehicle capacity alerts could not be loaded.</p>}
        <section aria-labelledby="ops-planner" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="ops-planner" className="text-lg font-semibold">Operations Planner</h2>
            <Link href={dispatchLink(from, to)} prefetch={false} className="text-sm font-medium text-teal-800 underline">Open dispatch board</Link>
          </div>
          {dates.length > 1 ? <RangePlanner dates={dates} reports={reports} today={today} /> : <DailyOperations day={dates[0]} data={report} client={client} />}
        </section>
      </>}
    </div>
  </>;
}

export default function AdminPage({ searchParams }: { searchParams: Promise<Query> }) {
  return <Suspense fallback={<Card className="p-4"><p role="status">Loading operations...</p></Card>}>
    <OperationsPage searchParams={searchParams} />
  </Suspense>;
}
