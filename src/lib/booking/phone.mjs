import { isSupportedCountry, parsePhoneNumberFromString } from "libphonenumber-js/max";

/** @param {string} value */
export function splitBookingPhone(value) {
  const parsed = parsePhoneNumberFromString(value, { extract: false });
  if (!parsed?.country || parsed.ext || !parsed.isValid()) return { country: "MY", number: value };
  return { country: parsed.country, number: parsed.formatNational() };
}

/** @param {string} value @param {FormDataEntryValue | null} [country] */
export function normalizeBookingPhone(value, country = null) {
  const defaultCountry = country ?? "MY";
  if (typeof defaultCountry !== "string" || !isSupportedCountry(defaultCountry)) return null;
  if (!value || value.length > 40) return null;
  const phone = parsePhoneNumberFromString(value, { defaultCountry, extract: false });
  return phone && !phone.ext && phone.isValid() ? phone.number : null;
}

/** @param {FormData} form @param {string | null} [legacyPhone] */
export function bookingPhones(form, legacyPhone = null) {
  const primary = String(form.get("phone") ?? "").trim();
  const secondary = String(form.get("secondaryPhone") ?? "").trim();
  const phone = normalizeBookingPhone(primary, form.get("phoneCountry")) ?? (primary && primary === legacyPhone?.trim() ? primary : null);
  if (!phone) return { error: /** @type {const} */ ("primaryPhone") };
  const secondaryPhone = normalizeBookingPhone(secondary, form.get("secondaryPhoneCountry"));
  if (secondary && !secondaryPhone) return { error: /** @type {const} */ ("secondaryPhone") };
  if (secondaryPhone && secondaryPhone === phone) return { error: /** @type {const} */ ("duplicatePhone") };
  return { phone, secondaryPhone };
}
