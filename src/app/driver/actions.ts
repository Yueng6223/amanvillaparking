"use server";

import { revalidatePath } from "next/cache";
import { checkAccess } from "@/lib/auth/authorize";
import { formText, isUuid } from "@/lib/admin-bookings/input";
import { driverCopy, driverLanguage } from "@/lib/driver/copy";

export async function saveTripUpdate(assignment: string, form: FormData): Promise<{ error?: string; message?: string }> {
  const t = driverCopy[driverLanguage(form.get("language"))].updates;
  const { client, status } = await checkAccess("driver");
  if (status !== 200 || !isUuid(assignment)) return { error: t.unavailable };

  const operation = formText(form, "operation");
  let result;
  if (operation === "progress") {
    const progress = formText(form, "progress");
    if (progress !== "on_the_way" && progress !== "completed") return { error: t.invalidProgress };
    result = await client.rpc("driver_update_progress", { p_assignment: assignment, p_progress: progress });
  } else if (operation === "issue") {
    const kind = formText(form, "kind");
    const description = formText(form, "description");
    if (!["delay", "problem"].includes(kind) || !description || description.length > 1000) {
      return { error: t.invalidReport };
    }
    result = await client.rpc("driver_report_issue", { p_assignment: assignment, p_kind: kind, p_description: description });
  } else {
    return { error: t.invalidOperation };
  }

  if (result.error) {
    if (result.error.code === "DP001" || result.error.code === "42501") return { error: t.changed };
    if (result.error.code === "DP002") return { error: t.staleProgress };
    if (result.error.code === "DP003") return { error: t.invalidIssue };
    console.error("Driver trip update failed", { code: result.error.code });
    return { error: t.saveError };
  }

  revalidatePath("/driver");
  revalidatePath("/admin");
  revalidatePath("/admin/dispatch");
  revalidatePath("/admin/bookings/[id]", "page");
  revalidatePath("/admin/drivers/[id]", "page");
  revalidatePath("/admin/vehicles/[id]", "page");
  return { message: operation === "issue" ? t.issueSent : t.progressSaved };
}
