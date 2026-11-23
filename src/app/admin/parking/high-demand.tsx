import Link from "next/link";
import { Card } from "@/components/ui";
import { parkingLabels } from "@/lib/admin-bookings/model";
import { dayLabel, highOccupancy } from "@/lib/parking/calendar";
import type { OperationsDashboard } from "@/lib/operations/model";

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
