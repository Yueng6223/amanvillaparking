"use client";

import { useActionState, useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { CarFront, Pencil, Plus, Warehouse } from "lucide-react";
import { Badge, Card } from "@/components/ui";
import { formatMyr, validAmount } from "@/lib/payments/money";
import { pricingStatus } from "@/lib/booking/pricing";
import { saveDiscount, saveRates, saveScheduledRate } from "./pricing-actions";

const input = "mt-1 block min-h-10 w-full rounded-lg border border-slate-300 px-3";
const button = "inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-teal-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60";
const secondary = "inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-60";
const dialogStyle = "fixed inset-0 m-auto max-h-[90dvh] w-[92vw] max-w-[30rem] overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-950/50";

export type Rates = { covered: number; uncovered: number };
export type Discount = { manual_only: boolean; discount_mode: "percentage" | "free_every_10"; id: string; min_days: number; max_days: number | null; percentage: number; active: boolean;
  validity_type: "all_time" | "date_range"; start_date: string | null; end_date: string | null };
export type ScheduledRate = { id: string; name: string; parking_type: keyof Rates; daily_rate: number;
  start_date: string; end_date: string; is_active: boolean };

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
      <h2 className="font-semibold text-slate-900">Standard parking rates</h2>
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

const emptyDraft = { manualOnly: false, mode: "percentage", id: null as string | null, min: "", max: "", percentage: "", active: true,
  validity: "all_time", start: "", end: "" };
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

function dateLabel(value: string) {
  return new Intl.DateTimeFormat("en-MY", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(value + "T00:00:00Z"));
}

function DateRangeFields({ start, end }: { start?: string; end?: string }) {
  return <div className="grid gap-3 sm:grid-cols-2">
    <label className="block font-medium">Start date<input name="start" type="date" className={input} defaultValue={start} required /></label>
    <label className="block font-medium">End date<input name="end" type="date" className={input} defaultValue={end} required /></label>
  </div>;
}

function PricingStatus({ enabled, start, end, today }: { enabled: boolean; start: string | null; end: string | null; today: string }) {
  const status = pricingStatus(enabled, start, end, today);
  return <Badge tone={status === "Active" ? "teal" : status === "Scheduled" ? "blue" : "slate"}>{status}</Badge>;
}

function sen(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, "0"));
}

function moneyFromSen(value: bigint) {
  const hundred = BigInt(100);
  return formatMyr((value / hundred).toString() + "." + (value % hundred).toString().padStart(2, "0"));
}

export function ScheduledRates({ rates, promotions, today }: { rates: Rates | null; promotions: ScheduledRate[]; today: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState<ScheduledRate | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [type, setType] = useState<keyof Rates>("uncovered");
  const [rate, setRate] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<DiscountResult | null>(null);
  const [pending, run] = useTransition();
  const standard = rates ? String(rates[type]) : null;
  const difference = standard !== null && validAmount(rate, true) && validAmount(standard, true) ? sen(rate) - sen(standard) : BigInt(0);

  function openEditor(promotion: ScheduledRate | null) {
    setEditing(promotion);
    setType(promotion?.parking_type ?? "uncovered");
    setRate(promotion ? String(promotion.daily_rate) : "");
    setError("");
    setResult(null);
    setEditorKey(key => key + 1);
    dialog.current?.showModal();
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    run(async () => {
      const response = await saveScheduledRate(editing?.id ?? null, form);
      if (!response.ok) { setError(response.message); return; }
      dialog.current?.close();
      setResult(response);
    });
  }

  function toggle(promotion: ScheduledRate) {
    const form = new FormData();
    form.set("command", promotion.is_active ? "disable" : "enable");
    if (!promotion.is_active && rates && sen(String(promotion.daily_rate)) > sen(String(rates[promotion.parking_type]))) {
      if (!window.confirm("This rate is higher than the standard rate. Enable it?")) return;
      form.set("acknowledged", "on");
    }
    setResult(null);
    run(async () => setResult(await saveScheduledRate(promotion.id, form)));
  }

  return <Card>
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
      <h2 id="scheduled-rates-heading" className="font-semibold">Scheduled parking rates</h2>
      <button type="button" className={button} disabled={pending} aria-haspopup="dialog" onClick={() => openEditor(null)}>
        <Plus size={16} aria-hidden="true" />Add scheduled rate
      </button>
    </div>
    {result && <p role={result.ok ? "status" : "alert"} className={`px-4 pb-3 text-sm ${result.ok ? "text-teal-800" : "text-red-700"}`}>{result.message}</p>}
    {promotions.length ? <table aria-labelledby="scheduled-rates-heading" className="w-full border-t border-slate-200 text-left text-sm">
      <thead className="bg-slate-50 text-xs text-slate-600"><tr>
        <th scope="col" className={cellClass}>Promotion</th>
        <th scope="col" className={cellClass + " hidden sm:table-cell"}>Parking type</th>
        <th scope="col" className={cellClass + " hidden sm:table-cell"}>Daily rate</th>
        <th scope="col" className={cellClass + " hidden md:table-cell"}>Validity</th>
        <th scope="col" className={cellClass}>Status</th>
        <th scope="col" className={cellClass + " sm:text-right"}>Actions</th>
      </tr></thead>
      <tbody className="divide-y divide-slate-100">{promotions.map(promotion => {
        const parking = rateFields[promotion.parking_type];
        const amount = formatMyr(String(promotion.daily_rate));
        const validity = dateLabel(promotion.start_date) + " – " + dateLabel(promotion.end_date);
        return <tr key={promotion.id}>
          <th scope="row" className={cellClass + " wrap-anywhere font-medium"}>{promotion.name}
            <span className="block text-xs font-normal text-slate-600 sm:hidden">{parking} · {amount}</span>
            <span className="block text-xs font-normal text-slate-600 md:hidden">{validity}</span>
          </th>
          <td className={cellClass + " hidden sm:table-cell"}>{parking}</td>
          <td className={cellClass + " hidden sm:table-cell tabular-nums"}>{amount}</td>
          <td className={cellClass + " hidden md:table-cell"}>{validity}</td>
          <td className={cellClass}><PricingStatus enabled={promotion.is_active} start={promotion.start_date} end={promotion.end_date} today={today} /></td>
          <td className={cellClass}><div className="flex flex-wrap gap-x-1 text-xs sm:justify-end sm:text-sm">
            <button type="button" className={rowButton} disabled={pending} aria-haspopup="dialog" onClick={() => openEditor(promotion)}>Edit</button>
            <button type="button" className={rowButton} disabled={pending} onClick={() => toggle(promotion)}>{promotion.is_active ? "Disable" : "Enable"}</button>
          </div></td>
        </tr>;
      })}</tbody>
    </table> : <p className="border-t border-slate-100 px-4 py-4 text-sm text-slate-600 sm:px-5">No scheduled parking rates.</p>}
    <dialog ref={dialog} aria-labelledby="scheduled-rate-editor" className={dialogStyle}
      onCancel={event => { if (pending) event.preventDefault(); }}>
      <form key={editorKey} method="post" onSubmit={save} className="space-y-4">
        <h3 id="scheduled-rate-editor" className="text-lg font-semibold">{editing ? "Edit scheduled rate" : "Add scheduled rate"}</h3>
        <fieldset disabled={pending} className="space-y-3 text-sm">
          <label className="block font-medium">Promotion name<input name="name" className={input} maxLength={100} defaultValue={editing?.name} required /></label>
          <label className="block font-medium">Parking type
            <select name="type" className={input} value={type} onChange={event => setType(event.target.value as keyof Rates)}>
              {rateKeys.map(key => <option key={key} value={key}>{rateFields[key]}</option>)}
            </select>
          </label>
          <label className="block font-medium">Rate per 24 hours (MYR)
            <input name="rate" type="number" className={input} step="0.01" min="0" max="9999999999.99" value={rate}
              onChange={event => setRate(event.target.value)} required />
          </label>
          <p className="text-slate-600">Standard rate {standard === null ? "is unset" : formatMyr(standard) + " per billable day"}.
            {difference !== BigInt(0) && " Scheduled rate is " + moneyFromSen(difference < 0 ? -difference : difference)
              + (difference > 0 ? " higher" : " lower") + " per billable day."}</p>
          {difference > 0 && <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-amber-900">
            <input type="checkbox" name="acknowledged" required className="mt-1" />I confirm this rate is higher than the standard rate.
          </label>}
          <DateRangeFields start={editing?.start_date} end={editing?.end_date} />
          <label className="flex items-center gap-2 font-medium"><input name="active" type="checkbox" defaultChecked={editing?.is_active ?? true} />Enabled</label>
        </fieldset>
        {editing && <p className="text-sm text-slate-600">Changes will affect new quotations. Existing confirmed booking prices will remain unchanged.</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={pending} className={secondary} onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" disabled={pending} className={button}>{pending ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </dialog>
  </Card>;
}

export function Discounts({ tiers, today }: { tiers: Discount[]; today: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(emptyDraft);
  const [editorKey, setEditorKey] = useState(0);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DiscountResult | null>(null);
  const [pending, run] = useTransition();
  const active = tiers.filter(tier => tier.active && !tier.manual_only);
  const percentages = active.filter(tier => tier.discount_mode !== "free_every_10");
  const freeDays = draft.mode === "free_every_10";
  const hasInversion = percentages.some(tier => percentages.some(other => other.min_days < tier.min_days && other.percentage > tier.percentage));
  const min = Number(draft.min);
  const max = draft.max === "" ? null : Number(draft.max);
  const conflicting = !draft.manualOnly && draft.active && active.some(tier => tier.id !== draft.id && min === tier.min_days
    && tier.validity_type === draft.validity && (draft.validity === "all_time" ||
      (draft.start && draft.end && tier.start_date && tier.end_date && draft.start <= tier.end_date && tier.start_date <= draft.end)));
  const lowerPercentage = !draft.manualOnly && !freeDays && draft.active && draft.percentage !== "" && percentages.some(tier => tier.id !== draft.id &&
    rangesOverlap(min, max, tier) && (min > tier.min_days && Number(draft.percentage) < tier.percentage ||
      min < tier.min_days && Number(draft.percentage) > tier.percentage));

  function openEditor(tier?: Discount) {
    setDraft(tier ? {
      id: tier.id,
      manualOnly: tier.manual_only ?? false,
      mode: tier.discount_mode ?? "percentage",
      min: String(tier.min_days),
      max: tier.max_days === null ? "" : String(tier.max_days),
      percentage: String(tier.percentage),
      active: tier.active,
      validity: tier.validity_type,
      start: tier.start_date ?? "",
      end: tier.end_date ?? "",
    } : emptyDraft);
    setError("");
    setResult(null);
    setEditorKey(key => key + 1);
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
        <p className="mt-0.5 text-sm text-slate-600">Automatic discounts use the highest eligible minimum stay per period. Manual discounts are selected in Edit booking details.</p>
      </div>
      {tiers.length > 0 && addButton}
    </div>
    {hasInversion && <p role="status" className="px-4 pb-3 text-sm text-amber-800 sm:px-5">Some longer-stay tiers have a smaller discount than shorter tiers.</p>}
    {result && <p role={result.ok ? "status" : "alert"} className={"px-4 pb-3 text-sm sm:px-5 " + (result.ok ? "text-teal-800" : "text-red-700")}>
      {result.message}
    </p>}
    {tiers.length ? <table aria-labelledby="discounts-heading" className="w-full border-t border-slate-200 text-left text-sm">
      <thead className="bg-slate-50 text-xs text-slate-600">
        <tr>
          <th scope="col" aria-sort="ascending" className={cellClass + " font-medium"}>Parking duration</th>
          <th scope="col" className={cellClass + " font-medium"}>
            Discount
          </th>
          <th scope="col" className={cellClass + " hidden font-medium sm:table-cell"}>Validity</th>
          <th scope="col" className={cellClass + " font-medium"}>Status</th>
          <th scope="col" className={cellClass + " font-medium sm:text-right"}>Actions</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {tiers.map(tier => {
          const validity = tier.start_date && tier.end_date ? dateLabel(tier.start_date) + " – " + dateLabel(tier.end_date) : "All time";
          return <tr key={tier.id}>
            <th scope="row" className={cellClass + " wrap-anywhere font-medium text-slate-900"}>{duration(tier)}
              <span className="block text-xs font-normal text-slate-600 sm:hidden">{validity}</span>
            </th>
            <td className={cellClass + " tabular-nums"}>{tier.discount_mode === "free_every_10" ? "1 free day per 10 days" : tier.percentage + "%"}
              {tier.manual_only && <span className="block text-xs font-medium text-teal-800">Manual only</span>}
            </td>
            <td className={cellClass + " hidden sm:table-cell"}>{validity}</td>
            <td className={cellClass}><PricingStatus enabled={tier.active} start={tier.start_date} end={tier.end_date} today={today} /></td>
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
          </tr>;
        })}
      </tbody>
    </table> : <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-4 sm:px-5">
      <p className="text-sm text-slate-600">No discount tiers have been saved.</p>
      {addButton}
    </div>}
    <dialog ref={dialog} aria-labelledby="discount-editor-heading" className={dialogStyle}
      onCancel={event => { if (pending) event.preventDefault(); }}>
      <form key={editorKey} method="post" onSubmit={saveTier} className="space-y-4">
        <h3 id="discount-editor-heading" className="text-lg font-semibold">{draft.id ? "Edit discount" : "Add discount"}</h3>
        <fieldset disabled={pending} className="space-y-3 text-sm">
          <label className="block font-medium">Discount mode
            <select name="mode" className={input} value={draft.mode} onChange={event => {
              const mode = event.target.value;
              setDraft({ ...draft, mode, min: mode === "free_every_10" ? "10" : draft.min });
            }}>
              <option value="percentage">Percentage</option>
              <option value="free_every_10">1 free parking day for every 10 days</option>
            </select>
          </label>
          {freeDays && <p className="rounded-lg bg-teal-50 p-3 text-teal-950">
            Days 10, 20, 30 and so on are free for each parking space at that day’s rate.
            A 19-day stay costs 18 days. A 20-day stay also costs 18 days. Shuttle fares stay the same.
          </p>}
          <div>
            <label className="flex min-h-9 items-center gap-2 font-medium">
              <input type="checkbox" name="manualOnly" checked={draft.manualOnly}
                onChange={event => setDraft({ ...draft, manualOnly: event.target.checked })} />
              Manual only
            </label>
            <p className="text-slate-600">Choose this discount on individual bookings. It can have the same minimum stay as an automatic discount.</p>
          </div>
          <label className="block font-medium">Minimum billable days
            <input name="min" type="number" readOnly={freeDays} className={input + " read-only:bg-slate-100"} min="1" max="999999999" step="1" required
              value={draft.min} onChange={event => setDraft({ ...draft, min: event.target.value })} />
          </label>
          <div>
            <label className="block font-medium">Maximum billable days (optional)
              <input name="max" type="number" className={input} min="1" max="999999999" step="1" aria-describedby="discount-max-help"
                value={draft.max} onChange={event => setDraft({ ...draft, max: event.target.value })} />
            </label>
            <p id="discount-max-help" className="mt-1 text-sm text-slate-600">Leave empty for an unlimited maximum duration.</p>
          </div>
          {!freeDays && <label className="block font-medium">Discount percentage
            <input name="percentage" type="number" className={input} min="0" max="100" step="0.01" required
              value={draft.percentage} onChange={event => setDraft({ ...draft, percentage: event.target.value })} />
          </label>}
          <label className="block font-medium">Validity period
            <select name="validity" className={input} value={draft.validity} onChange={event => setDraft({ ...draft, validity: event.target.value })}>
              <option value="all_time">All time</option>
              <option value="date_range">Specific date range</option>
            </select>
          </label>
          {draft.validity === "date_range" && <div onChange={event => {
            if (event.target instanceof HTMLInputElement && (event.target.name === "start" || event.target.name === "end")) {
              setDraft({ ...draft, [event.target.name]: event.target.value });
            }
          }}><DateRangeFields key={draft.id ?? "new"} start={draft.start} end={draft.end} /></div>}
          <p className="text-slate-600">The minimum parking duration is calculated using the entire booking. Time-limited discounts apply only to billable days within the selected validity period.</p>
          <label className="flex min-h-9 items-center gap-2 font-medium">
            <input name="active" type="checkbox" checked={draft.active} onChange={event => setDraft({ ...draft, active: event.target.checked })} />Enabled
          </label>
        </fieldset>
        {draft.id && <p className="text-sm text-slate-600">Changes will affect new quotations. Existing confirmed booking prices will remain unchanged.</p>}
        {conflicting && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">An automatic discount already covers this minimum stay. Choose Manual only to offer an alternative.</p>}
        {lowerPercentage && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">The longer-stay tier has a smaller discount than a shorter tier.</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={pending} className={secondary} onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" disabled={pending} className={button}>{pending ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </dialog>
  </Card>;
}
