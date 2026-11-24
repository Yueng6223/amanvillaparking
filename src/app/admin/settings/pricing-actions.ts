"use server";

import { revalidatePath } from "next/cache";
import { checkAccess } from "@/lib/auth/authorize";
import { formText, isUuid } from "@/lib/admin-bookings/input";

export async function saveRates(_previous: string, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return "Administrator access is required.";
  const { error } = await client.rpc("admin_save_booking_rates", {
    p_covered: formText(form, "covered"), p_uncovered: formText(form, "uncovered"),
  });
  if (error) return error.code === "PM001" ? "Enter two non-negative MYR amounts with up to two decimal places." : "The rates could not be saved.";
  revalidatePath("/admin/settings");
  return "Rates saved.";
}

export async function saveDiscount(id: string | null, _previous: string, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return "Administrator access is required.";
  const deleting = formText(form, "command") === "delete";
  const min = formText(form, "min");
  const max = formText(form, "max");
  if ((id && !isUuid(id)) || (deleting && !id) || (!deleting &&
    (!/^\d{1,9}$/.test(min) || (max !== "" && !/^\d{1,9}$/.test(max))))) {
    return "Enter valid whole-day limits.";
  }
  const { error } = await client.rpc("admin_save_long_stay_discount", {
    p_id: id, p_min: deleting ? null : Number(min), p_max: deleting || !max ? null : Number(max),
    p_percentage: formText(form, "percentage"), p_active: formText(form, "active") === "on", p_delete: deleting,
  });
  if (error?.code === "PR003") return "This discount has been used. Disable it to retain its history.";
  if (error) return ["PR004", "PM001"].includes(error.code)
    ? "Enter a valid day range and a percentage from 0 to 100." : "The discount could not be saved.";
  revalidatePath("/admin/settings");
  return deleting ? "Discount deleted." : "Discount saved.";
}
