"use server";

import { revalidatePath } from "next/cache";
import { checkAccess } from "@/lib/auth/authorize";
import { formText, isUuid } from "@/lib/admin-bookings/input";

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

  let min = formText(form, "min");
  let max = formText(form, "max");
  let percentage = formText(form, "percentage");
  let active = formText(form, "active") === "on";
  if (id && !deleting) {
    const { data: tier, error } = await client.from("long_stay_discounts")
      .select("min_days,max_days,percentage,active").eq("id", id).single();
    if (error || !tier) return { ok: false, message: "The discount could not be loaded. Refresh and try again." };
    if (!form.has("active")) active = tier.active;
    if (toggling) {
      min = String(tier.min_days);
      max = tier.max_days === null ? "" : String(tier.max_days);
      percentage = String(tier.percentage);
      active = command === "enable";
    }
  }
  if (!deleting && (!/^\d{1,9}$/.test(min) || (max !== "" && !/^\d{1,9}$/.test(max)))) {
    return { ok: false, message: "Enter valid whole-day limits." };
  }
  const { error } = await client.rpc("admin_save_long_stay_discount", {
    p_id: id, p_min: deleting ? null : Number(min), p_max: deleting || !max ? null : Number(max),
    p_percentage: percentage, p_active: active, p_delete: deleting,
  });
  if (error?.code === "PR003") return { ok: false, message: "This discount has been used. Disable it to retain its history." };
  if (error) return { ok: false, message: ["PR004", "PM001"].includes(error.code)
    ? "Enter a valid day range and a percentage from 0 to 100." : "The discount could not be saved." };
  revalidatePath("/admin/pricing");
  return { ok: true, message: deleting ? "Discount deleted." : "Discount saved." };
}
