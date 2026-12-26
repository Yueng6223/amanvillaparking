"use server";

import { revalidatePath } from "next/cache";
import { checkAccess } from "@/lib/auth/authorize";
import { formText, isUuid } from "@/lib/admin-bookings/input";
import { isCalendarDate } from "@/lib/parking/calendar";

function validityDates(form: FormData) {
  const start = formText(form, "start");
  const end = formText(form, "end");
  return isCalendarDate(start) && isCalendarDate(end) && start <= end ? { start, end } : null;
}

export async function saveScheduledRate(id: string | null, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return { ok: false, message: "Administrator access is required." };
  const command = formText(form, "command") || "save";
  const toggling = command === "enable" || command === "disable";
  if ((id !== null && !isUuid(id)) || (toggling && !id)) return { ok: false, message: "Invalid scheduled rate." };
  const type = formText(form, "type");
  const name = formText(form, "name");
  const dates = validityDates(form);
  if (!toggling && (!dates || !name || name.length > 100 || (type !== "covered" && type !== "uncovered"))) {
    return { ok: false, message: "Enter a promotion name, parking type, and valid date range." };
  }
  const { error } = await client.rpc("admin_save_scheduled_parking_rate", {
    p_id: id, p_name: toggling ? null : name, p_type: toggling ? null : type,
    p_rate: toggling ? null : formText(form, "rate"), p_start: dates?.start ?? null, p_end: dates?.end ?? null,
    p_active: formText(form, "active") === "on", p_acknowledged: formText(form, "acknowledged") === "on", p_command: command,
  });
  if (error) return { ok: false, message: error.code === "PM001" ? "Enter a non-negative MYR rate with up to two decimal places."
    : ["PR001", "PR004", "PR007", "PR008"].includes(error.code) ? error.message : "The scheduled rate could not be saved." };
  revalidatePath("/admin/pricing");
  return { ok: true, message: "Scheduled rate saved." };
}

export async function saveRates(_previous: { ok: boolean; message: string }, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return { ok: false, message: "Administrator access is required." };
  const { error } = await client.rpc("admin_save_booking_rates", {
    p_covered: formText(form, "covered"), p_uncovered: formText(form, "uncovered"),
  });
  if (error) return { ok: false, message: error.code === "PM001"
    ? "Enter two non-negative MYR amounts with up to two decimal places." : "The rates could not be saved." };
  revalidatePath("/admin/pricing");
  return { ok: true, message: "Parking rates saved." };
}

export async function saveDiscount(id: string | null, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return { ok: false, message: "Administrator access is required." };
  const command = formText(form, "command");
  const deleting = command === "delete";
  const toggling = command === "enable" || command === "disable";
  if ((id !== null && !isUuid(id)) || ((deleting || toggling) && !id)) {
    return { ok: false, message: "Invalid discount tier." };
  }

  const min = formText(form, "min");
  const max = formText(form, "max");
  const saving = !deleting && !toggling;
  const mode = formText(form, "mode") || "percentage";
  if (saving && (mode !== "percentage" && mode !== "free_every_10" || mode === "free_every_10" && min !== "10")) {
    return { ok: false, message: "Every tenth day free requires a 10-day minimum." };
  }
  if (saving && (!/^\d{1,9}$/.test(min) || (max !== "" && !/^\d{1,9}$/.test(max)))) {
    return { ok: false, message: "Enter valid whole-day limits." };
  }
  const validity = formText(form, "validity") || "all_time";
  const dates = validity === "date_range" ? validityDates(form) : null;
  if (saving && validity === "date_range" && !dates) return { ok: false, message: "Enter a valid discount date range." };
  const { error } = await client.rpc("admin_save_long_stay_discount", {
    p_id: id, p_min: saving ? Number(min) : null, p_max: saving && max ? Number(max) : null,
    ...(saving ? { p_manual_only: formText(form, "manualOnly") === "on" } : {}),
    p_mode: mode, p_percentage: mode === "free_every_10" ? "0" : formText(form, "percentage"), p_active: formText(form, "active") === "on", p_delete: deleting,
    p_validity: validity, p_start: dates?.start ?? null, p_end: dates?.end ?? null, p_command: toggling ? command : "save",
  });
  if (error?.code === "PR003") return { ok: false, message: "This discount has been used. Disable it to retain its history." };
  if (error?.code === "PR007") return { ok: false, message: error.message };
  if (error) return { ok: false, message: ["PR004", "PM001"].includes(error.code)
    ? "Enter a valid day range and a percentage from 0 to 100." : "The discount could not be saved." };
  revalidatePath("/admin/pricing");
  return { ok: true, message: deleting ? "Discount deleted." : "Discount saved." };
}
