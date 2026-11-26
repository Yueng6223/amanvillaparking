"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { checkAccess } from "@/lib/auth/authorize";
import { formText, isUuid } from "@/lib/admin-bookings/input";
import { readDateTime } from "@/lib/booking/validation";
import { isCalendarDate } from "@/lib/parking/calendar";
import { resourceInterval, type ResourceKind } from "@/lib/resources/model";

type Result = { ok: boolean; message: string };

function failure(message: string): Result { return { ok: false, message }; }

function whole(value: string, min: number, max: number) {
  return /^\d{1,5}$/.test(value) && Number(value) >= min && Number(value) <= max ? Number(value) : null;
}

export async function manageResource(kind: ResourceKind, id: string | null, _previous: Result, form: FormData): Promise<Result> {
  const { status, client } = await checkAccess("admin");
  if (status !== 200) return failure("Active admin access is required.");
  if ((kind !== "driver" && kind !== "vehicle") || (id !== null && !isUuid(id))) return failure("Invalid resource.");

  const get = (key: string) => formText(form, key);
  const option = get("operation");
  let rpc: string;
  let params: Record<string, string | number | boolean | null>;
  const entry = get("entry") || null;
  if (entry && !isUuid(entry)) return failure("Invalid schedule entry.");

  if (option === "save") {
    const name = get("name");
    const active = get("active") === "on";
    if (!name || name.length > 120) return failure("Enter a valid name.");
    if (kind === "driver") {
      const phone = get("phone");
      const licence = get("licence");
      if (name.length < 2 || !licence || licence.length > 60
        || (phone && (!/^[+\d() .-]{6,30}$/.test(phone) || phone.replace(/\D/g, "").length < 6))) {
        return failure("Enter a valid driver name, licence and optional phone number.");
      }
      rpc = "admin_save_driver";
      params = { p_id: id, p_name: name, p_phone: phone || null, p_licence: licence, p_active: active };
    } else {
      const type = get("type");
      const plate = get("plate").toUpperCase().replace(/[\s-]/g, "");
      const passengers = whole(get("passengers"), 1, 32767);
      const suitcases = whole(get("suitcases"), 0, 32767);
      const small = form.has("smallSuitcases") ? whole(get("smallSuitcases"), 0, 32767) : undefined;
      if (!type || type.length > 80 || !/^(?=.*[A-Z])(?=.*\d)[A-Z0-9]{2,20}$/.test(plate)
        || passengers === null || suitcases === null || small === null) return failure("Check the vehicle type, plate and capacities.");
      rpc = "admin_save_shuttle_vehicle";
      params = { p_id: id, p_name: name, p_plate: plate, p_type: type, p_passengers: passengers, p_suitcases: suitcases, p_active: active };
      if (small !== undefined) params.p_small_suitcases = small;
    }
  } else if (option === "profile" && kind === "vehicle" && id) {
    const name = get("name");
    const seats = whole(get("passengers"), 1, 32767);
    const large = whole(get("suitcases"), 0, 32767);
    const small = whole(get("smallSuitcases"), 0, 32767);
    if (!name || name.length > 80 || seats === null || large === null || small === null) return failure("Check the profile name and capacities.");
    rpc = "admin_save_vehicle_capacity_profile";
    params = { p_vehicle: id, p_profile: entry, p_name: name, p_seats: seats, p_large: large, p_small: small, p_active: get("active") === "on" };
  } else if (option === "shift" && kind === "driver" && id) {
    const day = whole(get("day"), 0, 6);
    const start = get("shiftStart");
    const end = get("shiftEnd");
    const from = get("from");
    const to = get("to");
    const clock = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
    if (day === null || !clock.test(start) || (!clock.test(end) && end !== "24:00")
      || start.padEnd(8, ":00") === end.padEnd(8, ":00")
      || (from && !isCalendarDate(from)) || (to && !isCalendarDate(to)) || (from && to && from > to)) {
      return failure("Check the shift times and effective dates.");
    }
    rpc = "admin_save_driver_shift";
    params = { p_driver: id, p_id: entry, p_day: day, p_start: start, p_end: end, p_from: from || null, p_to: to || null, p_active: get("active") === "on" };
  } else if ((option === "block" || option === "cancelBlock") && id) {
    const cancelled = option === "cancelBlock";
    const interval = cancelled ? null : resourceInterval(readDateTime(key => form.get(key), "start"), readDateTime(key => form.get(key), "end"));
    const reason = get("reason");
    if (cancelled ? !entry : !interval || !reason || reason.length > 500) return failure("Enter a valid interval and reason.");
    rpc = "admin_save_resource_block";
    params = { p_kind: kind, p_resource: id, p_id: entry, p_start: interval?.start ?? null, p_end: interval?.end ?? null, p_reason: reason || null, p_cancel: cancelled };
  } else return failure("Invalid resource action.");

  const { data, error } = await client.rpc(rpc, params);
  if (error) {
    if (error.code === "23P01") return failure("This unavailable period overlaps an existing period for the same resource.");
    if (error.code === "23505") return failure("The licence, registration plate, or working rule already exists.");
    if (error.code === "23503" || error.code === "RS002") return failure("This resource or schedule entry could not be found.");
    if (error.code === "RS001") return failure("Check the resource details and schedule.");
    console.error("Resource update failed", { code: error.code });
    return failure("The change could not be saved. Try again.");
  }

  revalidatePath("/admin/shuttle");
  revalidatePath("/admin");
  revalidatePath("/admin/bookings");
  revalidatePath("/admin/bookings/[id]", "page");
  revalidatePath("/driver");
  const detailPath = kind === "driver" ? "/admin/drivers/" : "/admin/vehicles/";
  if (id) revalidatePath(detailPath + id);
  if (option === "save" && id === null && typeof data === "string" && isUuid(data)) {
    redirect(detailPath + data);
  }
  return { ok: true, message: option === "cancelBlock" ? "Unavailable period withdrawn." : "Changes saved." };
}
