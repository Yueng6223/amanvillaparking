import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { DriverSchedule } from "@/lib/driver/model";

export async function readDriverSchedule(client: SupabaseClient) {
  const { data, error, status } = await client.rpc("driver_portal_schedule");
  if (error) {
    if (error.code !== "42501") console.error("Driver schedule request failed", { status, code: error.code });
    return { schedule: null, denied: error.code === "42501" } as const;
  }
  return { schedule: data as DriverSchedule | null, denied: false } as const;
}
