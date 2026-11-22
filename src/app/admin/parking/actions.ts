"use server";

import { revalidatePath } from "next/cache";
import { checkAccess } from "@/lib/auth/authorize";
import { isCalendarDate } from "@/lib/parking/calendar";

export async function setParkingCapacity(_previous: { ok: boolean; message: string }, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return { ok: false, message: "Active admin access is required." };
  const type = form.get("type");
  const date = form.get("date");
  const capacity = form.get("capacity");
  if ((type !== "covered" && type !== "uncovered") || typeof date !== "string" || !isCalendarDate(date)
    || typeof capacity !== "string" || !/^\d{1,10}$/.test(capacity) || Number(capacity) > 2147483647) {
    return { ok: false, message: "Enter a valid date and a whole number of spaces." };
  }
  const { error } = await client.rpc("admin_set_parking_capacity", {
    p_type: type, p_date: date, p_capacity: Number(capacity),
  });
  if (error?.code === "PK002") {
    const time = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(error.details ?? "") ? " from " + error.details + " MYT" : "";
    return { ok: false, message: "Capacity change blocked. Confirmed reservations need more spaces" + time + "." };
  }
  if (error?.code === "PK001") return { ok: false, message: "Choose today or a future effective date." };
  if (error) {
    console.error("Parking capacity update failed", { code: error.code });
    return { ok: false, message: "Capacity could not be updated. Try again." };
  }
  revalidatePath("/admin/parking");
  revalidatePath("/admin");
  return { ok: true, message: "Parking capacity saved." };
}
