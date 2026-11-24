"use client";

import { useActionState } from "react";
import { saveDiscount, saveRates } from "./pricing-actions";

const input = "mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3";
const button = "rounded-lg bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-60";

export type Rates = { covered: number; uncovered: number };
export type Discount = { id: string; min_days: number; max_days: number | null; percentage: number; active: boolean };

export function RateForm({ rates }: { rates: Rates | null }) {
  const [message, action, pending] = useActionState(saveRates, "");
  const fields = { covered: "Covered parking daily rate", uncovered: "Uncovered parking daily rate" } as const;
  return <form action={action} className="space-y-3">
    <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
      {(Object.keys(fields) as (keyof Rates)[]).map(key => <label className="text-sm font-medium" key={key}>
        {fields[key]} (MYR)
        <input name={key} type="number" className={input} step="0.01" min="0" required defaultValue={rates?.[key]} />
      </label>)}
    </fieldset>
    {message && <p role="status" className="text-sm">{message}</p>}
    <button disabled={pending} className={button}>{pending ? "Saving…" : "Save rates"}</button>
  </form>;
}

export function DiscountForm({ tier }: { tier?: Discount }) {
  const [message, action, pending] = useActionState(saveDiscount.bind(null, tier?.id ?? null), "");
  return <form action={action} className="space-y-2 rounded-lg border border-slate-200 p-3">
    <fieldset disabled={pending} className="grid items-end gap-3 sm:grid-cols-4">
      <label className="text-sm font-medium">Minimum days<input name="min" type="number" className={input} min="1" step="1" required defaultValue={tier?.min_days} /></label>
      <label className="text-sm font-medium">Maximum days (optional)<input name="max" type="number" className={input} min="1" step="1" defaultValue={tier?.max_days ?? undefined} /></label>
      <label className="text-sm font-medium">Discount (%)<input name="percentage" type="number" className={input} min="0" max="100" step="0.01" required defaultValue={tier?.percentage} /></label>
      <label className="flex min-h-10 items-center gap-2 text-sm"><input name="active" type="checkbox" defaultChecked={tier?.active ?? true} /> Active</label>
    </fieldset>
    {message && <p role="status" className="text-sm">{message}</p>}
    <div className="flex flex-wrap gap-2">
      <button value="save" name="command" disabled={pending} className={button}>{tier ? "Save tier" : "Add tier"}</button>
      {tier && <button name="command" value="delete" disabled={pending} formNoValidate
        className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-red-700"
        onClick={event => { if (!window.confirm("Delete this unused discount tier?")) event.preventDefault(); }}>Delete tier</button>}
    </div>
  </form>;
}
