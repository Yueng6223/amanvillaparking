import { revalidatePath } from "next/cache";
import { privateCacheControl } from "@/lib/auth/access";
import { checkAccess } from "@/lib/auth/authorize";
import { isUuid } from "@/lib/admin-bookings/input";
import { legacyTimestamp, maxFileBytes, normalizeLegacyUploads } from "@/lib/legacy-import/source.mjs";

const headers = { "Cache-Control": privateCacheControl };
const maxBody = 4_000_000;
const kinds = ["register", "form", "schedule"] as const;
const json = (body: object, status = 200) => Response.json(body, { status, headers });

async function boundedForm(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("multipart/form-data;") || !request.body) {
    throw new Error("Upload the register as a CSV file.");
  }
  if (Number(request.headers.get("content-length")) > maxBody) throw new Error("The upload is too large.");
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBody);
  let length = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (length + chunk.value.length > maxBody) {
      await reader.cancel();
      throw new Error("The upload is too large.");
    }
    bytes.set(chunk.value, length);
    length += chunk.value.length;
  }
  try {
    return await new Response(bytes.subarray(0, length), { headers: request.headers }).formData();
  } catch {
    throw new Error("The upload could not be read.");
  }
}

function objectField(form: FormData, key: string) {
  const raw = form.get(key);
  if (!raw) return {};
  const value = typeof raw === "string" ? JSON.parse(raw) : null;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid column mappings or corrections.");
  return value;
}

function refreshAdmin() {
  for (const path of ["/admin", "/admin/bookings", "/admin/parking", "/admin/dispatch", "/admin/payments", "/driver"]) {
    revalidatePath(path);
  }
}

export async function GET() {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return json({ error: "Active admin access required." }, status);
  const { data, error } = await client.rpc("admin_legacy_import_history");
  if (error) return json({ error: "Import history could not be loaded." }, 503);
  return json({ batches: data });
}

export async function POST(request: Request) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return json({ error: "Active admin access required." }, status);
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  const requestOrigin = url.protocol + "//" + request.headers.get("host");
  if (!origin || (origin !== url.origin && origin !== requestOrigin && origin !== process.env.APP_ORIGIN?.replace(/\/$/, ""))) {
    return json({ error: "Invalid request origin." }, 403);
  }
  let form: FormData;
  try { form = await boundedForm(request); }
  catch (error) { return json({ error: error instanceof Error ? error.message : "Invalid upload." }, 400); }
  const mode = form.get("mode");
  if (mode === "rollback") {
    const id = form.get("batch");
    const confirmation = form.get("confirmation");
    if (typeof id !== "string" || !isUuid(id) || confirmation !== id) return json({ error: "Type the batch ID to confirm rollback." }, 400);
    const { error, data } = await client.rpc("admin_rollback_legacy_history", { p_batch: id, p_confirm: confirmation });
    if (error) return json({ error: error.code === "LI003" || error.code === "P0001" ? error.message : "Rollback could not be completed safely." }, 409);
    refreshAdmin();
    return json({ removed: data });
  }
  if (mode !== "preview" && mode !== "apply") return json({ error: "Invalid import operation." }, 400);
  let normalized: ReturnType<typeof normalizeLegacyUploads>;
  let filename = "";
  const cutoffInput = form.get("cutoff");
  const cutoff = typeof cutoffInput === "string" && cutoffInput ? legacyTimestamp(cutoffInput) : new Date().toISOString();
  if (!cutoff) return json({ error: "Enter a valid Malaysia cutoff timestamp." }, 400);
  try {
    const files: Partial<Record<typeof kinds[number], Uint8Array>> = {};
    for (const key of kinds) {
      const file = form.get(key);
      if (!(file instanceof File) || !file.size) continue;
      if (!file.name.toLowerCase().endsWith(".csv") || file.size > maxFileBytes) {
        return json({ error: "Upload CSV files no larger than 1 MB each." }, 400);
      }
      if (key === "register") filename = file.name.slice(0, 200);
      files[key] = new Uint8Array(await file.arrayBuffer());
    }
    if (!files.register) return json({ error: "Upload the Booking Register CSV first." }, 400);
    normalized = normalizeLegacyUploads(files, objectField(form, "mapping"), objectField(form, "corrections"));
  } catch {
    return json({ error: "Check CSV quoting, UTF-8 encoding, file size, and column mappings." }, 400);
  }
  const { rows, missing, mapping, supplementalWarnings, ignoredPlaceholders } = normalized;
  if (missing.length) return json({ error: "Map the booking ID, customer name and submission timestamp columns.", mapping }, 422);
  if (!rows.length) return json({ error: "The Booking Register contains no data rows.", mapping }, 400);
  if (mode === "preview") {
    const { data, error } = await client.rpc("admin_preview_legacy_history", { p_rows: rows, p_cutoff: cutoff });
    if (error) {
      if (error.code === "LI001") return json({ error: error.message }, 422);
      const code = /^[A-Z0-9]{5,8}$/.test(error.code) ? error.code : "UNKNOWN";
      console.error("Legacy import preview failed", { code, rows: rows.length });
      if (code === "PGRST202" || code === "42883") {
        return json({ error: "The preview function is unavailable. Check that the connected Supabase project has the legacy-import migrations.", code }, 503);
      }
      if (code === "57014" || code === "504") {
        return json({ error: "Supabase timed out while calculating the preview. Check that migration 202612060041 is applied before trying again.", code }, 504);
      }
      return json({ error: `Supabase could not calculate the preview (reference ${code}). Check the server logs for the database error.`, code }, 503);
    }
    return json({ ...data, mapping, supplementalWarnings, ignoredPlaceholders });
  }
  const checksum = form.get("checksum");
  const reviewedAt = form.get("reviewedAt");
  if (form.get("confirm") !== "IMPORT" || typeof checksum !== "string" || !/^[a-f0-9]{64}$/.test(checksum)
    || typeof reviewedAt !== "string" || !legacyTimestamp(reviewedAt) || !cutoffInput) {
    return json({ error: "Run the preview and type IMPORT to confirm." }, 400);
  }
  const { data, error } = await client.rpc("admin_apply_legacy_history", {
    p_rows: rows, p_cutoff: cutoff, p_reviewed_at: reviewedAt, p_checksum: checksum, p_file: filename,
    p_allow_subset: form.get("subset") === "on", p_acknowledge: form.get("acknowledge") === "on",
  });
  if (error?.code === "23505" && error.message === "The CSV booking number is already reserved for another booking") {
    return json({ error: "A CSV booking number was claimed after your preview. Run the dry run again." }, 409);
  }
  if (error) return json({ error: ["LI001", "LI002"].includes(error.code) ? error.message
    : "The transaction could not be applied. No partial import was saved. Check the preview and try again." }, 409);
  refreshAdmin();
  return json({ report: data });
}
