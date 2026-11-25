import { parsePhoneNumberFromString } from "libphonenumber-js/max";

/** @param {string} value */
export function normalizeBookingPhone(value) {
  if (!value || value.length > 40) return null;
  const phone = parsePhoneNumberFromString(value, { defaultCountry: "MY", extract: false });
  return phone && !phone.ext && phone.isValid() ? phone.number : null;
}

/** @param {FormData} form @param {string | null} [legacyPhone] */
export function bookingPhones(form, legacyPhone = null) {
  const primary = String(form.get("phone") ?? "").trim();
  const secondary = String(form.get("secondaryPhone") ?? "").trim();
  const phone = normalizeBookingPhone(primary) ?? (primary && primary === legacyPhone?.trim() ? primary : null);
  if (!phone) return { error: /** @type {const} */ ("primaryPhone") };
  const secondaryPhone = normalizeBookingPhone(secondary);
  if (secondary && !secondaryPhone) return { error: /** @type {const} */ ("secondaryPhone") };
  if (secondaryPhone && secondaryPhone === phone) return { error: /** @type {const} */ ("duplicatePhone") };
  return { phone, secondaryPhone };
}
