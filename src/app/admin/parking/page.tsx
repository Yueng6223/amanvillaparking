import Link from "next/link";
import { Badge, Card, PageHeader, Table } from "@/components/ui";
import { requirePageRole } from "@/lib/auth/authorize";
import { basePath as bookingPath, displayDate, parkingLabels } from "@/lib/admin-bookings/model";
import { dayLabel, highOccupancy, monthGridOffset, monthLabel, parkingSelection, segmentTime, shiftMonth } from "@/lib/parking/calendar";
import type { DaySummary, Overview, Reservation, Segment } from "@/lib/parking/model";
import { CapacityForm } from "./capacity-form";

type Query = Record<string, string | string[] | undefined>;
const parkingPath = "/admin/parking";
const types = ["covered", "uncovered"] as const;
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const linkStyle = "rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50";

function dateLink(month: string, day?: string) {
  const params = new URLSearchParams({ month });
  if (day) params.set("day", day);
  return parkingPath + "?" + params.toString();
}

function MonthlyCalendar({ overview, month, day, today }: {
  overview: Overview; month: string; day: string; today: string;
}) {
  const previous = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);
  const dates = [...new Set(overview.calendar.map(item => item.day))];
  return (
    <Card className="p-3 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{monthLabel(month)}</h2>
        <nav aria-label="Calendar months" className="flex items-center gap-2">
          {previous && <Link className={linkStyle} href={dateLink(previous)} prefetch={false}>Previous</Link>}
          <Link className={linkStyle} href={dateLink(today.slice(0, 7), today)} prefetch={false}>Today</Link>
          {next && <Link className={linkStyle} href={dateLink(next)} prefetch={false}>Next</Link>}
        </nav>
      </div>
      <div className="grid grid-cols-7 gap-1 sm:gap-2">
        {weekdays.map(name => <span key={name} className="pb-1 text-center text-xs font-semibold text-slate-500">{name}</span>)}
        {Array.from({ length: monthGridOffset(month) }, (_, i) => <span aria-hidden="true" key={"offset-" + i} />)}
        {dates.map(date => {
          const summary = overview.calendar.filter(item => item.day === date);
          const warning = summary.some(item => item.peak_percent >= highOccupancy);
          const label = summary.map(item => parkingLabels[item.parking_type] + " "
            + (item.fully_configured ? item.peak_percent + "% at peak" : "capacity partially unavailable")).join(", ");
          return (
            <Link key={date} href={dateLink(month, date) + "#selected-day"} prefetch={false} aria-current={date === day ? "date" : undefined}
              aria-label={dayLabel(date) + (label ? ", " + label : "")}
              className={"min-h-16 rounded-lg border p-1 text-xs sm:min-h-20 sm:p-2 "
                + (warning ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white hover:bg-slate-50")
                + (date === day ? " ring-2 ring-teal-700" : "")}>
              <span className="block font-semibold">{Number(date.slice(-2))}</span>
              {summary.map(item => <span key={item.parking_type} className="block whitespace-nowrap text-[10px] tabular-nums sm:text-xs">
                {item.parking_type === "covered" ? "C" : "U"} {item.fully_configured ? Math.round(item.peak_percent) + "%" : "—"}
              </span>)}
            </Link>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-slate-600">Peak occupancy percentage · C Covered · U Uncovered · Amber {highOccupancy}% or higher</p>
    </Card>
  );
}

function OccupancyCard({ summary, current }: { summary: DaySummary; current?: Segment }) {
  const capacity = summary.minimum_capacity === summary.maximum_capacity ? summary.minimum_capacity
    : summary.minimum_capacity + "–" + summary.maximum_capacity;
  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{parkingLabels[summary.parking_type]}</h3>
        {summary.peak_percent >= highOccupancy && <Badge tone="amber">High occupancy</Badge>}
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-slate-600">Peak occupied</dt><dd className="text-lg font-semibold tabular-nums">{summary.peak_occupied}</dd></div>
        <div><dt className="text-slate-600">Peak utilization</dt><dd className="text-lg font-semibold tabular-nums">{summary.fully_configured ? summary.peak_percent + "%" : "—"}</dd></div>
        <div><dt className="text-slate-600">Fewest available</dt><dd className="font-semibold tabular-nums">{summary.fully_configured ? Math.max(0, summary.minimum_available) : "—"}</dd></div>
        <div><dt className="text-slate-600">Capacity during day</dt><dd className="font-semibold tabular-nums">{capacity ?? "—"}</dd></div>
        <div><dt className="text-slate-600">Peak pending demand</dt><dd className="font-semibold tabular-nums">{summary.peak_pending} spaces</dd></div>
      </dl>
      {!summary.fully_configured && <p className="text-sm text-amber-950">Capacity is missing for part or all of this day.</p>}
      {summary.minimum_available < 0 && <p className="text-sm font-medium text-red-700">Confirmed reservations exceed capacity during part of this day.</p>}
      {current && <p className="border-t border-slate-200 pt-3 text-sm">
        Now {current.occupied} occupied · {current.capacity === null ? "capacity unavailable" : Math.max(0, current.available) + " available · " + current.percent + "% occupied"}
      </p>}
    </Card>
  );
}

function BookingList({ title, bookings }: { title: string; bookings: Reservation[] }) {
  return (
    <Card className="p-4 sm:p-5">
      <h3 className="mb-2 font-semibold">{title} <span className="text-sm font-normal text-slate-500">({bookings.length})</span></h3>
      {bookings.length === 0 ? <p className="text-sm text-slate-600">No confirmed bookings in this list.</p> : (
        <Table headers={["Booking", "Customer", "Parking", "Spaces", "Check-in", "Check-out"]} rows={bookings.map(booking => [
          <Link key="booking" href={bookingPath + "/" + booking.id} className="font-semibold text-teal-800 underline">{booking.reference ?? "View booking"}</Link>,
          booking.customer ?? "—", parkingLabels[booking.parking_type], booking.spaces,
          displayDate(booking.parking_start_at), displayDate(booking.parking_end_at),
        ])} />
      )}
    </Card>
  );
}

function Timeline({ day, type, segments }: { day: string; type: (typeof types)[number]; segments: Segment[] }) {
  return (
    <details className="rounded-lg border border-slate-200 p-3">
      <summary className="cursor-pointer text-sm font-medium">{parkingLabels[type]} occupancy by time</summary>
      <Table headers={["From", "Until", "Occupied", "Available", "Occupancy", "Pending demand"]} rows={segments.map(segment => [
        segmentTime(segment.starts_at, day), segmentTime(segment.ends_at, day), segment.occupied,
        segment.capacity === null ? "—" : Math.max(0, segment.available),
        segment.capacity === null ? "—" : segment.percent + "%", segment.pending,
      ])} />
    </details>
  );
}

function CapacityHistory({ overview }: { overview: Overview }) {
  return (
    <Card className="space-y-3 p-4 sm:p-5">
      <h2 className="font-semibold">Capacity history and scheduled changes</h2>
      {overview.rules.length === 0 ? <p className="text-sm text-slate-600">No capacity rules have been configured.</p> : (
        <Table headers={["Parking", "Spaces", "Effective from", "Effective until"]} rows={overview.rules.map(rule => [
          parkingLabels[rule.parking_type], rule.capacity, displayDate(rule.effective_from), rule.effective_to ? displayDate(rule.effective_to) : "Ongoing",
        ])} />
      )}
      {overview.changes.length > 0 && <details>
        <summary className="cursor-pointer text-sm font-medium">Recent capacity edits</summary>
        <ul className="mt-2 space-y-2 text-sm">
          {overview.changes.map(change => {
            const rule = change.new_data ?? change.old_data;
            if (!rule) return null;
            const action = !change.new_data ? "removed rule" : !change.old_data ? "added rule for " + rule.capacity + " spaces"
              : change.old_data.capacity !== rule.capacity ? "changed " + change.old_data.capacity + " to " + rule.capacity + " spaces"
              : "ended rule at " + displayDate(rule.effective_to);
            return <li key={change.id}>{displayDate(change.created_at)} · {change.actor ?? "System"} · {parkingLabels[rule.parking_type]} · {action}</li>;
          })}
        </ul>
      </details>}
    </Card>
  );
}

export default async function ParkingPage({ searchParams }: { searchParams: Promise<Query> }) {
  const client = await requirePageRole("admin");
  const query = await searchParams;
  const now = new Date();
  const { month, day, today } = parkingSelection(typeof query.month === "string" ? query.month : "",
    typeof query.day === "string" ? query.day : "", now);
  const { data, error } = await client.rpc("admin_parking_overview", { p_month: month + "-01", p_day: day });
  if (error || !data) {
    return <><PageHeader title="Parking availability" description="Covered and uncovered parking · Malaysia time" /><p role="alert">Parking availability could not be loaded. Refresh to try again.</p></>;
  }
  const overview = data as Overview;
  const checkIns = overview.bookings.filter(booking => booking.checks_in);
  const checkOuts = overview.bookings.filter(booking => booking.checks_out)
    .sort((first, second) => Date.parse(first.parking_end_at) - Date.parse(second.parking_end_at));

  return (
    <>
      <PageHeader title="Parking availability" description="Covered and uncovered parking · Malaysia time" />
      <div className="space-y-5">
        <MonthlyCalendar overview={overview} month={month} day={day} today={today} />
        <section id="selected-day" className="scroll-mt-6 space-y-4">
          <div>
            <h2 className="text-lg font-semibold">{dayLabel(day)}</h2>
            <p className="text-sm text-slate-600">Pending demand is shown separately. Available spaces reflect confirmed reservations.</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {overview.calendar.filter(summary => summary.day === day).map(summary => (
              <OccupancyCard key={summary.parking_type} summary={summary} current={day === today ? overview.segments.find(segment =>
                segment.parking_type === summary.parking_type && Date.parse(segment.starts_at) <= now.getTime() && Date.parse(segment.ends_at) > now.getTime()) : undefined} />
            ))}
          </div>
          {types.map(type => <Timeline key={type} day={day} type={type} segments={overview.segments.filter(segment => segment.parking_type === type)} />)}
          <BookingList title="Confirmed reservations occupying spaces" bookings={overview.bookings.filter(booking => booking.occupying && booking.spaces > 0)} />
          <BookingList title="Scheduled check-ins" bookings={checkIns} />
          <BookingList title="Scheduled check-outs" bookings={checkOuts} />
        </section>
        <CapacityForm key={day} today={today} selectedDay={day} />
        <CapacityHistory overview={overview} />
      </div>
    </>
  );
}
