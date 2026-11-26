import "server-only";
import { createPrivilegedClient } from "@/lib/auth/privileged-client";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ShuttleRoute } from "./routes";

const routeColumns = "id, estimated_duration_minutes, buffer_minutes, is_active, origin:shuttle_locations!shuttle_routes_origin_fkey(id,name,is_airport), destination:shuttle_locations!shuttle_routes_destination_fkey(id,name,is_airport)";

export async function activeShuttleRoutes(): Promise<ShuttleRoute[]> {
  const { data, error } = await createPrivilegedClient().from("shuttle_routes")
    .select(routeColumns)
    .eq("is_active", true).order("id");
  if (error) throw new Error("Shuttle routes could not be loaded.");
  return data as unknown as ShuttleRoute[];
}

export async function savedShuttleRoutes(client: SupabaseClient, ids: string[]): Promise<ShuttleRoute[]> {
  if (!ids.length) return [];
  const { data, error } = await client.from("shuttle_routes").select(routeColumns).in("id", ids);
  return error ? [] : data as unknown as ShuttleRoute[];
}
