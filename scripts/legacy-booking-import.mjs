import { readFile, realpath, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { validateImport } from "./legacy-booking-source.mjs";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function importOptions(args) {
  const { values } = parseArgs({ args, options: {
    input: { type: "string" }, target: { type: "string" }, project: { type: "string" },
    operator: { type: "string" }, apply: { type: "boolean" }, "confirm-production": { type: "string" },
    "include-ended": { type: "boolean" }, "validate-only": { type: "boolean" }, "accept-checksum": { type: "string" },
    reconcile: { type: "string" }, rollback: { type: "string" }, "write-review": { type: "boolean" },
  } });
  const serverModes = [values.reconcile, values.rollback].filter(Boolean);
  if (serverModes.length > 1 || (serverModes.length && values["validate-only"]) || (values.reconcile && values.apply)
    || (values["validate-only"] && values.apply)) throw new Error("Select one operation");
  if (!values.input && !serverModes.length) throw new Error("--input is required");
  if (!values["validate-only"] && (!["staging", "production"].includes(values.target) || !/^[a-z0-9]{20}$/.test(values.project ?? ""))) {
    throw new Error("Choose --target staging or production and provide that project's --project reference");
  }
  if (values.rollback && !values.apply) throw new Error("Rollback requires --apply");
  if (values.apply && !uuid.test(values.operator ?? "")) throw new Error("--apply requires an active administrator's --operator UUID");
  if (values.apply && values.target === "production" && values["confirm-production"] !== values.project) {
    throw new Error("Production writes require --confirm-production with the exact target project reference");
  }
  if (serverModes.some(batch => !uuid.test(batch))) throw new Error("Invalid batch UUID");
  return values;
}

async function privateInput(file) {
  const folder = await realpath("import-data");
  const path = await realpath(file);
  const relativePath = relative(folder, path);
  if (!relativePath || relativePath.startsWith("..") || resolve(folder, relativePath) !== path
    || basename(path).toLowerCase() === "amanvilla_staff_review.csv") {
    throw new Error("Use the authoritative CSV inside import-data");
  }
  return { path, folder };
}

function targetClient(values) {
  const prefix = "LEGACY_" + values.target.toUpperCase();
  if (process.env[prefix + "_PROJECT_REF"] !== values.project) {
    throw new Error("The project reference does not match the configured target environment");
  }
  const other = values.target === "staging" ? "LEGACY_PRODUCTION_PROJECT_REF" : "LEGACY_STAGING_PROJECT_REF";
  if (process.env[other] === values.project) throw new Error("Staging and production must be separate projects");
  const key = process.env[prefix + "_SECRET_KEY"];
  if (!key?.startsWith("sb_secret_")) throw new Error("Set the target-specific Supabase server secret in a private environment file");
  return createClient("https://" + values.project + ".supabase.co", key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function rpc(client, operation, parameters) {
  const { data, error } = await client.rpc(operation, parameters);
  if (error) {
    const code = /^[A-Z0-9]{5,8}$/.test(error.code ?? "") ? " (" + error.code + ")" : "";
    throw new Error(operation + " failed" + code + ". Review the private Supabase logs for details.");
  }
  return data;
}

export async function main(args) {
  const options = importOptions(args);
  const target = options["validate-only"] ? "offline" : { environment: options.target, project: options.project };
  if (options.reconcile || options.rollback) {
    const client = targetClient(options);
    const batch = options.reconcile ?? options.rollback;
    const before = await rpc(client, "reconcile_legacy_booking_import", { p_batch: batch });
    console.log(JSON.stringify({ target, batch, before }, null, 2));
    if (options.rollback) {
      const removed = await rpc(client, "rollback_legacy_booking_import", { p_batch: batch, p_operator: options.operator });
      console.log(JSON.stringify({ batch, removed }));
    }
    return;
  }

  const { path, folder } = await privateInput(options.input);
  const bytes = await readFile(path);
  const { bookings, warnings, errors, ...summary } = validateImport(bytes);
  const flagCounts = {};
  for (const item of warnings) for (const flag of item.flags) flagCounts[flag] = (flagCounts[flag] ?? 0) + 1;
  console.log(JSON.stringify({ target, file: basename(path), ...summary,
    validated: errors.length ? null : bookings.length, reviewBookings: warnings.length, flagCounts, errors }, null, 2));
  if (errors.length) throw new Error("Source validation failed. Resolve all blocking errors before import");
  if (options["validate-only"]) return;

  const client = targetClient(options);
  const inspection = await rpc(client, "inspect_legacy_booking_import", { p_rows: bookings });
  const blockers = inspection.duplicate.length + inspection.changed.length + inspection.missingParkingRules.length
    + inspection.routes.filter(route => route.matches !== 1).length;
  console.log(JSON.stringify({ ...inspection, shuttle: undefined, shuttleReview: {
    unresolved: inspection.shuttle.filter(leg => leg.unresolved).length,
    potentialConflicts: inspection.shuttle.filter(leg => leg.potentialConflict).length,
    historical: inspection.shuttle.filter(leg => leg.historical).length,
    provisionallyFeasible: inspection.shuttle.filter(leg => leg.provisionalVehiclesAvailable !== null).length,
    lowerBounds: inspection.shuttle.reduce((counts, leg) => {
      const key = leg.passengerVehicleLowerBound ?? "unknown";
      counts[key] = (counts[key] ?? 0) + 1;
      return counts;
    }, {}),
  }, blockers }, null, 2));
  if (options["write-review"]) {
    const name = "legacy-review-" + summary.checksum.slice(0, 12) + ".json";
    await writeFile(join(folder, name), JSON.stringify({ warnings, inspection }, null, 2), { mode: 0o600 });
    console.log("Private review report: import-data/" + name);
  }
  if (blockers) throw new Error("Database preflight found blocking conflicts");
  if (!options.apply) return;
  if (options["accept-checksum"] !== summary.checksum) throw new Error("Pass the reviewed dry-run checksum using --accept-checksum");
  if (summary.ended.length && !options["include-ended"]) {
    throw new Error("Some scheduled parking periods have ended. Review the reported references and use --include-ended to keep all approved bookings");
  }

  const result = await rpc(client, "apply_legacy_booking_import", {
    p_rows: bookings, p_file: basename(path), p_checksum: summary.checksum, p_operator: options.operator,
  });
  console.log(JSON.stringify({ target, result }, null, 2));
  if (result.batch) {
    const report = await rpc(client, "reconcile_legacy_booking_import", { p_batch: result.batch });
    console.log(JSON.stringify({ reconciliation: report }, null, 2));
    if (report.bookings !== result.inserted || report.mismatches.length) {
      throw new Error("Import committed, but reconciliation found differences. Review the batch before proceeding");
    }
  }
}

if (process.argv[1] && import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Legacy migration operation failed");
    process.exitCode = 1;
  }
}
