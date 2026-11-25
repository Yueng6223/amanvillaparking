import type { Language } from "@/lib/booking/validation";
import { copy } from "@/lib/booking/copy";

export function BookingPhoneFields({ input, primary = "", secondary = "", language = "en" }: {
  input: string; primary?: string; secondary?: string; language?: Language;
}) {
  const t = copy[language];
  return <>
    <label className="block text-sm font-medium text-slate-800">{t.phone}
      <input className={input} name="phone" type="tel" required autoComplete="tel" placeholder="+60 12 345 6789"
        maxLength={40} defaultValue={primary} />
    </label>
    <label className="block text-sm font-medium text-slate-800">{t.secondaryPhone}
      <input className={input} name="secondaryPhone" type="tel" autoComplete="section-secondary tel" placeholder="+60 12 345 6789"
        maxLength={40} defaultValue={secondary} />
    </label>
    <p className="text-xs text-slate-600 sm:col-span-2">{t.phoneHint}</p>
  </>;
}
