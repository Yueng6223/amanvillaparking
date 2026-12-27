import { readDateTime } from "@/lib/booking/validation";
import { bookingPhones } from "@/lib/booking/phone.mjs";
import { readTransferPreference } from "@/lib/booking/transfer-policy.mjs";
import { copy } from "@/lib/booking/copy";
import { operationLabels, parkingLabels, paymentLabels, sortLabels, staffingLabels, statusLabels, type Direction } from "./model";

export function isUuid(value: string) {
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

type Query = Record<string, string | string[] | undefined>;
function value(query: Query, key: string) {
  return typeof query[key] === "string" ? query[key] : "";
}

function day(input: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input) || input.startsWith("0000")) return null;
  const date = new Date(input + "T00:00:00Z");
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== input ? null : input;
}

function option<T extends Record<string, string>>(input: string, choices: T) {
  return Object.hasOwn(choices, input) ? input as string & keyof T : null;
}

export function listFilters(query: Query) {
  const rawPage = value(query, "page");
  return {
    p_query: value(query, "q").trim().slice(0, 100) || null,
    p_from: day(value(query, "from")), p_to: day(value(query, "to")),
    p_status: option(value(query, "status"), statusLabels),
    p_parking: option(value(query, "parking"), parkingLabels),
    p_payment: option(value(query, "payment"), paymentLabels),
    p_assignment: option(value(query, "assignment"), staffingLabels),
    p_sort: option(value(query, "sort"), sortLabels) ?? "reference_desc",
    p_page: /^\d{1,7}$/.test(rawPage) ? Math.max(1, Math.min(1000000, Number(rawPage))) : 1,
  };
}

export function formText(form: FormData, key: string) {
  const input = form.get(key);
  return typeof input === "string" ? input.trim() : "";
}

function validVehicleCount(value: string) {
  return /^([1-9][0-9]?|100)$/.test(value);
}

export function confirmationVehicleCounts(form: FormData) {
  const counts: Partial<Record<Direction, number>> = {};
  for (const direction of ["departure", "return"] as const) {
    const name = "vehicles." + direction;
    if (!form.has(name)) continue;
    const value = formText(form, name);
    if (!validVehicleCount(value)) return null;
    counts[direction] = Number(value);
  }
  return counts;
}

export function time(input: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(input) || !day(input.slice(0, 10))) return null;
  const normalized = input.length === 16 ? input + ":00" : input;
  const date = new Date(normalized + "+08:00");
  if (!Number.isFinite(date.getTime())) return null;
  return new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 19) === normalized ? date.toISOString() : null;
}

function readJob(form: FormData, direction: Direction) {
  const get = (key: string) => formText(form, direction + "." + key);
  const version = get("version") || null;
  if (get("enabled") !== "on") return { enabled: false, version } as const;
  const requestedRaw = readDateTime(key => form.get(key), direction + ".requested");
  const requested = time(requestedRaw);
  const origin = get("origin");
  const destination = get("destination");
  const vehicleCount = form.has(direction + ".vehicleCount") ? get("vehicleCount") : undefined;
  if (vehicleCount !== undefined && !validVehicleCount(vehicleCount)) return null;
  const passengerInput = get("passengers");
  const suitcasesInput = get("suitcases");
  const smallInput = form.has(direction + ".smallSuitcases") ? get("smallSuitcases") : "0";
  const passengers = Number(passengerInput);
  const suitcases = Number(suitcasesInput);
  const flight = get("flight");
  const notes = get("notes");
  const rawPreference = get("transferPreference");
  const preference = readTransferPreference(rawPreference, direction);
  if ((requestedRaw && !requested) || (!version && !requested)
    || !origin || origin.length > 120 || !destination || destination.length > 120
    || !/^\d{1,3}$/.test(passengerInput) || passengers < 1 || passengers > 100
    || !/^\d{1,3}$/.test(suitcasesInput) || suitcases > 100
    || !/^\d{1,3}$/.test(smallInput) || Number(smallInput) > 100
    || (rawPreference && !preference) || flight.length > 20 || notes.length > 1000) {
    return null;
  }
  return { enabled: true, version, requested, origin, destination,
    ...(vehicleCount !== undefined ? { vehicleCount: Number(vehicleCount) } : {}), passengers, suitcases, smallSuitcases: Number(smallInput),
    flight: flight || null, notes: notes || null, ...(preference ? { transferPreference: preference } : {}) } as const;
}

export function bookingInput(form: FormData, legacyPhone?: string | null) {
  const type = option(formText(form, "type"), parkingLabels);
  const start = time(readDateTime(key => form.get(key), "start"));
  const end = time(readDateTime(key => form.get(key), "end"));
  const name = formText(form, "name");
  const phones = bookingPhones(form, legacyPhone);
  const email = formText(form, "email").toLowerCase();
  if (!type || !start || !end || start >= end) return { error: "Enter a parking type and a check-out time after check-in." } as const;
  if (phones.error) return { error: copy.en.errors[phones.error] } as const;
  if (name.length < 2 || name.length > 120
    || (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))) {
    return { error: "Enter a valid customer name and optional email." } as const;
  }
  const discountChoice = formText(form, "discountChoice");
  if (form.has("discountChoice") && (form.getAll("discountChoice").length !== 1 ||
    (discountChoice !== "auto" && discountChoice !== "none" && !isUuid(discountChoice)))) {
    return { error: "Choose one parking discount." } as const;
  }
  const plates = form.getAll("plate");
  const models = form.getAll("model");
  const ids = form.getAll("vehicleId");
  const vehicles = plates.map((plate, index) => ({
    id: typeof ids[index] === "string" && ids[index] ? ids[index] : null,
    plate: typeof plate === "string" ? plate.toUpperCase().replace(/[\s-]/g, "") : "",
    model: typeof models[index] === "string" ? models[index].trim() : "",
  }));
  if (vehicles.length < 1 || vehicles.length > 100 || models.length !== vehicles.length
    || new Set(vehicles.map(vehicle => vehicle.plate)).size !== vehicles.length
    || vehicles.some(vehicle => !/^(?=.*[A-Z])(?=.*\d)[A-Z0-9]{2,12}$/.test(vehicle.plate)
      || vehicle.model.length > 80 || (vehicle.id !== null && !isUuid(vehicle.id)))) {
    return { error: "Enter a different valid plate for each vehicle." } as const;
  }
  const departure = readJob(form, "departure");
  const returning = readJob(form, "return");
  if (!departure || !returning) return { error: "Check the shuttle locations, times, and vehicle, passenger and luggage counts." } as const;
  return { data: { type, start, end, name, phone: phones.phone, secondaryPhone: phones.secondaryPhone,
    email: email || null, vehicles, departure, return: returning, ...(discountChoice ? { discountChoice } : {}) } } as const;
}

export function transitionInput(form: FormData) {
  const operation = option(formText(form, "operation"), operationLabels);
  const reason = formText(form, "reason");
  if (!operation || reason.length > 500 || ((operation === "cancel" || operation === "reject") && !reason)) return null;
  return { operation, reason: reason || null, reviewed: formText(form, "reviewed") === "on" };
}
