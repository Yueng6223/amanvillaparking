import Link from "next/link";
import { Badge, Card } from "@/components/ui";
import { displayDate, parkingLabels } from "@/lib/admin-bookings/model";
import { dayLabel, highOccupancy } from "@/lib/parking/calendar";
import { addDays } from "@/lib/operations/dates";
import type { OperationsDashboard, ParkingDay, PlannerDay, TimelineEntry } from "@/lib/operations/model";

const action = "text-sm font-medium text-teal-800 underline";

export function dispatchLink(from: string, to: string, options?: { job?: string; filter?: string }) {
  const params = new URLSearchParams({ view: "range", from, to });
  if (options?.job) params.set("job", options.job);
  if (options?.filter) params.set("filter", options.filter);
  return "/admin/dispatch?" + params.toString() + (options?.job ? "#dispatch-editor" : "");
}

function parkingFlag(parking: ParkingDay) {
  if (!parking.configured) return "Capacity missing";
  if (parking.over_capacity) return "Over capacity";
  if (parking.peak_percent >= highOccupancy) return "High confirmed occupancy";
  if (parking.demand_percent >= highOccupancy) return "High demand with pending requests";
  return null;
}

export function WeeklyPlanner({ days, selected, previous, next, dayHref }: {
  days: PlannerDay[]; selected: string; previous?: string; next?: string; dayHref: (day: string) => string;
}) {
  return (
    <Card className="space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Weekly Operations Planner</h2>
          <p className="text-sm text-slate-600">Overnight trips appear on each day they overlap.</p>
        </div>
        <nav aria-label="Planner weeks" className="flex gap-3">
          {previous && <Link href={previous} className={action} prefetch={false}>Previous week</Link>}
          {next && <Link href={next} className={action} prefetch={false}>Next week</Link>}
        </nav>
      </div>
      {days.length === 0 && <p className="text-sm">No planner dates found.</p>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 2xl:grid-cols-7">
        {days.map(day => (
          <article key={day.day} className={"space-y-2 rounded-lg border p-3 text-sm " + (selected === day.day ? "border-teal-600 bg-teal-50" : "border-slate-200")}>
            <Link href={dayHref(day.day) + "#daily-operations"} prefetch={false} aria-current={selected === day.day ? "date" : undefined}
              className="block font-semibold text-teal-900 underline">{dayLabel(day.day)}</Link>
            <p>{day.check_ins} check-ins · {day.check_outs} check-outs</p>
            <p>{day.jobs} shuttle jobs · <span className={day.understaffed ? "font-medium text-amber-900" : ""}>{day.understaffed} understaffed</span></p>
            <p>{day.scheduled_drivers} scheduled drivers · {day.assignments} assignments</p>
            <p>{day.available_drivers === null ? "Choose a driver interval" : day.available_drivers + " drivers available in window"}</p>
            <ul className="space-y-1 border-t border-slate-200 pt-2 text-xs">
              {day.parking.map(parking => {
                const warning = parkingFlag(parking);
                const capacity = parking.min_capacity === parking.max_capacity ? parking.min_capacity : parking.min_capacity + "–" + parking.max_capacity;
                return <li key={parking.parking_type}>
                  <p>{parkingLabels[parking.parking_type]} peak {parking.peak_occupied} / {capacity ?? "—"}{parking.configured ? " (" + parking.peak_percent + "%)" : ""}</p>
                  {warning && <p className="font-medium text-amber-900">{warning}</p>}
                </li>;
              })}
            </ul>
          </article>
        ))}
      </div>
    </Card>
  );
}

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function dayEntries(entries: TimelineEntry[], day: string) {
  const start = Date.parse(day + "T00:00:00+08:00");
  const end = Date.parse(addDays(day, 1) + "T00:00:00+08:00");
  return entries.filter(entry => Date.parse(entry.starts) < end && Date.parse(entry.ends) > start).map(entry => ({
    ...entry,
    time: (Date.parse(entry.starts) < start ? "00:00" : clock.format(new Date(entry.starts)))
      + "–" + (Date.parse(entry.ends) >= end ? "24:00" : clock.format(new Date(entry.ends))),
  }));
}

export function DriverTimeline({ entries, days }: { entries: TimelineEntry[]; days: PlannerDay[] }) {
  const drivers = new Map<string, { name: string; entries: TimelineEntry[] }>();
  for (const entry of entries) {
    const driver = drivers.get(entry.driver_id);
    if (driver) driver.entries.push(entry);
    else drivers.set(entry.driver_id, { name: entry.driver, entries: [entry] });
  }
  return (
    <Card className="space-y-3 p-4 sm:p-5">
      <h2 className="font-semibold">Weekly driver timeline</h2>
      {drivers.size === 0 ? <p className="text-sm text-slate-600">No driver assignments this week.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-xs">
            <thead><tr className="border-b">
              <th scope="col" className="p-2">Driver</th>
              {days.map(day => <th scope="col" key={day.day} className="min-w-24 p-2">{dayLabel(day.day).split(",")[0]} {Number(day.day.slice(-2))}</th>)}
            </tr></thead>
            <tbody>
              {[...drivers].map(([id, driver]) => <tr key={id} className="border-b align-top last:border-none">
                <th scope="row" className="p-2"><Link href={"/admin/drivers/" + id} className="font-semibold text-teal-800 underline">{driver.name}</Link></th>
                {days.map(day => <td className="space-y-1 p-2" key={day.day}>
                  {dayEntries(driver.entries, day.day).map(entry => <Link key={entry.id} href={dispatchLink(day.day, day.day, { job: entry.job_id })}
                    className={"block rounded border px-2 py-1 " + (entry.driver_issue || entry.vehicle_issue ? "border-amber-300 bg-amber-50" : "border-teal-200 bg-teal-50")}>
                    <span className="block font-medium">{entry.time}</span>
                    <span>{entry.reference ?? "Shuttle job"}</span>
                    {(entry.driver_issue || entry.vehicle_issue) && <span className="block text-amber-900">Conflict</span>}
                  </Link>)}
                </td>)}
              </tr>)}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function DailyOperations({ day, data, quickHref }: { day: string; data: OperationsDashboard; quickHref: (id: string) => string }) {
  return (
    <Card className="space-y-3 p-4 sm:p-5">
      <section id="daily-operations" className="scroll-mt-6">
        <h2 className="font-semibold">Daily operations</h2>
        <p className="text-sm text-slate-600">{dayLabel(day)}</p>
      </section>
      {data.daily.length === 0 ? <p className="text-sm text-slate-600">No confirmed parking movements or shuttle jobs for this day.</p> : (
        <ul className="divide-y divide-slate-200">
          {data.daily.map(event => (
            <li key={event.kind + event.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge>{event.kind === "shuttle" ? "Shuttle" : event.kind === "check_in" ? "Check-in" : "Check-out"}</Badge>
                  <Link className="font-semibold text-teal-800 underline" href={event.kind === "shuttle"
                    ? dispatchLink(day, day, { job: event.id }) : "/admin/bookings/" + event.id}>{event.reference ?? "Open details"}</Link>
                  {event.conflict ? <Badge tone="red">Conflict</Badge>
                    : event.editable && event.fully_staffed === false ? <Badge tone="amber">Understaffed</Badge> : null}
                </div>
                <p className="mt-1">{event.detail ?? "—"} · {event.kind !== "shuttle" ? displayDate(event.at)
                  : event.scheduled_at ? displayDate(event.scheduled_at) + " to " + displayDate(event.ends)
                  : event.requested_at ? "Requested " + displayDate(event.requested_at) : "Unscheduled"}</p>
                {event.extra && <p className="capitalize text-slate-600">{event.extra}</p>}
              </div>
              {event.editable && <Link className={action} href={quickHref(event.id) + "#quick-assignment"} prefetch={false}>Quick assign</Link>}
            </li>
          ))}
        </ul>
      )}
      {data.daily_count > data.daily.length && <p className="text-sm text-slate-600">Showing the first {data.daily.length} of {data.daily_count} events.</p>}
      <div className="flex flex-wrap gap-4">
        <Link href={"/admin/parking?month=" + day.slice(0, 7) + "&day=" + day} className={action}>Open parking day</Link>
        <Link href={dispatchLink(day, day)} className={action}>Open dispatch day</Link>
      </div>
    </Card>
  );
}

export function HighDemand({ rows }: { rows: OperationsDashboard["high_demand"] }) {
  return (
    <Card className="space-y-3 p-4 sm:p-5">
      <div><h2 className="font-semibold">Upcoming high-demand dates</h2>
        <p className="text-sm text-slate-600">Next 14 days with peak demand at {highOccupancy}% of capacity or higher. Pending requests are included in projected demand.</p></div>
      {rows.length === 0 ? <p className="text-sm text-slate-600">No configured days reach this threshold.</p> : (
        <ul className="divide-y text-sm">
          {rows.map(row => <li className="space-y-1 py-2" key={row.day + row.parking_type}>
            <Link href={"/admin/parking?month=" + row.day.slice(0, 7) + "&day=" + row.day} className="font-medium text-teal-800 underline">{dayLabel(row.day)}</Link>
            <p>{parkingLabels[row.parking_type]} · {row.peak_percent}% confirmed · {row.demand_percent}% projected</p>
          </li>)}
        </ul>
      )}
    </Card>
  );
}
