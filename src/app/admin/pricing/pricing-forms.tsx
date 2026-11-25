"use client";

import { useActionState, useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { CarFront, Pencil, Plus, Warehouse } from "lucide-react";
import { Badge, Card } from "@/components/ui";
import { formatMyr } from "@/lib/payments/money";
import { saveDiscount, saveRates } from "./pricing-actions";

const input = "mt-1 block min-h-10 w-full rounded-lg border border-slate-300 px-3";
const button = "inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-teal-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60";
const secondary = "inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-60";
const dialogStyle = "fixed inset-0 m-auto max-h-[90dvh] w-[92vw] max-w-[30rem] overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-950/50";

export type Rates = { covered: number; uncovered: number };
export type Discount = { id: string; min_days: number; max_days: number | null; percentage: number; active: boolean };

const rateFields = { covered: "Covered", uncovered: "Uncovered" } as const;
const rateKeys = ["covered", "uncovered"] as const;
const rateIcons = { covered: Warehouse, uncovered: CarFront };

export function ParkingRates({ rates }: { rates: Rates | null }) {
  const [result, action, pending] = useActionState(saveRates, { ok: false, message: "" });
  const [draft, setDraft] = useState({ covered: "", uncovered: "" });
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (result.ok) dialog.current?.close(); }, [result]);

  return <Card className="space-y-3 p-4 sm:px-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold text-slate-900">Parking rates</h2>
      <button type="button" className={secondary} onClick={() => {
        setDraft({ covered: rates ? String(rates.covered) : "", uncovered: rates ? String(rates.uncovered) : "" });
        dialog.current?.showModal();
      }}><Pencil size={14} aria-hidden="true" />Edit rates</button>
    </div>
    <dl className="grid gap-2 sm:grid-cols-2 sm:gap-3">
      {rateKeys.map(key => {
        const Icon = rateIcons[key];
        return <div key={key} className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5 sm:px-4">
          <dt className="flex items-center gap-2 text-sm font-medium text-slate-700">
            <Icon size={16} className="text-teal-800" aria-hidden="true" />{rateFields[key]}
          </dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span className="text-lg font-semibold tabular-nums text-slate-950">{rates ? formatMyr(String(rates[key])) : "Rate not set"}</span>
            {rates && <span className="text-sm text-slate-600">per vehicle per day</span>}
          </dd>
        </div>;
      })}
    </dl>
    <p className="text-sm text-slate-600">Parking is charged per vehicle, per 24-hour period, rounded up.</p>
    {result.ok && <p role="status" className="text-sm text-teal-800">{result.message}</p>}
    <dialog ref={dialog} aria-labelledby="parking-rate-editor-heading"
      className={dialogStyle}
      onCancel={event => { if (pending) event.preventDefault(); }}>
      <form action={action} className="space-y-4">
        <h3 id="parking-rate-editor-heading" className="font-semibold">Edit parking rates</h3>
        <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
          {rateKeys.map(key => <label className="text-sm font-medium" key={key}>
            {rateFields[key]} per day (MYR)
            <input name={key} type="number" className={input} step="0.01" min="0" max="9999999999.99" required value={draft[key]}
              onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
          </label>)}
        </fieldset>
        {!result.ok && result.message && !pending && <p role="alert" className="text-sm text-red-700">{result.message}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={pending} className={secondary}
            onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" disabled={pending} className={button}>{pending ? "Saving…" : "Save rates"}</button>
        </div>
      </form>
    </dialog>
  </Card>;
}

type DiscountResult = Awaited<ReturnType<typeof saveDiscount>>;

const emptyDraft = { id: null as string | null, min: "", max: "", percentage: "", active: true };
const overlapNote = "Active tiers overlap. The highest eligible discount applies.";
const actionClass = "min-h-8 rounded-md px-1.5 font-medium disabled:opacity-60 sm:px-2";
const rowButton = actionClass + " text-teal-800 hover:bg-teal-50";
const cellClass = "px-2 py-2 align-middle sm:px-5";

function duration(tier: Discount) {
  if (tier.max_days === null) return tier.min_days + "+ days";
  if (tier.min_days === tier.max_days) return tier.min_days + (tier.min_days === 1 ? " day" : " days");
  return tier.min_days + "–" + tier.max_days + " days";
}

function rangesOverlap(firstMin: number, firstMax: number | null, second: Discount) {
  return firstMin <= (second.max_days ?? Infinity) && second.min_days <= (firstMax ?? Infinity);
}

export function Discounts({ tiers }: { tiers: Discount[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(emptyDraft);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DiscountResult | null>(null);
  const [pending, run] = useTransition();
  const active = tiers.filter(tier => tier.active);
  const overlapping = active.some((tier, index) => active.slice(index + 1).some(other =>
    rangesOverlap(tier.min_days, tier.max_days, other)));
  const min = Number(draft.min);
  const max = draft.max === "" ? null : Number(draft.max);
  const overlapsDraft = draft.active && Number.isInteger(min) && min >= 1
    && (max === null || (Number.isInteger(max) && max >= min)) && active.some(tier =>
      tier.id !== draft.id && rangesOverlap(min, max, tier));

  function openEditor(tier?: Discount) {
    setDraft(tier ? {
      id: tier.id,
      min: String(tier.min_days),
      max: tier.max_days === null ? "" : String(tier.max_days),
      percentage: String(tier.percentage),
      active: tier.active,
    } : emptyDraft);
    setError("");
    setResult(null);
    dialog.current?.showModal();
  }

  function saveTier(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (max !== null && max < min) {
      setError("Maximum billable days must be at least the minimum.");
      return;
    }
    const data = new FormData(event.currentTarget);
    data.set("active", draft.active ? "on" : "off");
    setError("");
    run(async () => {
      const response = await saveDiscount(draft.id, data);
      if (!response.ok) {
        setError(response.message);
        return;
      }
      dialog.current?.close();
      setResult(response);
    });
  }

  function updateTier(tier: Discount, command: "enable" | "disable" | "delete") {
    if (command === "delete" && !window.confirm("Delete the " + duration(tier) + " discount tier?")) return;
    const data = new FormData();
    data.set("command", command);
    setResult(null);
    run(async () => setResult(await saveDiscount(tier.id, data)));
  }

  const addButton = <button type="button" className={button} disabled={pending} aria-haspopup="dialog" onClick={() => openEditor()}>
    <Plus size={16} aria-hidden="true" />Add discount
  </button>;

  return <Card>
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-4 py-3.5 sm:px-5">
      <div>
        <h2 id="discounts-heading" className="font-semibold text-slate-900">Long-stay discounts</h2>
        <p className="mt-0.5 text-sm text-slate-600">The highest eligible discount applies to parking charges only.</p>
      </div>
      {tiers.length > 0 && addButton}
    </div>
    {overlapping && <p role="status" className="px-4 pb-3 text-sm text-amber-800 sm:px-5">{overlapNote}</p>}
    {result && <p role={result.ok ? "status" : "alert"} className={"px-4 pb-3 text-sm sm:px-5 " + (result.ok ? "text-teal-800" : "text-red-700")}>
      {result.message}
    </p>}
    {tiers.length ? <table aria-labelledby="discounts-heading" className="w-full border-t border-slate-200 text-left text-sm">
      <thead className="bg-slate-50 text-xs text-slate-600">
        <tr>
          <th scope="col" aria-sort="ascending" className={cellClass + " font-medium"}>Parking duration</th>
          <th scope="col" className={cellClass + " font-medium"}>
            Discount<span className="sr-only sm:not-sr-only"> percentage</span>
          </th>
          <th scope="col" className={cellClass + " font-medium"}>Status</th>
          <th scope="col" className={cellClass + " font-medium sm:text-right"}>Actions</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {tiers.map(tier => <tr key={tier.id}>
          <th scope="row" className={cellClass + " wrap-anywhere font-medium text-slate-900"}>{duration(tier)}</th>
          <td className={cellClass + " tabular-nums"}>{tier.percentage}%</td>
          <td className={cellClass}><Badge tone={tier.active ? "teal" : "slate"}>{tier.active ? "Active" : "Inactive"}</Badge></td>
          <td className={cellClass}>
            <div className="flex flex-wrap gap-x-1 text-xs sm:justify-end sm:text-sm">
              <button type="button" className={rowButton} disabled={pending} aria-haspopup="dialog"
                aria-label={"Edit " + duration(tier) + " discount"} onClick={() => openEditor(tier)}>Edit</button>
              <button type="button" className={rowButton} disabled={pending} onClick={() => updateTier(tier, tier.active ? "disable" : "enable")}
                aria-label={(tier.active ? "Disable " : "Enable ") + duration(tier) + " discount"}>
                {tier.active ? "Disable" : "Enable"}
              </button>
              <button type="button" className={actionClass + " text-red-700 hover:bg-red-50"} disabled={pending} aria-label={"Delete " + duration(tier) + " discount"}
                onClick={() => updateTier(tier, "delete")}>Delete</button>
            </div>
          </td>
        </tr>)}
      </tbody>
    </table> : <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-4 sm:px-5">
      <p className="text-sm text-slate-600">No discount tiers have been saved.</p>
      {addButton}
    </div>}
    <dialog ref={dialog} aria-labelledby="discount-editor-heading" className={dialogStyle}
      onCancel={event => { if (pending) event.preventDefault(); }}>
      <form method="post" onSubmit={saveTier} className="space-y-4">
        <h3 id="discount-editor-heading" className="text-lg font-semibold">{draft.id ? "Edit discount" : "Add discount"}</h3>
        <fieldset disabled={pending} className="space-y-3 text-sm">
          <label className="block font-medium">Minimum billable days
            <input name="min" type="number" className={input} min="1" max="999999999" step="1" required
              value={draft.min} onChange={event => setDraft({ ...draft, min: event.target.value })} />
          </label>
          <div>
            <label className="block font-medium">Maximum billable days (optional)
              <input name="max" type="number" className={input} min="1" max="999999999" step="1" aria-describedby="discount-max-help"
                value={draft.max} onChange={event => setDraft({ ...draft, max: event.target.value })} />
            </label>
            <p id="discount-max-help" className="mt-1 text-sm text-slate-600">Leave empty for an unlimited maximum duration.</p>
          </div>
          <label className="block font-medium">Discount percentage
            <input name="percentage" type="number" className={input} min="0" max="100" step="0.01" required
              value={draft.percentage} onChange={event => setDraft({ ...draft, percentage: event.target.value })} />
          </label>
          <label className="flex min-h-9 items-center gap-2 font-medium">
            <input name="active" type="checkbox" checked={draft.active} onChange={event => setDraft({ ...draft, active: event.target.checked })} />Active
          </label>
        </fieldset>
        {overlapsDraft && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{overlapNote}</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={pending} className={secondary} onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" disabled={pending} className={button}>{pending ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </dialog>
  </Card>;
}
