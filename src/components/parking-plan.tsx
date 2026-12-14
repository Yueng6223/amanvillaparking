import { useEffect, useState } from "react";
import { copy } from "@/lib/booking/copy";
import type { ParkingType } from "@/lib/booking/pricing";
import type { Language } from "@/lib/booking/validation";
import { loadParkingPlan, type ParkingPlan } from "@/lib/parking/stay";

function range({ first, last }: { first: string; last: string }) {
  const format = (day: string) => day.split("-").reverse().join("/");
  return first === last ? format(first) : format(first) + " – " + format(last);
}

export function ParkingPlanNotice({ first, last, type, spaces, language, available }: {
  first: string; last: string; type: ParkingType; spaces: number; language: Language; available?: boolean;
}) {
  const [plan, setPlan] = useState<ParkingPlan | null>();
  const t = copy[language];
  const ms = language === "ms";
  const category = ms ? "Parkir " + t[type].toLowerCase() : t[type] + " parking";
  const reasons = ms
    ? { full: "penuh", closed: "ditutup untuk tempahan dalam talian", short: "tidak mencukupi untuk " + spaces + " petak" }
    : { full: "is full", closed: "is closed to online bookings", short: "has fewer than " + spaces + " spaces" };

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      loadParkingPlan(first, last, type, spaces, controller.signal)
        .then(result => { if (!controller.signal.aborted) setPlan(result); })
        .catch(() => { if (!controller.signal.aborted) setPlan(null); });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [first, last, type, spaces]);

  // The server's exact-time check takes precedence over conservative calendar totals.
  if (available === true || (plan && !plan.conflicts.length && available === undefined)) {
    return <p role="status" className="rounded-lg bg-teal-50 p-3 text-sm font-medium text-teal-900">
      {available === true
        ? ms ? "Petak mencukupi untuk masa yang dipilih." : "Enough spaces are available for the selected times."
        : ms ? "Petak mencukupi pada semua tarikh yang dipilih. Pilih masa untuk semakan akhir."
          : "Enough spaces on all selected dates. Choose your times to check the exact stay."}
    </p>;
  }
  if (plan === undefined) return <p role="status" className="text-sm">{t.checking}</p>;
  if (!plan?.conflicts.length) return <p role="status" className="text-sm text-red-800">
    {available === false ? t.errors.capacity : ms ? "Semakan tarikh gagal. Cuba pilih semula tarikh."
      : "We couldn’t check all dates. Please select the dates again."}
  </p>;

  const split = plan.suggestion.length > 1;
  return <div role="status" className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
    {plan.conflicts.map(span => <p className="font-semibold" key={span.first}>
      {category} {reasons[span.value]}<br />{range(span)}
    </p>)}
    {plan.suggestion.length > 0 ? <>
      <div className="rounded-lg bg-white px-3 py-2 text-slate-800">
        <h4 className="mb-1 font-semibold">{split
          ? ms ? "Cadangan parkir berperingkat" : "Suggested split parking"
          : ms ? "Cadangan alternatif" : "Suggested alternative"}</h4>
        <ul className="divide-y divide-slate-100">
          {plan.suggestion.map(span => <li key={span.first} className="flex flex-wrap items-baseline justify-between gap-x-2 py-1.5">
            <span className="text-xs tabular-nums">{range(span)}</span>
            <strong className="text-teal-800">{t[span.value]}</strong>
          </li>)}
        </ul>
      </div>
      <p>{split
        ? ms ? "Hubungi AmanVilla untuk mengesahkan pemindahan kenderaan dan harga. Tiada petak ditempah."
          : "Contact AmanVilla to confirm vehicle moves and pricing. No spaces have been reserved."
        : ms ? "Tukar jenis parkir untuk menyemak harga." : "Change the parking type to check the price."}</p>
    </> : plan.alternativeError
      ? <p>{ms ? "Ketersediaan parkir alternatif tidak dapat disemak." : "We couldn’t verify alternative parking."}</p>
      : <p>{ms ? "Kedua-dua jenis parkir tidak mencukupi pada tarikh berikut. Sila ubah pilihan anda."
        : "Neither type has enough bookable spaces on these dates. Please adjust your selection."}
        <br />{plan.blocked.map(range).join(", ")}</p>}
  </div>;
}
