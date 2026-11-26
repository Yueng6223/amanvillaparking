"use client";

import { demandValues, editShuttleDemand, recommendedTransfer, transferCopy, type ShuttleDirection, type TransferDraft } from "@/lib/booking/transfers";
import type { Language } from "@/lib/booking/validation";

export function ShuttleTransferFields({ direction, draft, change, parkingSpaces, language = "en", airport = true,
  input, prefix, allowUnspecified = false, admin = false }: {
  direction: ShuttleDirection; draft: TransferDraft; change: (draft: TransferDraft) => void; airport?: boolean;
  parkingSpaces: number; language?: Language; input: string; prefix: string; allowUnspecified?: boolean; admin?: boolean;
}) {
  const labels = transferCopy[language];
  const text = labels[direction];
  const routeText = airport ? text : labels.otherRoute[direction];
  const recommended = recommendedTransfer(direction);
  const values = demandValues(draft, parkingSpaces);
  const adjustedAt = draft.edits[recommended]?.passengerSpaces;
  const name = (key: string) => prefix + (admin ? key : key[0].toUpperCase() + key.slice(1));
  return <div className="space-y-3" aria-label={labels.arrangement}>
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">{routeText.question}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {([
          [recommended, text.separate, routeText.separateDescription],
          ["together", text.together, routeText.togetherDescription],
        ] as const).map(([value, title, description]) => <label key={value}
          className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-300 p-3 text-sm has-checked:border-teal-700 has-checked:bg-teal-50">
          <input className="mt-1 accent-teal-700" type="radio" name={name("transferPreference")} value={value}
            checked={draft.preference === value} required={!allowUnspecified} onChange={() => change({ ...draft, preference: value })} />
          <span><span className="font-semibold">{title}</span>
            {value === recommended && <span className="ml-2 inline-block rounded-full bg-teal-100 px-2 py-0.5 text-xs font-medium text-teal-900">{labels.recommended}</span>}
            <span className="mt-1 block text-slate-700">{description}</span>
          </span>
        </label>)}
      </div>
      {draft.preference === recommended && <>
        <p className="text-sm text-slate-700">{routeText.reminder}</p>
        {airport && <details className="text-sm text-slate-700">
          <summary className="w-fit cursor-pointer font-medium text-teal-800 underline">{labels.how}</summary>
          <ol className="mt-1 list-decimal space-y-0.5 pl-5">{text.steps.map(step => <li key={step}>{step}</li>)}</ol>
        </details>}
      </>}
    </fieldset>
    {(draft.preference || allowUnspecified) && <>
      <p className="text-sm text-slate-600">{labels.actual}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {(["passengers", "suitcases", "smallSuitcases"] as const).map(key => <label key={key} className="block text-sm font-medium">
          {labels[key]}
          <input className={input} name={name(key)} type="number" min={key === "passengers" ? 1 : 0} max={100} required
            value={values[key]} onChange={event => change(editShuttleDemand(draft, key, event.target.value, parkingSpaces))} />
        </label>)}
      </div>
      {draft.preference === recommended && adjustedAt !== undefined && adjustedAt !== parkingSpaces &&
        <p role="status" className="text-sm text-amber-900">{labels.verify}</p>}
    </>}
  </div>;
}
