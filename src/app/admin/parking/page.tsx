import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import { Badge, Card, PageHeader, Table } from "@/components/ui";
import { requirePageRole } from "@/lib/auth/authorize";
import { basePath as bookingPath, displayDate, parkingLabels } from "@/lib/admin-bookings/model";
import { calendarOccupancyTone, dayLabel, highOccupancy, malaysiaDate, monthGridOffset, monthLabel, parkingSelection, shiftMonth } from "@/lib/parking/calendar";
import type { DaySummary, Overview, Reservation, Segment } from "@/lib/parking/model";
import { CalendarControls } from "./calendar-controls";
import { ParkingRecords } from "./parking-records";
import { CapacityForm } from "./capacity-form";

export const metadata: Metadata = { title: "Parking Availability | AmanVilla Parking" };

type Query = Record<string, string | string[] | undefined>;
const parkingPath = "/admin/parking";
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const tones = {
  low: "border-emerald-300 bg-emerald-50 hover:bg-emerald-100",
  medium: "border-orange-300 bg-orange-50 hover:bg-orange-100",
  high: "border-red-300 bg-red-50 hover:bg-red-100",
  unknown: "border-slate-200 bg-white hover:bg-slate-50",
};
const legend = [
  { tone: "low", name: "Below 50%" },
  { tone: "medium", name: "50% to 85%" },
  { tone: "high", name: "Above 85%" },
] as const;
type Movements = { checkIns: number; checkOuts: number };

async function monthlyMovements(client: SupabaseClient, month: string) {
  const nextMonth = shiftMonth(month, 1);
  if (!nextMonth) return null;

  const start = new Date(month + "-01T00:00:00+08:00").toISOString();
  const end = new Date(nextMonth + "-01T00:00:00+08:00").toISOString();
  const counts = new Map<string, Movements>();
  const timestamps = [["parking_start_at", "checkIns"], ["parking_end_at", "checkOuts"]] as const;
  const filter = timestamps.map(([column]) => "and(" + column + ".gte." + start + "," + column + ".lt." + end + ")").join(",");
  const pageSize = 500;
  let offset = 0;
  for (;;) {
    const { data, error } = await client.from("bookings").select("parking_start_at,parking_end_at")
      .eq("status", "confirmed").not("parking_type", "is", null).or(filter)
      .order("id").range(offset, offset + pageSize - 1);
    if (error) return null;
    for (const booking of data) {
      for (const [column, key] of timestamps) {
        const timestamp = booking[column];
        if (!timestamp) continue;
        const day = malaysiaDate(new Date(timestamp));
        if (!day.startsWith(month + "-")) continue;
        const movement = counts.get(day) ?? { checkIns: 0, checkOuts: 0 };
        movement[key]++;
        counts.set(day, movement);
      }
    }
    if (data.length < pageSize) return counts;
    offset += pageSize;
  }
}

function dateLink(month: string, day?: string) {
  const params = new URLSearchParams({ month });
  if (day) params.set("day", day);
  return parkingPath + "?" + params.toString();
}

function fewestAvailable(summary: DaySummary) {
  return summary.fully_configured ? Math.max(0, summary.minimum_available) : "—";
}

function MonthlyCalendar({ overview, month, day, controls, movements }: {
  overview: Overview; month: string; day: string; controls: ReactNode; movements: Map<string, Movements> | null;
}) {
  const dates = [...new Set(overview.calendar.map(item => item.day))];
  return (
    <Card className="p-3 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{monthLabel(month)}</h2>
        {controls}
      </div>
      <div className="grid grid-cols-7 gap-1 sm:gap-2">
        {weekdays.map(name => <span key={name} className="pb-1 text-center text-xs font-semibold text-slate-500">{name}</span>)}
        {Array.from({ length: monthGridOffset(month) }, (_, i) => <span aria-hidden="true" key={"offset-" + i} />)}
        {dates.map(date => {
          const summary = overview.calendar.filter(item => item.day === date);
          const configured = summary.filter(item => item.fully_configured);
          const peak = configured.length ? Math.max(...configured.map(item => item.peak_percent)) : null;
          const tone = calendarOccupancyTone(peak);
          const label = summary.map(item => parkingLabels[item.parking_type] + " "
            + (item.fully_configured ? item.peak_percent + "% at peak, minimum available " + fewestAvailable(item)
              : "capacity partially unavailable")).join(", ");
          const movement = movements?.get(date) ?? { checkIns: 0, checkOuts: 0 };
          return (
            <Link key={date} href={dateLink(month, date) + "#selected-day"} prefetch={false} aria-current={date === day ? "date" : undefined}
              aria-label={dayLabel(date) + (label ? ", " + label : "") + (movements
                ? ", " + movement.checkIns + " scheduled check-ins, " + movement.checkOuts + " scheduled check-outs"
                : ", check-in and check-out counts unavailable")}
              className={"@container min-h-16 rounded-lg border px-0.5 py-1 text-xs sm:min-h-20 sm:p-2 "
                + tones[tone]
                + (date === day ? " ring-2 ring-teal-700" : "")}>
              <span className="block font-semibold">{Number(date.slice(-2))}</span>
              <div className="mt-1 grid gap-1 text-[10px] leading-tight tabular-nums @min-[110px]:text-xs @min-[144px]:grid-cols-[1fr_auto] @min-[144px]:gap-x-3" aria-hidden="true">
                <div className="space-y-1">
                  {summary.map(item => <span key={item.parking_type} className="grid grid-cols-[auto_1fr] items-baseline gap-x-0.5 @min-[90px]:grid-cols-[auto_1fr_auto] @min-[90px]:gap-x-1">
                    <span>{item.parking_type === "covered" ? "C" : "U"}</span>
                    <span className="col-span-2 row-start-2 text-slate-600 @min-[90px]:col-span-1 @min-[90px]:row-start-auto">
                      {item.fully_configured ? item.peak_percent + "%" : "—"}
                    </span>
                    <strong className="text-right">{fewestAvailable(item)}<span className="hidden @min-[58px]:inline"> left</span></strong>
                  </span>)}
                </div>
                <div className="flex flex-wrap justify-between gap-x-1 text-right font-medium @min-[144px]:flex-col @min-[144px]:gap-y-1">
                  <span>↑ {movements ? movement.checkIns : "—"}</span>
                  <span>↓ {movements ? movement.checkOuts : "—"}</span>
                </div>
              </div>
            </Link>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
        <span>C Covered · U Uncovered</span>
        <span>% Peak occupancy · <strong>Fewest spaces left</strong> during the day</span>
        <span>↑ Scheduled check-ins · ↓ Scheduled check-outs</span>
        {legend.map(item => <span key={item.tone} className="inline-flex items-center gap-1">
          <span aria-hidden="true" className={"size-3 rounded-sm border " + tones[item.tone]} />{item.name}
        </span>)}
      </div>
      {!movements && <p className="mt-2 text-xs text-red-700" role="alert">Monthly check-in and check-out counts could not be loaded.</p>}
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
        {summary.fully_configured && summary.peak_percent > highOccupancy && <Badge tone="red">High occupancy</Badge>}
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-slate-600">Peak occupied</dt><dd className="text-lg font-semibold tabular-nums">{summary.peak_occupied}</dd></div>
        <div><dt className="text-slate-600">Peak utilization</dt><dd className="text-lg font-semibold tabular-nums">{summary.fully_configured ? summary.peak_percent + "%" : "—"}</dd></div>
        <div><dt className="text-slate-600">Fewest available</dt><dd className="font-semibold tabular-nums">{fewestAvailable(summary)}</dd></div>
        <div><dt className="text-slate-600">Capacity of the day</dt><dd className="font-semibold tabular-nums">{capacity ?? "—"}</dd></div>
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

async function ParkingPageContent({ searchParams }: { searchParams: Promise<Query> }) {
  const client = await requirePageRole("admin");
  const query = await searchParams;
  const now = new Date();
  const { month, day, today } = parkingSelection(typeof query.month === "string" ? query.month : "",
    typeof query.day === "string" ? query.day : "", now);
  const [{ data, error }, movements] = await Promise.all([
    client.rpc("admin_parking_overview", { p_month: month + "-01", p_day: day }),
    monthlyMovements(client, month),
  ]);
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
        <MonthlyCalendar overview={overview} month={month} day={day} movements={movements} controls={
          <CalendarControls month={month}>
            <CapacityForm key={day} today={today} selectedDay={day} />
            <CapacityHistory overview={overview} />
          </CalendarControls>
        } />
        <section id="selected-day" className="scroll-mt-6 space-y-4">
          <h2 className="text-lg font-semibold">{dayLabel(day)}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {overview.calendar.filter(summary => summary.day === day).map(summary => (
              <OccupancyCard key={summary.parking_type} summary={summary} current={day === today ? overview.segments.find(segment =>
                segment.parking_type === summary.parking_type && Date.parse(segment.starts_at) <= now.getTime() && Date.parse(segment.ends_at) > now.getTime()) : undefined} />
            ))}
          </div>
          <ParkingRecords day={day} query={query} />
          <BookingList title="Scheduled check-ins" bookings={checkIns} />
          <BookingList title="Scheduled check-outs" bookings={checkOuts} />
        </section>
      </div>
    </>
  );
}


export default function ParkingPage({ searchParams }: { searchParams: Promise<Query> }) {
  return <Suspense fallback={<p role="status">Loading parking availability...</p>}>
    <ParkingPageContent searchParams={searchParams} />
  </Suspense>;
}
