import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { DispatchResources, ResourceKind } from "./model";

export async function readDispatchResources(
  client: SupabaseClient, interval: { start: string; end: string },
  options?: { kind?: ResourceKind; resourceId?: string; excludeJobId?: string; signal?: AbortSignal },
) {
  const query = client.rpc("admin_dispatch_resources", {
    p_start: interval.start, p_end: interval.end,
    p_kind: options?.kind ?? null, p_id: options?.resourceId ?? null,
    p_exclude_job: options?.excludeJobId ?? null,
  });
  const { data, error } = await (options?.signal ? query.abortSignal(options.signal) : query);
  return error ? null : data as DispatchResources | null;
}
