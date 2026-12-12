"use client";

import { useState, useSyncExternalStore } from "react";
import { RequiredMark } from "./ui";
import { ChevronDown } from "lucide-react";
import { getCountries, getCountryCallingCode } from "libphonenumber-js/max";
import type { Language } from "@/lib/booking/validation";
import { copy } from "@/lib/booking/copy";
import { splitBookingPhone } from "@/lib/booking/phone.mjs";

const countries = getCountries();
// Country names and sort orders can differ between Node and the browser.
// Hydrate with stable ISO labels before showing localized names.
const initialOptions = countries.map(country => ({ country, name: country, code: getCountryCallingCode(country) }));
const subscribe = () => () => {};

function optionsFor(language: Language) {
  const names = new Intl.DisplayNames([language], { type: "region" });
  const collator = new Intl.Collator(language, { sensitivity: "base" });
  return countries.map(country => ({
    country, name: names.of(country) ?? country, code: getCountryCallingCode(country),
  })).sort((a, b) => collator.compare(a.name, b.name));
}

const countryOptions = { en: optionsFor("en"), ms: optionsFor("ms") };

function PhoneField({ input, name, label, initial, language, markRequired }: {
  input: string; name: "phone" | "secondaryPhone"; label: string; initial: string; language: Language; markRequired?: boolean;
}) {
  const [saved] = useState(() => splitBookingPhone(initial));
  const [country, setCountry] = useState(saved.country);
  const options = useSyncExternalStore(subscribe, () => countryOptions[language], () => initialOptions);
  const selected = options.find(option => option.country === country)!;
  const primary = name === "phone";
  const section = primary ? "section-primary" : "section-secondary";
  const t = copy[language];
  return <div className="min-w-0 text-sm font-medium text-slate-800">
    <label htmlFor={name}>{label}{primary && markRequired && <RequiredMark />}</label>
    <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-2">
      <div className={input + " relative flex items-center justify-between focus-within:outline-2 focus-within:outline-teal-700"}>
        <span aria-hidden="true">{`+${selected.code}`}</span>
        <ChevronDown aria-hidden="true" size={16} />
        <select className="absolute inset-0 h-full w-full opacity-0" name={name + "Country"}
          aria-label={primary ? t.primaryCode : t.secondaryCode}
          value={country} onChange={event => setCountry(event.target.value)}>
          {options.map(option =>
            <option key={option.country} value={option.country}>{`${option.name} (+${option.code})`}</option>)}
        </select>
      </div>
      <input className={input} id={name} name={name} type="tel" required={primary}
        autoComplete={section + " tel-national"} placeholder={country === "MY" ? "012 345 6789" : t.localPhone}
        maxLength={40} defaultValue={saved.number}
        onBlur={event => {
          const value = event.currentTarget.value.trim();
          if (!value.startsWith("+")) return;
          const parsed = splitBookingPhone(value);
          if (parsed.number !== value) {
            setCountry(parsed.country);
            event.currentTarget.value = parsed.number;
          }
        }} />
    </div>
  </div>;
}

export function BookingPhoneFields({ input, primary = "", secondary = "", language = "en", markRequired }: {
  input: string; primary?: string; secondary?: string; language?: Language; markRequired?: boolean;
}) {
  const t = copy[language];
  return <>
    <PhoneField input={input} name="phone" markRequired={markRequired} initial={primary} label={t.phone} language={language} />
    <PhoneField input={input} name="secondaryPhone" initial={secondary} label={t.secondaryPhone} language={language} />
    <p className="text-xs text-slate-600 sm:col-span-2">{t.phoneHint}</p>
  </>;
}
