import "server-only";
import { createPrivilegedClient } from "@/lib/auth/privileged-client";
import type { ShuttleRoute } from "./routes";

export async function activeShuttleRoutes(): Promise<ShuttleRoute[]> {
  const { data, error } = await createPrivilegedClient().from("shuttle_routes")
    .select("id, estimated_duration_minutes, buffer_minutes, origin:shuttle_locations!shuttle_routes_origin_fkey(id,name,is_airport), destination:shuttle_locations!shuttle_routes_destination_fkey(id,name,is_airport)")
    .eq("is_active", true).order("id");
  if (error) throw new Error("Shuttle routes could not be loaded.");
  return data as unknown as ShuttleRoute[];
}
