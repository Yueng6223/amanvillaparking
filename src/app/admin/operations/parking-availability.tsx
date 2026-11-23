import Link from "next/link";
import { Card } from "@/components/ui";
import { dayLabel } from "@/lib/parking/calendar";
import type { DaySummary } from "@/lib/parking/model";
import type { OperationsDashboard } from "@/lib/operations/model";

const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kuala_Lumpur" });
const shortDate = new Intl.DateTimeFormat("en-MY", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const types = ["covered", "uncovered"] as const;

export function parkingHref(day: string) {
  return "/admin/parking?month=" + day.slice(0, 7) + "&day=" + day;
}

export function ParkingAvailability({ dates, current, calendar, now }: {
  dates: string[];
  current?: OperationsDashboard["parking"];
  calendar: DaySummary[];
  now: Date;
}) {
  const multiple = dates.length > 1;
  const rows = new Map(calendar.map(row => [row.day + ":" + row.parking_type, row]));
  function available(day: string, type: typeof types[number]) {
    const daily = rows.get(day + ":" + type);
    const value = current ? current.find(row => row.parking_type === type)?.available
      : daily?.fully_configured ? daily.minimum_available : null;
    return value == null ? "—" : Math.max(0, value);
  }

  return <Card className={multiple ? "col-span-2 min-w-0 lg:col-span-3" : "min-w-0"}>
    <div className="p-3 sm:p-4">
      <h3 className="text-sm font-medium text-slate-700">Available parking spaces</h3>
      {current && <p className="mt-1 text-xs text-slate-600">As of {clock.format(now)} MYT</p>}
      {multiple ? <table className="mt-3 w-full text-left text-sm tabular-nums">
        <thead><tr className="border-b border-slate-200">
          <th scope="col" className="py-1 font-medium text-slate-600">Date</th>
          {types.map(type => <th key={type} scope="col" className="py-1 text-right font-medium capitalize text-slate-600">{type}</th>)}
        </tr></thead>
        <tbody className="divide-y divide-slate-100">
          {dates.map(day => <tr key={day}>
            <th scope="row" className="py-2 font-medium">
              <Link href={parkingHref(day)} aria-label={dayLabel(day)} className="text-teal-800 underline" prefetch={false}>
                {shortDate.format(new Date(day + "T00:00:00Z"))}
              </Link>
            </th>
            {types.map(type => <td key={type} className="py-2 text-right">{available(day, type)}</td>)}
          </tr>)}
        </tbody>
      </table> : <dl className="mt-2 grid grid-cols-2 gap-2">
        {types.map(type => <div key={type}>
          <dt className="text-xs capitalize text-slate-600">{type}</dt>
          <dd className="text-2xl font-semibold tabular-nums">{available(dates[0], type)}</dd>
        </div>)}
      </dl>}
      {!multiple && <Link href={parkingHref(dates[0])} className="mt-2 block text-xs font-medium text-teal-800 underline" prefetch={false}>Open parking day</Link>}
    </div>
  </Card>;
}
