import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { dispatchFilters, type DispatchJob } from "./model";

export type TripReport = { kind: "delay" | "problem"; description: string; created_at: string; assignment_id: string };

const boardSize = 40;
const parallelPages = 4;

export async function readStaffingQueue(client: SupabaseClient, page: number) {
  const { data, error } = await client.rpc("admin_dispatch_staffing_queue", { p_page: page });
  return error ? null : data as { total: number; page: number; jobs: DispatchJob[] } | null;
}

export async function readDispatchBoard(client: SupabaseClient, from: string, to: string) {
  async function load(page: number) {
    const { data, error } = await client.rpc("admin_dispatch_board", {
      p_from: from, p_to: to, p_filter: null, p_page: page,
    });
    return error ? null : data as { total: number; jobs: DispatchJob[] } | null;
  }
  const first = await load(1);
  if (!first) return null;
  const jobs = [...first.jobs];
  const pages = Math.ceil(first.total / boardSize);
  for (let start = 2; start <= pages; start += parallelPages) {
    const group = await Promise.all(Array.from({ length: Math.min(parallelPages, pages - start + 1) }, (_, i) => load(start + i)));
    for (const result of group) {
      if (!result) return null;
      jobs.push(...result.jobs);
    }
  }
  return [...new Map(jobs.map(job => [job.id, job])).values()];
}

export function isOpenTrip(job: DispatchJob) {
  return !job.past && (job.status === "draft" || job.status === "scheduled" || job.status === "in_transit");
}

export function hasReviewedShortfall(job: DispatchJob) {
  return job.shortfall_reviewed === true && !job.fully_staffed && !job.conflicts && !job.assignment_conflict
    && job.assignment_count > 0 && job.pair_count === job.assignment_count
    && job.legacy_review_state !== "unverified";
}

export function tripNeedsAttention(job: DispatchJob, report: TripReport | undefined, now: number) {
  return isOpenTrip(job) && (job.conflicts || !!job.assignment_conflict
    || (!job.fully_staffed && !hasReviewedShortfall(job)) || !!report || tripOverdue(job, now));
}

export function matchesDispatchFilter(job: DispatchJob, filter: string) {
  if (job.past && Object.hasOwn(dispatchFilters, filter)) return false;
  switch (filter) {
    case "assigned": return job.assignment_count > 0;
    case "unassigned": return job.assignment_count === 0;
    case "partial": return job.assignment_count > 0 && (!job.fully_staffed || job.conflicts);
    case "full": return job.fully_staffed && !job.conflicts;
    case "conflicts": return job.conflicts;
    default: return true;
  }
}

export function upcomingTrips(jobs: DispatchJob[], reports: Map<string, TripReport>, filter: string, now: number) {
  return jobs.filter(job => matchesDispatchFilter(job, filter) && isOpenTrip(job) && !tripNeedsAttention(job, reports.get(job.id), now));
}

export function tripOverdue(job: DispatchJob, now: number) {
  return isOpenTrip(job) && job.status === "in_transit" && !!job.expected_end_at && Date.parse(job.expected_end_at) <= now;
}

export async function readTripReports(client: SupabaseClient, jobs: DispatchJob[]) {
  const assignmentJobs = new Map<string, string>();
  for (const job of jobs.filter(isOpenTrip)) {
    for (const pair of job.pairs) assignmentJobs.set(pair.id, job.id);
  }
  const assignments = [...assignmentJobs.keys()];
  const idsPerBatch = 75;
  const reports = new Map<string, TripReport>();
  let failed = false;

  for (let start = 0; start < assignments.length; start += idsPerBatch) {
    const ids = assignments.slice(start, start + idsPerBatch);
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await client.from("shuttle_issues")
        .select("assignment_id,kind,description,created_at").in("assignment_id", ids)
        .order("created_at", { ascending: false }).order("id", { ascending: false })
        .range(offset, offset + pageSize - 1);
      if (error) {
        failed = true;
        break;
      }
      for (const row of data as TripReport[]) {
        const jobId = assignmentJobs.get(row.assignment_id);
        if (!jobId) continue;
        const previous = reports.get(jobId);
        if (!previous || Date.parse(row.created_at) > Date.parse(previous.created_at)) reports.set(jobId, row);
      }
      if (data.length < pageSize) break;
    }
  }
  return { reports, failed };
}
