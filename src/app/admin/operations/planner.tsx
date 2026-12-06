import Link from "next/link";
import { Badge, Card } from "@/components/ui";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dispatchLink } from "@/lib/dispatch/links";
import { addDays, dashboardHref, weekStart } from "@/lib/operations/dates";
import type { OperationsDashboard } from "@/lib/operations/model";
import { dayLabel } from "@/lib/parking/calendar";

const shortDate = new Intl.DateTimeFormat("en-MY", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kuala_Lumpur" });

export function RangePlanner({ dates, reports, today }: { dates: string[]; reports: Record<string, OperationsDashboard>; today: string }) {
  return (
    <Card>
      <ul className="divide-y divide-slate-200">
        {dates.map(date => {
          const data = reports[weekStart(date)];
          const day = data?.week?.find(day => day.day === date);
          const start = Date.parse(date + "T00:00:00+08:00");
          const end = Date.parse(addDays(date, 1) + "T00:00:00+08:00");
          const conflict = data?.daily.some(event => event.conflict && Date.parse(event.at) < end
            && (event.ends ? Date.parse(event.ends) > start : Date.parse(event.at) >= start)) || (data?.timeline ?? []).some(entry => (entry.driver_issue || entry.vehicle_issue)
            && Date.parse(entry.starts) < end && Date.parse(entry.ends) > start);
          return <li key={date}>
            <Link href={dashboardHref("day", date)} prefetch={false}
              className="grid gap-1 px-4 py-3 hover:bg-slate-50 sm:grid-cols-[9rem_1fr_auto] sm:items-center sm:gap-3">
              <span className="font-semibold text-teal-800">{shortDate.format(new Date(date + "T00:00:00Z"))}
                {date === today && <span className="ml-2 text-xs text-slate-600">Today</span>}</span>
              {day ? <><span className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700">
                {day.check_ins > 0 && <span>{day.check_ins} check-ins</span>}
                {day.check_outs > 0 && <span>{day.check_outs} check-outs</span>}
                {day.jobs > 0 && <span>{day.jobs} shuttle {day.jobs === 1 ? "job" : "jobs"}</span>}
                {!day.check_ins && !day.check_outs && !day.jobs && <span>No operations scheduled</span>}
              </span>
              {conflict ? <Badge tone="red">Scheduling conflict</Badge>
                : day.understaffed > 0 && <Badge tone="amber">{day.understaffed} need staffing</Badge>}</>
                : <span className="text-sm text-slate-600">Open day details</span>}
            </Link>
          </li>;
        })}
      </ul>
    </Card>
  );
}

type PlannerAssignment = {
  id: string;
  job_id: string;
  driver: { full_name: string } | null;
  vehicle: { name: string; registration_number: string } | null;
};

async function loadAssignments(client: SupabaseClient, jobIds: string[]) {
  const byJob = new Map<string, PlannerAssignment[]>();
  const pageSize = 500;
  for (let offset = 0; jobIds.length; offset += pageSize) {
    const { data, error } = await client.from("shuttle_assignments")
      .select("id,job_id,driver:drivers!shuttle_assignments_driver_id_fkey(full_name),vehicle:shuttle_vehicles!shuttle_assignments_vehicle_id_fkey(name,registration_number)")
      .in("job_id", jobIds).is("released_at", null).order("created_at").order("id").range(offset, offset + pageSize - 1)
      .overrideTypes<PlannerAssignment[], { merge: false }>();
    if (error) return { byJob, failed: true };
    for (const row of data) {
      if (!row.driver && !row.vehicle) continue;
      const assignments = byJob.get(row.job_id) ?? [];
      assignments.push(row);
      byJob.set(row.job_id, assignments);
    }
    if (data.length < pageSize) break;
  }
  return { byJob, failed: false };
}

export async function DailyOperations({ day, data, client }: { day: string; data: OperationsDashboard; client: SupabaseClient }) {
  const dayStart = Date.parse(day + "T00:00:00+08:00");
  const jobIds = [...new Set(data.daily.filter(event => event.kind === "shuttle").map(event => event.id))];
  const { byJob, failed } = await loadAssignments(client, jobIds);
  return (
    <Card>
      {failed && <p role="status" className="px-4 pt-3 text-sm text-amber-900">Some shuttle assignment details could not be loaded.</p>}
      {data.daily.length === 0 ? <p className="p-4 text-sm text-slate-600">No check-ins, check-outs, or shuttle pickups for {dayLabel(day)}.</p> : (
        <ul className="divide-y divide-slate-200">
          {data.daily.map(event => {
            const shuttle = event.kind === "shuttle";
            const ongoing = Date.parse(event.at) < dayStart;
            return <li key={event.kind + event.id}>
              <Link href={shuttle ? dispatchLink(day, day, { job: event.id }) : "/admin/bookings/" + event.id} prefetch={false}
                className="grid grid-cols-[4rem_minmax(0,1fr)] items-start gap-3 p-4 hover:bg-slate-50">
                <span className="text-sm font-semibold tabular-nums text-slate-700">
                  {ongoing ? "Overnight" : clock.format(new Date(event.at))}
                  {shuttle && !ongoing && !event.scheduled_at && <span className="block text-xs font-normal">Requested</span>}
                </span>
                <span className="min-w-0 space-y-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge>{shuttle ? "Shuttle pickup" : event.kind === "check_in" ? "Check-in" : "Check-out"}</Badge>
                    <span className="font-semibold text-teal-800 underline">{event.reference ?? (shuttle ? "Open dispatch job" : "Open booking")}</span>
                    {event.past ? <Badge>Past</Badge> : event.conflict ? <Badge tone="red">Conflict</Badge>
                      : event.fully_staffed === false && event.editable && <Badge tone="amber">Needs staffing</Badge>}
                  </span>
                  {event.detail && <span className="block break-words text-sm text-slate-700">{event.detail}</span>}
                  {shuttle && byJob.get(event.id)?.map(({ id, driver, vehicle }) => <span key={id} className="flex flex-wrap gap-x-3 break-words text-sm text-slate-700">
                    {driver && <span><span className="font-medium">Driver</span> {driver.full_name}</span>}
                    {vehicle && <span><span className="font-medium">Vehicle</span> {vehicle.name} ({vehicle.registration_number})</span>}
                  </span>)}
                </span>
              </Link>
            </li>;
          })}
        </ul>
      )}
      {data.daily_count > data.daily.length && <div className="px-4 py-3 text-sm text-slate-600">
        Showing {data.daily.length} of {data.daily_count} events. <Link href={dispatchLink(day, day)} className="text-teal-800 underline">Open dispatch day</Link>
      </div>}
    </Card>
  );
}
