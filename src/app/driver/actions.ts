"use server";

import { revalidatePath } from "next/cache";
import { checkAccess } from "@/lib/auth/authorize";
import { formText, isUuid } from "@/lib/admin-bookings/input";
import { progressLabels } from "@/lib/driver/model";

export async function saveTripUpdate(assignment: string, form: FormData): Promise<{ error?: string; message?: string }> {
  const { client, status } = await checkAccess("driver");
  if (status !== 200 || !isUuid(assignment)) return { error: "This assignment is unavailable." };

  const operation = formText(form, "operation");
  let result;
  if (operation === "progress") {
    const progress = formText(form, "progress");
    if (!Object.hasOwn(progressLabels, progress)) return { error: "Choose a valid progress step." };
    result = await client.rpc("driver_update_progress", { p_assignment: assignment, p_progress: progress });
  } else if (operation === "issue") {
    const kind = formText(form, "kind");
    const description = formText(form, "description");
    if (!["delay", "problem"].includes(kind) || !description || description.length > 1000) {
      return { error: "Choose an issue type and describe what happened in 1 to 1,000 characters." };
    }
    result = await client.rpc("driver_report_issue", { p_assignment: assignment, p_kind: kind, p_description: description });
  } else {
    return { error: "Choose an update for this trip." };
  }

  if (result.error) {
    if (result.error.code === "DP001" || result.error.code === "42501") return { error: "This assignment changed or is unavailable. Check the refreshed schedule." };
    if (result.error.code === "DP002") return { error: "That progress step is no longer available. Check the refreshed trip status." };
    if (result.error.code === "DP003") return { error: "Enter a valid issue type and description." };
    console.error("Driver trip update failed", { code: result.error.code });
    return { error: "The update could not be saved. Try again." };
  }

  revalidatePath("/driver");
  revalidatePath("/admin");
  revalidatePath("/admin/dispatch");
  revalidatePath("/admin/bookings/[id]", "page");
  revalidatePath("/admin/drivers/[id]", "page");
  revalidatePath("/admin/vehicles");
  return { message: operation === "issue" ? "Issue sent to dispatch." : "Trip progress updated." };
}
