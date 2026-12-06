"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Badge, Card, CardHeader } from "@/components/ui";
import { displayDate, parkingLabels } from "@/lib/admin-bookings/model";
import { formatMyr } from "@/lib/payments/money";
import type { BatchReport, ImportBatch, ImportIssue, ImportLeg, Mapping, Preview, PreviewRow, SourceKind } from "@/lib/legacy-import/model";

const endpoint = "/api/admin/legacy-import";
const input = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm";
const primary = "rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
const secondary = "rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50";
const sources = { register: "Booking Register", form: "Form Responses 1", schedule: "Shuttle Schedule" } as const;
const labels = { completed: "Completed", parked: "Parked", confirmed: "Confirmed", cancelled: "Cancelled" } as const;
const decisions = { ready: "Ready", blocked: "Blocked", existing: "Already imported", changed: "Changed existing booking", duplicate: "Duplicate" };
const routes = { ERL: "ERL Salak Tinggi", KLIA_T1: "KLIA Terminal 1", KLIA_T2: "KLIA Terminal 2" } as const;
const filters = ["All", "Completed", "Parked", "Confirmed", "Cancelled", "Paid", "Open", "Requires review", "Shuttle conflicts",
  "Missing information", "Duplicate records", "Previously imported"] as const;
const price = (amount: number | string | null | undefined) => amount == null ? "—" : formatMyr(typeof amount === "number" ? amount.toFixed(2) : amount);

function download(name: string, rows: (string | number)[][]) {
  const csv = rows.map(row => row.map(value => {
    const text = String(value);
    const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  }).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadIssues(rows: ImportIssue[], unmatched: Preview["supplementalWarnings"] = []) {
  download("legacy-import-validation.csv", [["Booking Register row", "Legacy ID", "Result", "Errors", "Warnings"],
    ...rows.filter(row => row.decision !== "ready" || row.warnings.length)
      .map(row => [row.row, row.legacyId, decisions[row.decision], row.errors.join(" | "), row.warnings.join(" | ")]),
    ...unmatched.flatMap(group => group.rows.map(row => ["", "", "Unmatched supplement", "", group.source + " row " + row]))]);
}

function StatGroup({ title, stats }: { title: string; stats: [string, ReactNode][] }) {
  return <Card className="p-4">
    <h3 className="font-semibold">{title}</h3>
    <dl className="mt-2 grid grid-cols-2 gap-3 text-sm">
      {stats.map(([label, amount]) => <div key={label}>
        <dt className="text-slate-600">{label}</dt><dd className="font-semibold tabular-nums">{amount}</dd>
      </div>)}
    </dl>
  </Card>;
}

function PreviewSummary({ preview }: { preview: Preview }) {
  const rows = preview.rows;
  const ready = rows.filter(row => row.decision === "ready");
  const count = (status: PreviewRow["status"]) => ready.filter(row => row.status === status).length;
  const bays = (status: PreviewRow["status"], type: PreviewRow["type"]) =>
    ready.filter(row => row.status === status && row.type === type).reduce((sum, row) => sum + row.quantity, 0);
  const trips = ready.flatMap(row => row.legs);
  const countTrips = (status: ImportLeg["status"], direction: ImportLeg["direction"]) => trips.filter(leg => leg.status === status && leg.direction === direction).length;
  const historical = ready.filter(row => row.status === "completed");
  const sum = (subset: PreviewRow[], amount: (row: PreviewRow) => string | number | undefined) =>
    price(subset.reduce((total, row) => total + Math.round(Number(amount(row) ?? 0) * 100), 0) / 100);
  return <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
    <StatGroup title="Bookings" stats={[
      ["Source rows", rows.length], ["Ready", ready.length], ["Completed", count("completed")], ["Parked", count("parked")],
      ["Upcoming", count("confirmed")], ["Cancelled", count("cancelled")],
      ["Requires review", rows.filter(row => row.warnings.length || row.decision === "blocked" || row.decision === "changed").length],
      ["Previously imported", rows.filter(row => row.decision === "existing" || row.decision === "changed").length],
      ["Duplicates", rows.filter(row => row.decision === "duplicate").length],
    ]} />
    <StatGroup title="Parking bays" stats={[
      ["Covered occupied", bays("parked", "covered")], ["Uncovered occupied", bays("parked", "uncovered")],
      ["Occupied total", bays("parked", "covered") + bays("parked", "uncovered")],
      ["Covered upcoming", bays("confirmed", "covered")], ["Uncovered upcoming", bays("confirmed", "uncovered")],
    ]} />
    <StatGroup title="Shuttle trips" stats={[
      ["Completed outbound", countTrips("completed", "departure")], ["Completed return", countTrips("completed", "return")],
      ["Upcoming outbound", countTrips("pending", "departure")], ["Upcoming return", countTrips("pending", "return")],
      ["Needs assignment", trips.filter(leg => leg.status === "pending" && !leg.driver).length],
      ["Capacity conflicts", trips.filter(leg => leg.conflict).length], ["Needs verification", trips.filter(leg => leg.unresolved).length],
    ]} />
    <StatGroup title="Financials" stats={[
      ["Historical parking", sum(historical, row => row.quote?.parking)], ["Historical shuttle fares", sum(historical, row => Number(row.quote?.departure ?? 0) + Number(row.quote?.returning ?? 0))],
      ["Historical discounts", sum(historical, row => row.quote?.discount)], ["Historical booking value", sum(historical, row => row.quote?.total)],
      ["Historical paid", sum(historical, row => row.paid)], ["Parked open value", sum(ready.filter(row => row.status === "parked"), row => row.quote?.total)],
      ["Upcoming open value", sum(ready.filter(row => row.status === "confirmed"), row => row.quote?.total)],
      ["Verified deposits", sum(ready.filter(row => row.status !== "completed"), row => row.paid)], ["Outstanding", sum(ready, row => row.outstanding)],
    ]} />
  </div>;
}

function match(row: PreviewRow, filter: typeof filters[number]) {
  if (filter === "All") return true;
  if (filter === "Paid") return row.status === "completed" && row.decision === "ready";
  if (filter === "Open") return row.status === "parked" || row.status === "confirmed";
  if (filter === "Requires review") return !!row.errors.length || !!row.warnings.length || row.decision === "changed";
  if (filter === "Shuttle conflicts") return row.legs.some(leg => leg.conflict);
  if (filter === "Missing information") return row.decision === "blocked" || row.legs.some(leg => leg.unresolved);
  if (filter === "Duplicate records") return row.decision === "duplicate";
  if (filter === "Previously imported") return row.decision === "existing" || row.decision === "changed";
  return row.status && labels[row.status] === filter;
}

type Corrections = Record<string, Record<string, string>>;
type ManualMaps = Partial<Record<SourceKind, Record<string, number>>>;

function PreviewBooking({ row, fields, edits, change }: {
  row: PreviewRow; fields: Record<string, string>; edits: Record<string, string>; change: (key: string, value: string) => void;
}) {
  return <details className="border-b border-slate-100 p-3">
    <summary className="cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-teal-700">
      <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold">{row.bookingReference || row.legacyId || "CSV row " + row.row}</span><span>{row.name}</span>
        <Badge tone={row.decision === "ready" ? "teal" : "amber"}>{decisions[row.decision]}</Badge>
        {row.status && <Badge>{labels[row.status]}</Badge>}
        {row.quote && <span className="font-semibold">{price(row.quote.total)}</span>}
      </span>
    </summary>
    <div className="mt-3 space-y-3 pl-2 text-sm">
      {row.bookingReference && row.bookingReference !== row.legacyId && <p>Original CSV booking ID {row.legacyId}</p>}
      <p>{row.type ? parkingLabels[row.type] : "Parking type unknown"} · {row.quantity} bays · {displayDate(row.start)} to {displayDate(row.end)}</p>
      <p>{row.vehicles.map(vehicle => [vehicle.plate, vehicle.model].filter(Boolean).join(" ")).filter(Boolean).join(", ") || "No identified vehicles"}</p>
      <p>Source booking status {row.source.corrected.status || "—"} · Source payment status {row.source.corrected.paymentStatus || "—"}</p>
      {row.quote && <div className="space-y-1 rounded-lg bg-slate-50 p-3">
        <p className="font-medium">Parking · {row.quote.days} billable days · {price(row.quote.parking)}</p>
        {row.quote.parkingGroups?.map(group => <p key={group.startsAt}>
          {group.firstDate} to {group.lastDate} · {group.days} days × {row.quantity} bays × {price(group.rate)} = {price(group.subtotal)}
        </p>)}
        <p>{Number(row.quote.discount) > 0 ? "Parking discount " + price(row.quote.discount) : "No verified historical discount applied"}</p>
        <p className="font-medium">Total {price(row.quote.total)} · Paid {price(row.paid)} · Outstanding {price(row.outstanding)} · {row.status === "completed" ? "Paid" : "Open"}</p>
      </div>}
      {row.legs.map(leg => <p key={leg.direction}>
        {leg.direction === "departure" ? "Outbound to" : "Return from"} {routes[leg.route as keyof typeof routes] ?? leg.route}
        {" · "}{displayDate(leg.pickup)} · {leg.status ?? "Unreviewed"} · {price(leg.charge)}
        {leg.vehicleCount != null && ` · ${leg.vehicleCount} vehicle(s)`}
        {" · "}{leg.passengers ?? "Unknown"} passengers · {leg.large ?? "Unknown"} large and {leg.small ?? "Unknown"} small bags
        {leg.unsizedBags != null && ` · ${leg.unsizedBags} bags without a size`}
      </p>)}
      {(row.errors.length > 0 || row.warnings.length > 0) && <ul className="list-disc space-y-1 pl-5">
        {row.errors.map((error, index) => <li className="text-red-800" key={"error" + index}>{error}</li>)}
        {row.warnings.map((warning, index) => <li className="text-amber-900" key={"warning" + index}>{warning}</li>)}
      </ul>}
      {(row.decision === "existing" || row.decision === "changed") ? <p className="text-slate-600">Existing bookings can be reviewed and edited from Bookings.</p>
        : <details>
          <summary className="cursor-pointer font-semibold text-teal-800">Correct this row</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {Object.entries(fields).map(([field, label]) => <label key={field}>
              {label}
              <input value={edits[field] ?? row.source.corrected[field] ?? ""} maxLength={1000}
                onChange={event => change(field, event.target.value)} className={input} />
            </label>)}
          </div>
        </details>}
    </div>
  </details>;
}

export function LegacyImport({ initialHistory }: { initialHistory: ImportBatch[] }) {
  const upload = useRef<HTMLFormElement>(null);
  const [cutoff, setCutoff] = useState("");
  const [mapping, setMapping] = useState<Mapping>();
  const [maps, setMaps] = useState<ManualMaps>({});
  const [corrections, setCorrections] = useState<Corrections>({});
  const [preview, setPreview] = useState<Preview>();
  const [filter, setFilter] = useState<typeof filters[number]>("All");
  const [page, setPage] = useState(1);
  const [fresh, setFresh] = useState(false);
  const [job, setJob] = useState<"preview" | "apply" | "rollback" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState(initialHistory);
  const [result, setResult] = useState<BatchReport>();
  const [confirm, setConfirm] = useState("");
  const [subset, setSubset] = useState(false);
  const [acknowledge, setAcknowledge] = useState(false);
  const matches = preview?.rows.filter(row => match(row, filter)) ?? [];
  const last = Math.max(1, Math.ceil(matches.length / 20));
  const blocked = preview?.rows.some(row => !["ready", "existing"].includes(row.decision));
  const warnings = preview?.rows.some(row => row.decision === "ready" && row.warnings.length) || !!preview?.supplementalWarnings.length;

  async function send(mode: "preview" | "apply" | "rollback", data: FormData) {
    if (job) return;
    setJob(mode); setError(""); setNotice("");
    data.set("mode", mode);
    try {
      const response = await fetch(endpoint, { method: "POST", body: data });
      const payload = await response.json();
      if (payload.mapping) setMapping(payload.mapping);
      if (!response.ok) { setError(payload.error || "The operation could not be completed."); return; }
      if (mode === "preview") {
        setPreview(payload); setFresh(true); setPage(1); setConfirm(""); setAcknowledge(false); setSubset(false); setResult(undefined);
        return;
      }
      setFresh(false); setConfirm("");
      if (mode === "apply") {
        setResult(payload.report);
        setNotice(`${payload.report.inserted} bookings imported · ${payload.report.skipped} skipped · ${payload.report.failed} excluded.`);
      } else setNotice(`${payload.removed} bookings rolled back.`);
      const list = await fetch(endpoint, { cache: "no-store" });
      if (list.ok) setHistory((await list.json()).batches);
    } catch { setError("Could not complete the request. Check the connection and import history before retrying."); }
    finally { setJob(null); }
  }

  function run(event: FormEvent, mode: "preview" | "apply") {
    event.preventDefault();
    if (!upload.current || !upload.current.reportValidity()) return;
    if (mode === "apply" && (!preview || !fresh || confirm !== "IMPORT")) return;
    const data = new FormData(upload.current);
    data.set("mapping", JSON.stringify(maps));
    data.set("corrections", JSON.stringify(corrections));
    if (mode === "apply" && preview) {
      data.set("cutoff", preview.cutoff); data.set("reviewedAt", preview.reviewedAt); data.set("checksum", preview.checksum);
      data.set("confirm", confirm);
      if (subset) data.set("subset", "on");
      if (acknowledge) data.set("acknowledge", "on");
    }
    void send(mode, data);
  }

  function correctedDataset() {
    if (!preview) return;
    const fields = Object.entries(preview.mapping.register.fields);
    download("legacy-booking-register-corrected.csv", [fields.map(([, label]) => label),
      ...preview.rows.map(row => fields.map(([field]) => row.source.corrected[field] ?? ""))]);
  }

  return <div className="space-y-5">
    <Card>
      <CardHeader title="Upload source files" description="Use UTF-8 CSV files exported from the original sheet. The original workbook stays intact." />
      <form ref={upload} onSubmit={event => run(event, "preview")} className="space-y-4 p-4" onChange={() => setFresh(false)}>
        <fieldset disabled={!!job} className="grid gap-3 md:grid-cols-2">
          {(Object.entries(sources) as [SourceKind, string][]).map(([key, title]) => <label key={key} className="text-sm font-medium">
            {title}{key !== "register" && " (optional)"}
            <input type="file" accept=".csv,text/csv" className={input} name={key} required={key === "register"}
              onChange={() => { setMapping(undefined); setMaps({}); setCorrections({}); setPreview(undefined); }} />
          </label>)}
          <label className="text-sm font-medium">Migration cutoff (Malaysia time)
            <input type="datetime-local" value={cutoff} name="cutoff" className={input} onChange={event => setCutoff(event.target.value)} />
            <span className="text-xs text-slate-600">Leave blank to use the current time when preview starts.</span>
          </label>
        </fieldset>
        {mapping && <details>
          <summary className="cursor-pointer text-sm font-medium text-teal-800">Review column mappings</summary>
          <div className="mt-3 space-y-3">
            {(Object.keys(sources) as SourceKind[]).filter(key => mapping[key].headers.length).map(key => <fieldset disabled={!!job}
              key={key} className="rounded-lg border p-3">
              <legend className="px-1 text-sm font-semibold">{sources[key]}</legend>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {Object.entries(mapping[key].fields).map(([field, label]) => <label key={field} className="text-xs">
                  {label}
                  <select className={input} value={maps[key]?.[field] ?? mapping[key].mapping[field]} onChange={event => {
                    setMaps(current => ({ ...current, [key]: { ...current[key], [field]: Number(event.target.value) } }));
                    setFresh(false);
                  }}>
                    <option value={-1}>Unmapped</option>
                    {mapping[key].headers.map((header, index) => <option key={index} value={index}>{index + 1} · {header || "Blank header"}</option>)}
                  </select>
                </label>)}
              </div>
            </fieldset>)}
          </div>
        </details>}
        <button className={primary} disabled={!!job}>{job === "preview" ? "Calculating preview…" : "Run dry run"}</button>
      </form>
    </Card>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {notice && <p role="status" className="rounded-lg bg-teal-50 p-3 text-sm text-teal-900">{notice}</p>}
    {preview && <>
      <p className="text-sm"><strong>Preview cutoff</strong> {displayDate(preview.cutoff)} MYT · Reviewed {displayDate(preview.reviewedAt)} MYT</p>
      <PreviewSummary preview={preview} />
      {!!preview.ignoredPlaceholders && <p className="text-sm text-slate-600">
        Skipped {preview.ignoredPlaceholders} empty Booking Register template rows.
      </p>}
      {preview.supplementalWarnings.map(group => <p className="text-sm text-amber-900" key={group.source}>
        {group.rows.length} unmatched {group.source} rows. Download the validation report to locate them.
      </p>)}
      <Card>
        <CardHeader title="Booking preview" description="Open a row to inspect charges, warnings or correct its values."
          action={<div className="flex flex-wrap gap-2">
            <button type="button" className={secondary} onClick={() => downloadIssues(preview.rows, preview.supplementalWarnings)}>Download validation report</button>
            <button type="button" className={secondary} onClick={correctedDataset}>Download corrected CSV</button>
          </div>} />
        <fieldset className="px-3" disabled={!!job}>
          <label className="my-3 block max-w-xs text-sm">Filter preview
            <select className={input} value={filter} onChange={event => { setFilter(event.target.value as typeof filter); setPage(1); }}>
              {filters.map(label => <option key={label}>{label}</option>)}
            </select>
          </label>
          {matches.slice((page - 1) * 20, page * 20).map(row => <PreviewBooking key={row.row} row={row}
            fields={preview.mapping.register.fields} edits={corrections[row.row] ?? {}} change={(field, value) => {
              setCorrections(current => ({ ...current, [row.row]: { ...current[row.row], [field]: value } }));
              setFresh(false);
            }} />)}
          {!matches.length && <p className="py-3 text-sm">No rows match this filter.</p>}
          <div className="flex flex-wrap items-center gap-2 p-3 text-sm">
            <button type="button" className={secondary} onClick={() => setPage(page - 1)} disabled={page === 1}>Previous</button>
            <span>Page {page} of {last} · {matches.length} rows</span>
            <button type="button" className={secondary} onClick={() => setPage(page + 1)} disabled={page === last}>Next</button>
          </div>
        </fieldset>
      </Card>
      <Card>
        <CardHeader title="Confirm import" description="The reviewed preview expires after 30 minutes." />
        <form className="space-y-3 p-4 text-sm" onSubmit={event => run(event, "apply")}>
          <fieldset disabled={!!job} className="space-y-3">
            {blocked && <label className="block"><input type="checkbox" checked={subset} onChange={event => setSubset(event.target.checked)} /> Import only ready rows and record exclusions</label>}
            {warnings && <label className="block"><input type="checkbox" checked={acknowledge} onChange={event => setAcknowledge(event.target.checked)} /> I reviewed the warnings and operational conflicts</label>}
            {!fresh && <p role="status">Run the dry run again before importing updated data.</p>}
            <label className="block max-w-xs">Type IMPORT to confirm<input value={confirm} onChange={event => setConfirm(event.target.value)} className={input} /></label>
          </fieldset>
          <button type="submit" className={primary} disabled={!!job || !fresh || confirm !== "IMPORT" || (blocked && !subset) || (warnings && !acknowledge)}>
            {job === "apply" ? "Importing booking batch…" : "Import reviewed bookings"}
          </button>
          {result?.batch && <p>Batch {result.batch}</p>}
        </form>
      </Card>
    </>}
    <Card>
      <CardHeader title="Import history" />
      {!history.length && <p className="p-4 text-sm">No import batches found.</p>}
      {history.map(batch => <details className="border-b border-slate-100 p-4 text-sm" key={batch.id}>
        <summary className="flex cursor-pointer flex-wrap gap-3">
          <strong>{batch.source_file}</strong> {displayDate(batch.imported_at)} MYT · {batch.booking_count} imported
          <Badge tone={batch.rolled_back_at ? "slate" : "teal"}>{batch.rolled_back_at ? "Rolled back" : "Imported"}</Badge>
        </summary>
        <div className="mt-2 space-y-2">
          <p>Batch {batch.id} · Administrator {batch.operator ?? "Unknown"}</p>
          <p>Cutoff {displayDate(batch.cutoff_at)} MYT</p>
          {batch.report && <>
            <p>{batch.report.sourceCount} source rows · {batch.report.skipped} skipped · {batch.report.failed} excluded · {batch.report.review} requiring review</p>
            <p>Historical booking value {price(batch.report.historicalValue)} · Historical paid {price(batch.report.historicalPaid)}</p>
            {!!batch.report.historicalRevenueByCheckout?.length && <details>
              <summary className="cursor-pointer font-medium text-teal-800">Historical revenue by checkout date</summary>
              <p className="my-2 text-slate-600">Booking value attributed to checkout dates. Actual cash collection dates are unknown.</p>
              <dl className="space-y-1">
                {batch.report.historicalRevenueByCheckout.map(item => <div key={item.day} className="flex max-w-sm justify-between gap-3">
                  <dt>{item.day} · {item.bookings} bookings</dt><dd>{price(item.value)}</dd>
                </div>)}
              </dl>
            </details>}
            <button type="button" className={secondary} onClick={() => downloadIssues(batch.report?.issues ?? [])}>Download batch report</button>
          </>}
          {!batch.rolled_back_at && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            data.set("batch", batch.id);
            if (data.get("confirmation") !== batch.id) { setError("Type the batch ID exactly to confirm rollback."); return; }
            void send("rollback", data);
          }}>
            <label className="block w-full max-w-sm">Type the batch ID to confirm removal of unmodified imported bookings
              <input className={input} name="confirmation" required />
            </label>
            <button className="rounded-lg border border-red-300 px-3 py-2 font-semibold text-red-800 disabled:opacity-50" disabled={!!job}>
              {job === "rollback" ? "Rolling back…" : "Roll back batch"}
            </button>
          </form>}
        </div>
      </details>)}
    </Card>
  </div>;
}
