import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Badge, Card } from "@/components/ui";
import { isOpenTrip, tripOverdue, type TripReport } from "@/lib/dispatch/board";
import type { DispatchJob } from "@/lib/dispatch/model";
import { resourceIssues } from "@/lib/resources/model";

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "Asia/Kuala_Lumpur" });
const timeFormat = new Intl.DateTimeFormat("en-MY", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kuala_Lumpur" });

export function StaffingBadge({ job }: { job: DispatchJob }) {
  if (job.status === "completed") return <Badge tone="teal">Completed</Badge>;
  if (job.status === "cancelled") return <Badge>Cancelled</Badge>;
  if (job.conflicts) return <Badge tone="red">Conflict</Badge>;
  if (job.fully_staffed) return <Badge tone="teal">Fully assigned</Badge>;
  return <Badge tone="amber">{job.assignment_count ? "Understaffed" : "Unassigned"}</Badge>;
}

export function TripList({ jobs, reports, now, jobHref, empty, expanded }: {
  jobs: DispatchJob[]; reports: Map<string, TripReport>; now: number; jobHref: (id: string) => string; empty: string;
  expanded?: { id: string; content: ReactNode };
}) {
  return <Card>
    {jobs.length === 0 ? <p className="px-4 py-3 text-sm text-slate-600">{empty}</p> : <ul className="divide-y divide-slate-200">
      {jobs.map(job => {
        const report = reports.get(job.id);
        const delayed = tripOverdue(job, now) || report?.kind === "delay";
        const assign = job.editable && isOpenTrip(job) && (!job.fully_staffed || job.conflicts);
        const issues = [...new Set([job.assignment_conflict, report?.description].filter(Boolean))];
        const pickup = job.scheduled_pickup_at ?? job.requested_pickup_at;
        const open = expanded?.id === job.id ? expanded : null;
        return <li key={job.id} id={"trip-" + job.id} className="grid min-w-0 scroll-mt-6 gap-2 px-4 py-3 sm:grid-cols-[8rem_minmax(0,1fr)_auto] sm:items-start sm:gap-4">
          <div className="text-sm font-medium tabular-nums text-slate-700">
            {pickup ? <time dateTime={pickup}>
              <span className="block whitespace-nowrap">{dateFormat.format(new Date(pickup))}</span>
              <span className="block whitespace-nowrap">{timeFormat.format(new Date(pickup))}</span>
            </time> : "Pickup time unavailable"}
            {!job.scheduled_pickup_at && job.requested_pickup_at && <span className="block text-xs font-normal">Requested pickup</span>}
          </div>
          <div className="min-w-0 space-y-1">
            <Link href={jobHref(job.id)} prefetch={false} className="block break-words font-semibold text-teal-900 hover:underline">
              {job.pickup_location} → {job.destination}
            </Link>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-700">
              {job.reference && <span>{job.reference}</span>}
              <span>{job.passengers} passengers · {job.suitcases} large suitcases · {job.small_suitcases ?? 0} small suitcases</span>
              <StaffingBadge job={job} />
              {delayed && <Badge tone="red">Delayed</Badge>}
              {report?.kind === "problem" && <Badge tone="amber">Driver reported a problem</Badge>}
            </div>
            {job.pairs.map(pair => <p key={pair.id} className="break-words text-sm text-slate-700">
              {pair.driver_name ?? "Driver not assigned"} · {pair.vehicle_name ?? "Vehicle not assigned"}{pair.plate ? " (" + pair.plate + ")" : ""}
              {pair.profile_name && " · " + pair.profile_name}
              {pair.driver_issue && <span className="block text-xs text-red-800">Driver: {resourceIssues[pair.driver_issue]}</span>}
              {pair.vehicle_issue && <span className="block text-xs text-red-800">Vehicle: {resourceIssues[pair.vehicle_issue]}</span>}
            </p>)}
            {issues.map(issue => <p key={issue} className="break-words text-sm text-red-800">{issue}</p>)}
          </div>
          <Link href={jobHref(job.id)} prefetch={false} aria-expanded={!!open} aria-controls={open ? "dispatch-editor" : undefined}
            className={assign
              ? "inline-flex min-h-9 w-fit items-center gap-1 rounded-lg bg-teal-700 px-3 py-2 text-sm font-semibold text-white hover:bg-teal-800"
              : "inline-flex min-h-9 w-fit items-center gap-1 text-sm font-medium text-teal-800 underline"}>
            {assign ? "Assign Driver" : "Trip details"}<ArrowRight className="size-4" aria-hidden="true" />
          </Link>
          {open && <div className="min-w-0 sm:col-span-3">{open.content}</div>}
        </li>;
      })}
    </ul>}
  </Card>;
}
