import { createHash } from "node:crypto";
import { readCsvRecords } from "../../../scripts/legacy-booking-source.mjs";
import { normalizeBookingPhone } from "../booking/phone.mjs";

export const maxFileBytes = 1_000_000;
const maxRows = 1_000;
const monthNames = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const clean = value => String(value ?? "").trim().replace(/\s+/g, " ");
const headerKey = value => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const identity = x => clean(x).normalize("NFKC").toUpperCase();
const matchPhone = x => x.replace(/\D/g, "").replace(/^60(?=1)/, "0");
const keyOf = x => /^AVP-[0-9]{1,14}$/i.test(clean(x)) && Number(clean(x).slice(4)) > 0 ? identity(x) : "";

const fields = {
  register: {
    legacyId: "Booking ID", submitted: "Form Timestamp", name: "Customer Name", phone: "Contact Number",
    vehicle: "Vehicle Registration / Model", parking: "Parking Type", startDate: "Check-in Date", startTime: "Check-in Time",
    start: "Check-in DateTime", endDate: "Expected Check-out Date", endTime: "Expected Check-out Time",
    end: "Expected Check-out DateTime", departure: "Outbound Shuttle?", outPassengers: "Outbound Passenger Count",
    returning: "Return Shuttle?", returnPickup: "Return Pickup DateTime", returnFlight: "Return Flight No.",
    returnPassengers: "Return Passenger Count", status: "Booking Status", bays: "No. of Bays", notes: "Notes / Follow-up",
    payment: "Payment Received (RM)", paymentStatus: "Payment Status", secondaryPhone: "Secondary phone", outPickup: "Outbound Pickup DateTime",
    outVehicles: "Outbound chargeable vehicles", returnVehicles: "Return chargeable vehicles",
    outFare: "Verified historical outbound fare (RM)", returnFare: "Verified historical return fare (RM)",
    outLarge: "Outbound large luggage", outSmall: "Outbound small luggage",
    returnLarge: "Return large luggage", returnSmall: "Return small luggage",
    verifiedDeposit: "Verified deposit (RM)", depositDate: "Verified deposit date", discount: "Verified discount ID",
  },
  form: {
    legacyId: "Booking ID", submitted: "Timestamp", name: "Nama Penuh / Full Name",
    phone: "Nombor Telefon / Contact Number", vehicle: "No Plate & Jenis Kereta",
    parking: "Jenis Parking / Parking Type", bays: "Bilangan Parking / No. of Parking",
    startDate: "Tarikh Mula Parking / Parking Check-in Date", startTime: "Masa Mula Parking / Parking Check-in Time",
    endDate: "Tarikh Tamat Parking / Parking Check-out Date", endTime: "Masa Tamat Parking / Parking Check-out Time",
    departure: "Adakah anda memerlukan perkhidmatan penghantaran?",
    returning: "Adakah anda memerlukan perkhidmatan shuttle untuk balik?",
    erlDate: "Tarikh ambil di Stesen ERL Salak Tinggi", erlTime: "Masa ambil di Stesen ERL Salak Tinggi",
    t1Date: "Tarikh ambil di KLIA T1", t1Time: "Masa ambil di KLIA T1",
    t2Date: "Tarikh ambil di KLIA T2", t2Time: "Masa ambil di KLIA T2",
    notes: "Maklumat Tambahan / Additional Information",
  },
  schedule: {
    legacyId: "Booking ID", name: "Customer Name", phone: "Contact Number", departure: "Outbound Shuttle?",
    outDate: "Outbound Pickup Date", outTime: "Outbound Pickup Time", outPassengers: "Outbound Passenger",
    outVehicles: "No. of Shuttle", outDriver: "Driver", outVehicle: "Vehicle",
    returning: "Return Shuttle?", returnDate: "Return Pickup Date", returnTime: "Return Pickup Time",
    returnFlight: "Return Flight No.", returnPassengers: "Return Passenger Count", returnVehicles: "No. of Shuttle",
    returnDriver: "Driver", returnVehicle: "Vehicle", notes: "Notes",
  },
};

function readTable(buffer, kind, manual = {}) {
  if (!buffer) return { rows: [], headers: [], mapping: {}, fields: fields[kind] };
  if (buffer.byteLength > maxFileBytes) throw new Error("CSV files must be 1 MB or smaller.");
  const [header, ...records] = readCsvRecords(buffer);
  if (!header || header.length > 100 || records.length > 5_000) throw new Error("CSV exceeds the supported size.");
  const headers = header.map(clean);
  const normalized = headers.map(headerKey);
  const returning = normalized.indexOf(headerKey(fields.schedule.returning));
  const mapping = Object.fromEntries(Object.entries(fields[kind]).map(([field, label]) => {
    if (Object.hasOwn(manual, field)) {
      const index = manual[field];
      if (!Number.isInteger(index) || index < -1 || index >= headers.length) throw new Error("Invalid column mapping.");
      return [field, index];
    }
    const key = headerKey(label);
    return [field, normalized.findIndex((column, index) => {
      if (kind === "schedule" && /^(out|return)(Vehicles|Driver|Vehicle)$/.test(field) && returning >= 0
        && (field.startsWith("out") ? index > returning : index < returning)) return false;
      return column === key || kind === "form" && column.startsWith(key + " ");
    })];
  }));
  const rows = records.flatMap((cells, index) => cells.some(clean) ? [{ cells, row: index + 2 }] : []);
  if (rows.length > maxRows || rows.some(({ cells }) => cells.length > headers.length || cells.some(cell => cell.length > 4000))) {
    throw new Error("CSV exceeds 1,000 data rows or contains a field longer than 4,000 characters.");
  }
  return {
    rows: rows.map(({ cells, row }) => ({
      ...Object.fromEntries(Object.entries(mapping).map(([field, index]) => [
        field, field === "vehicle" && kind !== "schedule" ? (cells[index] ?? "").trim() : clean(cells[index]),
      ])),
      cells, row,
    })),
    headers, mapping, fields: fields[kind],
  };
}

export function legacyTimestamp(input) {
  const value = clean(input);
  if (/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:\+08:00|\+00:00|Z)$/.test(value)) {
    const valid = legacyTimestamp(value.slice(0, 19).replace("T", " "));
    return valid && Number.isFinite(Date.parse(value)) ? value : null;
  }
  const parts = /^(\d{1,2})[-/]([a-z]{3}|\d{1,2})[-/](20\d\d)(?:\s+|$)(.*)$/i.exec(value);
  const iso = /^(20\d\d)-(\d\d)-(\d\d)(?:[ T]|$)(.*)$/.exec(value);
  if (!parts && !iso) return null;
  const [year, month, day, time] = iso ? iso.slice(1) : [parts[3], parts[2], parts[1], parts[4]];
  const monthNumber = /^\d+$/.test(month) ? Number(month) : monthNames.indexOf(month.toLowerCase()) + 1;
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([ap]m))?$/i.exec(time);
  if (!clock || monthNumber < 1 || monthNumber > 12) return null;
  let hour = Number(clock[1]);
  if (clock[4]) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (clock[4].toLowerCase() === "pm" ? 12 : 0);
  }
  const pad = x => String(x).padStart(2, "0");
  if (hour > 23 || Number(clock[2]) > 59 || Number(clock[3] ?? 0) > 59) return null;
  const date = year + "-" + pad(monthNumber) + "-" + pad(day);
  const utc = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) return null;
  return date + "T" + pad(hour) + ":" + clock[2] + ":" + (clock[3] ?? "00") + "+08:00";
}

const local = (...parts) => legacyTimestamp(parts.filter(Boolean).join(" "));
const sameMinute = (a, b) => !!a && !!b && Math.floor(Date.parse(a) / 60_000) === Math.floor(Date.parse(b) / 60_000);
const integer = (value, min = 0) => /^\d{1,3}$/.test(clean(value)) && Number(value) >= min && Number(value) <= 100 ? Number(value) : null;
const money = x => /^\d{1,10}(?:\.\d{1,2})?$/.test(clean(x).replace(/^RM\s*/i, "").replaceAll(",", ""))
  ? clean(x).replace(/^RM\s*/i, "").replaceAll(",", "") : null;

export function shuttleLoad(value) {
  const input = clean(value).toLowerCase();
  const adultChild = [...input.matchAll(/(\d{1,3})\s*(?:dewasa|adults?|d|kanak(?:-kanak)?|children|child|budak|k)(?=\b|\d)/g)];
  const range = /^(\d{1,3})\s*[-–]\s*(\d{1,3})$/.exec(input);
  const explicit = /^(\d{1,3})(?:$|\s*(?:pax\b|orang\b|passengers?\b|\())/.exec(input);
  const parts = adultChild.reduce((sum, item) => sum + Number(item[1]), 0);
  const passengers = explicit ? integer(explicit[1], 1) : range && Number(range[1]) <= Number(range[2]) ? integer(range[2], 1)
    : parts > 0 && parts <= 100 ? parts : null;
  const large = /(\d{1,3})\s*(?:large|besar)\s*(?:bags?|luggage|suitcases?|beg)|(?:bags?|luggage|suitcases?|beg)\s*(?:large|besar)\s*(\d{1,3})|(\d{1,3})\s*(?:bags?|luggage|suitcases?|beg)\s*(?:large|besar)/.exec(input);
  const small = /(\d{1,3})\s*(?:small|medium|kecil|sederhana)\s*(?:bags?|luggage|suitcases?|beg)|(\d{1,3})\s*(?:bags?|luggage|suitcases?|beg)\s*(?:small|medium|kecil|sederhana)/.exec(input);
  const bags = /(\d{1,3})\s*(?:bags?|luggage|suitcases?|beg)\b/.exec(input);
  const noBags = /\b(?:no luggage|no bags|tiada beg|tiada bagasi)\b/.test(input);
  return { passengers, estimated: !!range || (explicit && parts > 0 && parts !== passengers) === true,
    large: noBags ? 0 : integer(large?.[1] ?? large?.[2] ?? large?.[3]),
    small: noBags ? 0 : integer(small?.[1] ?? small?.[2]),
    unsizedBags: !large && !small ? integer(bags?.[1]) : null };
}

function vehicles(value) {
  return String(value ?? "").split(/\s*(?:\/|;|\r?\n)\s*/).map(clean).filter(Boolean).map(raw => {
    const match = /^([a-z]{1,5}[ -]*\d{1,4}[ -]*[a-z]?)\s*(?:\(([^()]*)\)|[-:,]?\s*(.*))$/i.exec(raw);
    const plate = match?.[1].toUpperCase().replace(/[ -]/g, "") ?? null;
    return { plate, model: clean(match?.[2] ?? match?.[3]) || null, raw };
  });
}

function phoneNumbers(raw) {
  return String(raw ?? "").split(/\s*(?:\/|;|,|\bor\b)\s*/i).map(value => clean(value).replace(/^'(?=\+)/, "")).filter(Boolean);
}

function routeCode(raw) {
  const value = headerKey(raw);
  if (!value || /^(no|tidak|none|no shuttle|tidak perlu)\b/.test(value)) return null;
  if (/\b(erl|salak tinggi)\b/.test(value)) return "ERL";
  if (/\b(?:klia\s*(?:t|terminal)?\s*2|klia2|terminal 2)\b/.test(value)) return "KLIA_T2";
  if (/\b(?:klia\s*(?:t|terminal)?\s*1|klia1|terminal 1)\b/.test(value)) return "KLIA_T1";
  return null;
}

function matchesSupplement(row, candidate) {
  if (keyOf(candidate.legacyId)) return keyOf(candidate.legacyId) === keyOf(row.legacyId);
  const name = !!row.name && identity(row.name) === identity(candidate.name);
  const phone = matchPhone(row.phone).length >= 7 && matchPhone(row.phone) === matchPhone(candidate.phone);
  const plates = new Set(vehicles(row.vehicle).map(v => v.plate).filter(Boolean));
  const plate = vehicles(candidate.vehicle).some(v => v.plate && plates.has(v.plate));
  const submitted = sameMinute(local(row.submitted), local(candidate.submitted));
  const start = local(row.start) ?? local(row.startDate, row.startTime);
  const candidateStart = local(candidate.startDate, candidate.startTime);
  const checkIn = !!start && !!candidateStart && start.slice(0, 10) === candidateStart.slice(0, 10);
  return (submitted && (name || phone || plate)) || (checkIn && ((phone && name) || (plate && (phone || name))));
}

function formChoices(response, columns, code, direction) {
  if (!response) return {};
  const passengers = index => response.cells.slice(index + 1, index + 5)
    .map((value, i) => ({ value, header: columns[index + i + 1] ?? "" }))
    .filter(x => /passenger/i.test(x.header) && clean(x.value)).map(x => clean(x.value));
  if (direction === "departure") {
    const index = columns.findIndex(x => x.startsWith(fields.form.departure));
    const end = columns.findIndex(x => x.startsWith(fields.form.returning));
    const choices = passengers(index).filter(x => x && index >= 0 && end > index);
    return { passengers: choices.length === 1 ? choices[0] : null };
  }
  const field = { ERL: "erl", KLIA_T1: "t1", KLIA_T2: "t2" }[code];
  if (!field) return {};
  const index = columns.indexOf(fields.form[field + "Time"]);
  const following = index >= 0 ? columns[index + 1] : "";
  return { pickup: local(response[field + "Date"], response[field + "Time"]),
    flight: /flight number/i.test(following ?? "") ? clean(response.cells[index + 1]) : null,
    passengers: index >= 0 ? passengers(index)[0] : null };
}

function isRegisterPlaceholder(row, headers) {
  const defaults = {
    "Booking ID": row.legacyId,
    "Payment Status": "Unpaid",
    "Payment Received (RM)": "RM 0.00",
    "Booking Status": "Confirmed",
    "Notes / Follow-up": "Checkout date/time missing from original form; complete before confirming occupancy.",
  };
  return !!keyOf(row.legacyId) && row.paymentStatus === defaults["Payment Status"]
    && row.payment === defaults["Payment Received (RM)"] && row.status === defaults["Booking Status"]
    && row.cells.every((cell, index) =>
    !clean(cell) || (Object.hasOwn(defaults, headers[index]) && clean(cell) === defaults[headers[index]]));
}

export function normalizeLegacyUploads(files, maps = {}, corrections = {}) {
  const register = readTable(files.register, "register", maps.register);
  const form = readTable(files.form, "form", maps.form);
  const schedule = readTable(files.schedule, "schedule", maps.schedule);
  const mapping = Object.fromEntries(Object.entries({ register, form, schedule }).map(([kind, { headers, mapping, fields }]) => [kind, { headers, mapping, fields }]));
  const matchedForm = new Set(), matchedSchedule = new Set();
  const registerHeaders = register.headers;
  const sourceRows = register.rows.filter(row => Object.hasOwn(corrections, String(row.row))
    || !isRegisterPlaceholder(row, registerHeaders));
  const ignoredPlaceholders = register.rows.length - sourceRows.length;
  const output = sourceRows.map(raw => {
    const warnings = [], errors = [];
    const override = corrections[String(raw.row)] ?? {};
    const record = { ...raw };
    for (const field of Object.keys(fields.register)) {
      if (typeof override[field] === "string") record[field] = clean(override[field]).slice(0, 1000);
    }
    const legacyId = keyOf(record.legacyId);
    if (!legacyId) errors.push("Enter a valid AVP booking ID.");
    const answers = form.rows.filter(candidate => matchesSupplement(record, candidate));
    const scheduled = schedule.rows.filter(candidate => matchesSupplement(record, candidate));
    if (answers.length > 1 || scheduled.length > 1) warnings.push("Multiple supplemental rows matched. Review the supplement before using its values.");
    for (const candidate of answers) matchedForm.add(candidate.row);
    for (const candidate of scheduled) matchedSchedule.add(candidate.row);
    const answer = answers.length === 1 ? answers[0] : null;
    const dispatch = scheduled.length === 1 ? scheduled[0] : null;
    const submitted = local(answer?.submitted) ?? local(record.submitted);
    const start = local(record.start) ?? local(record.startDate, record.startTime) ?? local(answer?.startDate, answer?.startTime);
    const end = local(record.end) ?? local(record.endDate, record.endTime) ?? local(answer?.endDate, answer?.endTime);
    const cancelled = /^(cancelled|canceled|batal)\b/i.test(record.status);
    const parking = headerKey(record.parking || answer?.parking);
    const type = /^(?:uncovered|open|tidak berbumbung)(?:\b|$)/.test(parking) ? "uncovered"
      : /^(?:covered|berbumbung)(?:\b|$)/.test(parking) ? "covered" : null;
    const name = record.name || answer?.name || "";
    const count = integer(record.bays || answer?.bays, 1);
    const parsedVehicles = vehicles(record.vehicle || answer?.vehicle);
    if (!submitted) errors.push("Correct the original submission timestamp.");
    if (!name || name.length > 120) errors.push("Enter the customer name (up to 120 characters).");
    if (!cancelled && (!type || !start || !end || Date.parse(end) <= Date.parse(start))) errors.push("Correct the parking type and check-in/check-out timestamps.");
    if (count === null && (!cancelled || record.bays)) errors.push("Enter the booked number of parking bays (1–100).");
    if (count != null && parsedVehicles.length > count) errors.push("There are more vehicle entries than booked bays.");
    if (count != null && (parsedVehicles.length < count || parsedVehicles.some(v => !v.plate))) warnings.push("Some vehicle plates are unknown.");
    const phones = phoneNumbers(record.phone || answer?.phone);
    const primary = normalizeBookingPhone(phones[0] ?? "");
    const secondary = normalizeBookingPhone(record.secondaryPhone || phones[1] || "");
    if (!primary || (record.secondaryPhone || phones[1]) && !secondary || phones.length > 2 || secondary && primary === secondary) {
      warnings.push("Contact numbers need review. The original contact text was retained.");
    }
    const rawSource = registerHeaders.map((header, i) => [header, raw.cells[i] ?? ""]);
    const legs = [];
    for (const direction of ["departure", "return"]) {
      const outbound = direction === "departure";
      const choice = outbound ? record.departure || answer?.departure || dispatch?.departure : record.returning || answer?.returning || dispatch?.returning;
      const code = routeCode(choice);
      if (!code && choice && !/^(?:no|tidak|none)\b/i.test(choice)) (cancelled ? warnings : errors).push("Unrecognized " + direction + " route.");
      if (!code) continue;
      const extra = formChoices(answer, form.headers, code, direction);
      const scheduledPickup = outbound ? local(dispatch?.outDate, dispatch?.outTime) : local(dispatch?.returnDate, dispatch?.returnTime);
      const explicitPickup = local(outbound ? override.outPickup : override.returnPickup);
      const primaryPickup = outbound ? local(record.outPickup) : local(record.returnPickup);
      const pickup = explicitPickup ?? scheduledPickup ?? primaryPickup ?? extra.pickup ?? (outbound ? start : null);
      const original = outbound ? record.outPassengers || dispatch?.outPassengers || extra.passengers
        : record.returnPassengers || dispatch?.returnPassengers || extra.passengers;
      const load = shuttleLoad(original);
      const large = integer(outbound ? record.outLarge : record.returnLarge) ?? load.large;
      const small = integer(outbound ? record.outSmall : record.returnSmall) ?? load.small;
      const vehicleCount = integer((outbound ? record.outVehicles || dispatch?.outVehicles : record.returnVehicles || dispatch?.returnVehicles), 1);
      const fareInput = outbound ? record.outFare : record.returnFare;
      const verifiedFare = money(fareInput);
      if (fareInput && verifiedFare === null) errors.push("Enter a valid verified historical shuttle fare.");
      const flight = outbound ? null : clean(record.returnFlight || dispatch?.returnFlight || extra.flight).slice(0, 30) || null;
      const notes = dispatch ? [dispatch.notes, outbound ? dispatch.outDriver : dispatch.returnDriver,
        outbound ? dispatch.outVehicle : dispatch.returnVehicle].filter(Boolean).join(" / ").slice(0, 1000) : null;
      legs.push({ direction, route: code, pickup, inferred: outbound && !scheduledPickup && !primaryPickup && !explicitPickup && !!pickup,
        ...load, large, small, original: original ?? "", vehicleCount, verifiedFare, flight, notes,
        driverSource: outbound ? dispatch?.outDriver : dispatch?.returnDriver,
        vehicleSource: outbound ? dispatch?.outVehicle : dispatch?.returnVehicle });
    }
    const verifiedDeposit = money(record.verifiedDeposit);
    const depositDate = record.depositDate ? local(record.depositDate, "00:00")?.slice(0, 10) : null;
    if (record.verifiedDeposit && verifiedDeposit === null || record.depositDate && !depositDate) errors.push("Check the verified deposit amount and optional payment date.");
    if (record.discount && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(record.discount)) errors.push("Enter a valid verified discount ID.");
    const originalReceived = money(record.payment);
    const quantity = count ?? (cancelled ? parsedVehicles.length : 0);
    const corrected = Object.fromEntries(Object.keys(fields.register).map(field => [field, record[field] ?? ""]));
    const source = { row: raw.row, raw: rawSource, form: answer?.cells ?? null, schedule: dispatch?.cells ?? null, corrected };
    const item = { row: raw.row, legacyId, name, phone: primary ?? (phones[0]?.slice(0, 120) || null),
      secondaryPhone: secondary !== primary ? secondary : null, submitted, start, end, type, quantity,
      cancelled, vehicles: parsedVehicles.slice(0, quantity), notes: (answer?.notes || record.notes || "").slice(0, 1000),
      legs, verifiedDeposit, depositDate, originalReceived, discountId: record.discount || null, source, errors, warnings };
    return { ...item, digest: createHash("sha256").update(JSON.stringify({ ...item, row: null, source: { ...source, row: null } })).digest("hex") };
  });
  const missing = ["legacyId", "submitted", "name"].filter(field => register.mapping[field] < 0);
  const supplementalWarnings = [
    { source: "Form Responses 1", rows: form.rows.filter(x => !matchedForm.has(x.row)).map(x => x.row) },
    { source: "Shuttle Schedule", rows: schedule.rows.filter(x => !matchedSchedule.has(x.row)).map(x => x.row) },
  ].filter(x => x.rows.length);
  return { rows: output, mapping, missing, supplementalWarnings, ignoredPlaceholders };
}
