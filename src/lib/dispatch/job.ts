import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { DispatchJob } from "./model";

export async function readDispatchJob(client: SupabaseClient, id: string) {
  const record = await client.rpc("admin_dispatch_job_core", { p_job: id }).abortSignal(AbortSignal.timeout(5000));
  if (record.error?.code !== "PGRST202") {
    return record.error ? null : record.data as DispatchJob | null;
  }

  const signal = AbortSignal.timeout(5000);
  const [legacy, review] = await Promise.all([
    client.rpc("admin_dispatch_job", { p_job: id }).abortSignal(signal),
    client.from("shuttle_jobs").select("legacy_review_state").eq("id", id).abortSignal(signal).maybeSingle(),
  ]);
  return legacy.error || !legacy.data ? null : { ...legacy.data, legacy_review_state: review.data?.legacy_review_state } as DispatchJob;
}
