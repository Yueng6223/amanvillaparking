"use server";

import { revalidatePath } from "next/cache";
import { formText, isUuid } from "@/lib/admin-bookings/input";
import { requirePageRole } from "@/lib/auth/authorize";
import { validAmount } from "@/lib/payments/money";
import type { SupabaseClient } from "@supabase/supabase-js";

const path = "/admin/shuttle";

function finish(error: { code: string } | null, duplicate: string, failure: string, success: string) {
  if (error) return { ok: false, message: error.code === "23505" ? duplicate : failure };
  revalidatePath(path);
  return { ok: true, message: success };
}

export async function addLocation(form: FormData) {
  const client = await requirePageRole("admin");
  const name = formText(form, "name");
  if (!name || name.length > 120) return { ok: false, message: "Enter a location name up to 120 characters." };
  const { error } = await client.from("shuttle_locations").insert({
    name, is_airport: form.get("airport") === "on",
  });
  return finish(error, "That location already exists.", "The location could not be saved.", "Location added.");
}

function routeSettings(form: FormData) {
  const duration = formText(form, "duration");
  const buffer = formText(form, "buffer");
  const fare = formText(form, "fare");
  if (!/^\d{1,4}$/.test(duration) || +duration < 1 || +duration > 1440
    || !/^\d{1,4}$/.test(buffer) || +buffer > 1440 || (fare !== "" && !validAmount(fare, true))) return null;
  return { estimated_duration_minutes: Number(duration), buffer_minutes: Number(buffer), fare_myr: fare || null };
}

export async function saveRoute(form: FormData) {
  const client = await requirePageRole("admin");
  const origin = formText(form, "origin");
  const destination = formText(form, "destination");
  const timing = routeSettings(form);
  if (!timing || !isUuid(origin) || !isUuid(destination) || origin === destination) {
    return { ok: false, message: "Choose two different locations and enter valid minutes and an optional MYR fare." };
  }
  const { error } = await client.from("shuttle_routes").insert({
    ...timing, origin, destination, is_active: form.get("active") === "on",
  });
  return finish(error, "That route already exists.", "The route could not be saved.", "Route added.");
}

async function updateRoute(client: SupabaseClient, id: string, patch: NonNullable<ReturnType<typeof routeSettings>> | { is_active: boolean }) {
  const { error } = await client.from("shuttle_routes").update(patch).eq("id", id).select("id").single();
  if (error) return { ok: false, message: "Changes could not be saved. Try again." };
  revalidatePath(path);
  revalidatePath("/admin/dispatch");
  return { ok: true, message: "Changes saved." };
}

export async function saveRouteSettings(id: string, form: FormData) {
  const client = await requirePageRole("admin");
  const timing = routeSettings(form);
  if (!isUuid(id) || !timing) return { ok: false, message: "Enter a valid duration, buffer, and optional MYR fare with up to two decimal places." };
  return updateRoute(client, id, timing);
}

export async function setRouteActive(id: string, active: boolean) {
  const client = await requirePageRole("admin");
  if (!isUuid(id) || typeof active !== "boolean") return { ok: false, message: "Invalid route status." };
  return updateRoute(client, id, { is_active: active });
}
