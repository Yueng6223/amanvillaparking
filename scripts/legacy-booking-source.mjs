import { createHash } from "node:crypto";
import { normalizeBookingPhone } from "../src/lib/booking/phone.mjs";

export const cutoff = "2026-11-27";
export const expectedTotals = Object.freeze({
  bookings: 110, vehicles: 128, covered: 106, uncovered: 4, departure: 109, return: 106,
  legs: 215, matchedPrices: 33, missingPrices: 77, unknownPayments: 110,
});
export const headers = ("legacy_booking_id,source_sheet_row,register_row,customer_name,phone_original,phone_primary,phone_secondary,"
  + "original_submission_at,checkin_at,checkout_at,parking_quantity,parking_type,vehicle_details,departure_route,"
  + "departure_pickup_at,departure_passenger_original,departure_passengers,departure_passenger_basis,departure_large_luggage,"
  + "departure_small_luggage,return_route,return_pickup_at,return_pickup_original,return_flight_number,return_passenger_original,"
  + "return_passengers,return_passenger_basis,return_large_luggage,return_small_luggage,customer_notes,booking_status,payment_status,"
  + "pricing_policy,price_source_row,parking_fee_myr,departure_fee_myr,return_fee_myr,shuttle_fee_myr,discount_myr,agreed_price_myr,"
  + "review_flags").split(",");

export function readCsvRecords(file) {
  const input = new TextDecoder("utf-8", { fatal: true }).decode(file);
  const result = [];
  let values = [], value = "", state = "start";
  function field() { values.push(value); value = ""; state = "start"; }
  function row() { field(); result.push(values); values = []; }
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (state === "quoted") {
      if (c !== '"') value += c;
      else if (input[i + 1] === '"') { value += '"'; i++; }
      else state = "closed";
    } else if (c === ",") field();
    else if (c === "\n" || c === "\r") {
      row();
      if (c === "\r" && input[i + 1] === "\n") i++;
    } else if (c === '"' && state === "start") state = "quoted";
    else if (c === '"' || state === "closed") throw new Error("Malformed CSV quoting at record " + (result.length + 1));
    else { value += c; state = "plain"; }
  }
  if (state === "quoted") throw new Error("Unclosed CSV field at record " + (result.length + 1));
  if (state !== "start" || values.length) row();
  return result;
}

export function parseCsv(file) {
  const result = readCsvRecords(file);
  if (JSON.stringify(result.shift()) !== JSON.stringify(headers)) throw new Error("CSV header does not match the approved booking export");
  return result.map((row, index) => {
    if (row.length !== headers.length) throw new Error("Wrong column count at CSV record " + (index + 2));
    return Object.fromEntries(headers.map((header, column) => [header, row[column]]));
  });
}

const blank = value => value.trim() || null;
const localDay = value => new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 10);
const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

export function malaysiaTimestamp(raw, spreadsheet = false) {
  let value = raw.trim();
  const formatted = spreadsheet && /^(\d{1,2})-([A-Z][a-z]{2})-(\d{4}) (\d{1,2}):(\d{2})$/.exec(value);
  if (formatted && months.includes(formatted[2])) {
    const [, day, month, year, hour, minute] = formatted;
    value = year + "-" + String(months.indexOf(month) + 1).padStart(2, "0") + "-" + day.padStart(2, "0")
      + "T" + hour.padStart(2, "0") + ":" + minute + ":00+08:00";
  }
  if (!/^20(?:2[0-9]|3[0-9])-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\+08:00$/.test(value)
    || !Number.isFinite(Date.parse(value)) || localDay(value) !== value.slice(0, 10)) return null;
  return value;
}

function quantity(raw, min) {
  return /^\d{1,3}$/.test(raw.trim()) && Number(raw) >= min && Number(raw) <= 100 ? Number(raw) : null;
}

function identifiablePlates(description) {
  const text = description.toUpperCase();
  const modelPrefixes = new Set(["BMW", "BYD", "CITY", "CIVIC", "CX", "HRV", "CRV", "WRV", "MG", "MPV", "SUV", "HILUX", "FORD"]);
  const candidate = /\b([A-Z]{1,4})[ -]?(\d{1,4})([A-Z]?)\b/g;
  return [...new Set([...text.matchAll(candidate)].filter(match =>
    !modelPrefixes.has(match[1]) && (match[2].length >= 3 || text.trim() === match[0])
    && (match.index === 0 || text[match.index - 1] !== "-"))
    .map(match => match[1] + match[2] + match[3]))];
}

function passengers(original, planning, basis) {
  const normalized = original.toLowerCase().trim();
  const range = /\b([15])\s*[-–—]\s*([48])\b/.exec(normalized);
  if (range && (range[1] === "1" && range[2] === "4" || range[1] === "5" && range[2] === "8")) {
    return { count: Number(range[2]), basis: "range_upper" };
  }
  // The reviewed export may encode a verified range alongside an original Excel serial.
  if (basis === "range_upper" && [4, 8].includes(quantity(planning, 1))) {
    return { count: Number(planning), basis };
  }
  if (basis === "interpreted" && quantity(planning, 1) !== null) return { count: Number(planning), basis };
  if (basis === "stated" && quantity(planning, 1) !== null) return { count: Number(planning), basis };
  if (/^\d{1,3}(?:\s*(?:pax|passengers?|people))?$/.test(normalized)) {
    const count = quantity(/^\d+/.exec(normalized)[0], 1);
    if (count !== null) return { count, basis: "stated" };
  }
  return { count: null, basis: "unknown" };
}

function priceFields(row, flags, fail) {
  const columns = { parking: "parking_fee_myr", departure: "departure_fee_myr", returning: "return_fee_myr",
    shuttle: "shuttle_fee_myr", discount: "discount_myr", agreed: "agreed_price_myr" };
  const price = { sourceRow: blank(row.price_source_row) };
  for (const [key, column] of Object.entries(columns)) {
    price[key] = blank(row[column]);
    if (price[key] !== null && !/^\d{1,10}(?:\.\d{1,2})?$/.test(price[key])) fail("Invalid monetary value in " + column);
  }
  if (Object.keys(columns).some(key => price[key] !== null && !/^\d{1,10}(?:\.\d{1,2})?$/.test(price[key]))) return price;
  const sen = value => {
    const [whole, decimals = ""] = (value ?? "0").split(".");
    return BigInt(whole) * 100n + BigInt(decimals.padEnd(2, "0"));
  };
  const legs = sen(price.departure) + sen(price.returning);
  if (price.agreed !== null && price.parking !== null && (price.shuttle !== null || price.departure !== null && price.returning !== null)
    && sen(price.parking) + (price.shuttle === null ? legs : sen(price.shuttle)) - sen(price.discount) !== sen(price.agreed)) {
    flags.add("price_breakdown_differs");
  }
  if (price.shuttle !== null && price.departure !== null && price.returning !== null && legs !== sen(price.shuttle)) {
    flags.add("price_breakdown_differs");
  }
  if (price.agreed === null) flags.add("legacy_price_unverified");
  return price;
}

export function validateImport(file, expected = expectedTotals, now = new Date()) {
  const rows = parseCsv(file);
  const seen = new Set();
  const errors = [], warnings = [], bookingDates = { upcoming: 0, inProgress: 0, ended: 0 };
  const ended = [];
  const totals = Object.fromEntries(Object.keys(expectedTotals).map(key => [key, 0]));
  const passenger = { provisional: 0, stated: 0, unknown: 0, unknownLuggage: 0 };
  const bookings = [];
  for (const [index, row] of rows.entries()) {
    const safeRef = /^AVP-\d+$/.test(row.legacy_booking_id) ? row.legacy_booking_id : null;
    const label = safeRef ?? "CSV record " + (index + 2);
    const fail = message => errors.push({ ref: label, message });
    const flags = new Set(row.review_flags.split(";").filter(flag => /^[a-z_]+$/.test(flag)));
    const start = malaysiaTimestamp(row.checkin_at), end = malaysiaTimestamp(row.checkout_at);
    const submitted = malaysiaTimestamp(row.original_submission_at, true);
    if (!safeRef || seen.has(safeRef)) fail("Missing, invalid, or duplicate legacy reference");
    if (safeRef) seen.add(safeRef);
    if (!start || !end || start >= end) fail("Invalid parking check-in or checkout");
    else if (localDay(end) < cutoff) fail("Checkout precedes the approved Malaysia cutoff");
    if (!submitted) fail("Invalid original submission timestamp");
    else if (start && submitted > start) flags.add("submission_after_scheduled_arrival");
    const count = quantity(row.parking_quantity, 1);
    const type = row.parking_type;
    if (!count || !["covered", "uncovered"].includes(type)) fail("Invalid parking quantity or type");
    if (row.booking_status !== "confirmed" || row.payment_status !== "unknown" || row.pricing_policy !== "legacy") fail("Invalid source status");
    if (!blank(row.customer_name) || !/^\+[1-9]\d{6,14}$/.test(row.phone_primary)) fail("Missing name or invalid primary telephone format");
    let secondary = blank(row.phone_secondary);
    if (secondary && (!/^\+[1-9]\d{6,14}$/.test(secondary) || secondary === row.phone_primary)) {
      secondary = null;
      flags.add("phone_review");
    }
    if (!normalizeBookingPhone(row.phone_primary) || secondary && !normalizeBookingPhone(secondary)) flags.add("phone_review");
    if (!/^[1-9]\d*$/.test(row.source_sheet_row) || !/^[1-9]\d*$/.test(row.register_row)) fail("Invalid source row reference");
    const plates = identifiablePlates(row.vehicle_details);
    if (plates.length !== count) flags.add("vehicle_registration_review");
    const knownPlates = plates.length > count ? [] : plates;
    const price = priceFields(row, flags, fail);
    const legs = [];
    for (const direction of ["departure", "return"]) {
      const route = blank(row[direction + "_route"]);
      if (!route) continue;
      if (!["KLIA_T1", "KLIA_T2", "ERL"].includes(route)) fail("Invalid " + direction + " route code");
      const pickup = malaysiaTimestamp(row[direction + "_pickup_at"]);
      if (!pickup) flags.add(direction + "_pickup_review");
      else if (Date.parse(pickup) <= +now) flags.add(direction + "_operational_review");
      if (direction === "departure" && pickup && start && pickup !== start) flags.add("departure_pickup_differs");
      if (direction === "return" && pickup && end && pickup !== end) flags.add("return_pickup_differs");
      const original = row[direction + "_passenger_original"];
      const demand = passengers(original, row[direction + "_passengers"], row[direction + "_passenger_basis"]);
      const large = quantity(row[direction + "_large_luggage"], 0), small = quantity(row[direction + "_small_luggage"], 0);
      if (large === null || small === null) { flags.add("luggage_unknown"); passenger.unknownLuggage++; }
      if (demand.basis !== "stated") flags.add("passenger_review");
      passenger[demand.count === null ? "unknown" : demand.basis === "stated" ? "stated" : "provisional"]++;
      legs.push({ direction, route, pickup, original, passengers: demand.count, passengerBasis: demand.basis,
        large, small, flight: direction === "return" ? blank(row.return_flight_number) : null });
      totals[direction]++;
    }
    if (start && end) {
      if (Date.parse(end) <= +now) { bookingDates.ended++; ended.push(label); }
      else if (Date.parse(start) <= +now) bookingDates.inProgress++;
      else bookingDates.upcoming++;
    }
    flags.add("payment_unknown");
    flags.add("operational_status_unverified");
    const recordedFlags = [...flags].filter(flag => !/^(departure|return)_operational_review$/.test(flag)).sort();
    if (flags.size) warnings.push({ ref: label, flags: [...flags].sort() });
    totals.bookings++; totals.vehicles += count ?? 0; totals.legs += legs.length; totals.unknownPayments += Number(row.payment_status === "unknown");
    if (type === "covered" || type === "uncovered") totals[type]++;
    totals[price.agreed === null ? "missingPrices" : "matchedPrices"]++;
    bookings.push({ legacyId: safeRef, name: row.customer_name.trim(), phone: row.phone_primary, secondaryPhone: secondary,
      submitted, start, end, type, quantity: count, vehicleOriginal: row.vehicle_details, plates: knownPlates, legs,
      notes: blank(row.customer_notes), flags: recordedFlags, price, raw: row });
  }
  if (expected) for (const [key, total] of Object.entries(expected)) {
    if (totals[key] !== total) errors.push({ message: "Expected " + total + " " + key + ", found " + totals[key] });
  }
  return { bookings, totals, passenger, bookingDates, ended, errors, warnings, checksum: createHash("sha256").update(file).digest("hex") };
}
