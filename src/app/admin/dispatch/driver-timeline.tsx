import Link from "next/link";
import { Card } from "@/components/ui";
import { dispatchLink } from "@/lib/dispatch/links";
import { addDays } from "@/lib/operations/dates";
import type { PlannerDay, TimelineEntry } from "@/lib/operations/model";
import { dayLabel } from "@/lib/parking/calendar";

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
