"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, isUuid } from "@/lib/admin-bookings/input";
import { requirePageRole } from "@/lib/auth/authorize";
import type { SupabaseClient } from "@supabase/supabase-js";

const path = "/admin/routes";

function finish(status: string): never {
  revalidatePath(path);
  redirect(path + "?result=" + status);
}

export async function addLocation(form: FormData) {
  const client = await requirePageRole("admin");
  const name = formText(form, "name");
  if (!name || name.length > 120) finish("invalid");
  const { error } = await client.from("shuttle_locations").insert({
    name, is_airport: form.get("airport") === "on",
  });
  finish(error?.code === "23505" ? "duplicate" : error ? "error" : "saved");
}

function routeTiming(form: FormData) {
  const duration = formText(form, "duration");
  const buffer = formText(form, "buffer");
  if (!/^\d{1,4}$/.test(duration) || +duration < 1 || +duration > 1440
    || !/^\d{1,4}$/.test(buffer) || +buffer > 1440) return null;
  return { estimated_duration_minutes: Number(duration), buffer_minutes: Number(buffer) };
}

export async function saveRoute(form: FormData) {
  const client = await requirePageRole("admin");
  const origin = formText(form, "origin");
  const destination = formText(form, "destination");
  const timing = routeTiming(form);
  if (!timing || !isUuid(origin) || !isUuid(destination) || origin === destination) finish("invalid");
  const { error } = await client.from("shuttle_routes").insert({
    ...timing, origin, destination, is_active: form.get("active") === "on",
  });
  finish(error?.code === "23505" ? "duplicate" : error ? "error" : "saved");
}

async function updateRoute(client: SupabaseClient, id: string, patch: NonNullable<ReturnType<typeof routeTiming>> | { is_active: boolean }) {
  const { error } = await client.from("shuttle_routes").update(patch).eq("id", id).select("id").single();
  if (error) return { ok: false, message: "Changes could not be saved. Try again." };
  revalidatePath(path);
  return { ok: true, message: "Changes saved." };
}

export async function saveRouteTiming(id: string, form: FormData) {
  const client = await requirePageRole("admin");
  const timing = routeTiming(form);
  if (!isUuid(id) || !timing) return { ok: false, message: "Enter a valid duration and buffer in minutes." };
  return updateRoute(client, id, timing);
}

export async function setRouteActive(id: string, active: boolean) {
  const client = await requirePageRole("admin");
  if (!isUuid(id) || typeof active !== "boolean") return { ok: false, message: "Invalid route status." };
  return updateRoute(client, id, { is_active: active });
}
