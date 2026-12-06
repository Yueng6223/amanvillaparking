import type { ShuttleRoute } from "./routes";
import { bookingPhones } from "./phone.mjs";
import { readTransferPreference } from "./transfer-policy.mjs";
import type { TransferPreference } from "./transfers";
export const maxSpaces = 10;
export const parkingShuttleLocation = "AmanVilla Parking";
export type Language = "en" | "ms";

export function isBookingShuttleRoute(route: ShuttleRoute, direction: "departure" | "return") {
  return route.is_active !== false && (direction === "departure" ? route.origin : route.destination).name === parkingShuttleLocation;
}

type ErrorCode = "customer" | "primaryPhone" | "secondaryPhone" | "duplicatePhone" | "parking" | "vehicles" | "departure" | "return"
  | "departurePickupOutsideParking" | "returnPickupOutsideParking" | "transfer" | "order" | "terms" | "invalid";
type Shuttle = { routeId: string; origin: string; destination: string; estimatedEnd: string; pickup: string; passengers: number; suitcases: number; smallSuitcases: number; flight: string | null; notes: string | null; transferPreference?: TransferPreference };

class InputError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

function text(form: FormData, key: string) {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

export function readDateTime(read: (key: string) => unknown, name: string): string {
  const date = read(name + "Date");
  const time = read(name + "Time");
  if (date != null || time != null) {
    const datePart = typeof date === "string" ? date.trim() : "";
    const timePart = typeof time === "string" ? time.trim() : "";
    return datePart || timePart ? datePart + "T" + timePart : "";
  }
  const combined = read(name);
  return typeof combined === "string" ? combined.trim() : "";
}

function integer(value: string, min: number, max: number) {
  const number = /^\d{1,3}$/.test(value) ? Number(value) : NaN;
  return number >= min && number <= max ? number : null;
}

function localTime(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:(?:00|30)$/.test(value)) return null;
  const date = new Date(value + "+08:00");
  if (!Number.isFinite(date.getTime())) return null;
  const local = new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 16);
  return local === value ? date.toISOString() : null;
}

export function previewParkingDays(start: string, end: string) {
  const checkIn = localTime(start);
  const checkOut = localTime(end);
  return checkIn && checkOut && checkOut > checkIn
    ? Math.ceil((Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000) : null;
}

function parking(form: FormData, now: number): { type: "covered" | "uncovered"; start: string; end: string; spaces: number } {
  const type = text(form, "parkingType");
  const start = localTime(readDateTime(key => form.get(key), "start"));
  const end = localTime(readDateTime(key => form.get(key), "end"));
  const spaces = integer(text(form, "spaces"), 1, maxSpaces);
  if ((type !== "covered" && type !== "uncovered") || !start || !end
    || Date.parse(start) < Math.floor(now / 60000) * 60000 || start >= end || spaces === null) {
    throw new InputError("parking");
  }
  return { type, start, end, spaces };
}

function shuttle(form: FormData, direction: "departure" | "return", start: string, end: string, routes: ShuttleRoute[]): Shuttle | null {
  const choice = text(form, direction);
  if (choice === "no") return null;
  const origin = text(form, direction + "Origin");
  const destination = text(form, direction + "Destination");
  const route = routes.find(candidate => isBookingShuttleRoute(candidate, direction)
    && (direction === "departure" ? candidate.destination.id === destination
      : candidate.origin.id === origin && (!destination || candidate.destination.id === destination)));
  const preference = readTransferPreference(text(form, direction + "TransferPreference"), direction);
  if (route && !preference) {
    throw new InputError("transfer");
  }
  const pickup = localTime(readDateTime(key => form.get(key), direction + "Pickup"));
  const passengers = integer(text(form, direction + "Passengers"), 1, 100);
  const suitcases = integer(text(form, direction + "Suitcases"), 0, 100);
  const smallSuitcases = integer(form.has(direction + "SmallSuitcases") ? text(form, direction + "SmallSuitcases") : "0", 0, 100);
  const flight = text(form, direction + "Flight").toUpperCase().replaceAll(" ", "");
  const notes = text(form, direction + "Notes");
  if (choice !== "yes" || !route || !pickup
    || passengers === null || suitcases === null || smallSuitcases === null || notes.length > 500
    || (flight && !/^[A-Z0-9]{2,3}\d{1,4}[A-Z]?$/.test(flight))) {
    throw new InputError(direction);
  }
  if (pickup < start || pickup > end) throw new InputError(`${direction}PickupOutsideParking`);
  return {
    routeId: route.id, origin: route.origin.name, destination: route.destination.name,
    estimatedEnd: new Date(Date.parse(pickup) + route.estimated_duration_minutes * 60000).toISOString(),
    pickup, passengers, suitcases, smallSuitcases, flight: flight || null, notes: notes || null,
    ...(preference ? { transferPreference: preference } : {}),
  };
}

function parse(form: FormData, now: number, submit: boolean, routes: ShuttleRoute[]) {
  const name = text(form, "name");
  const phones = bookingPhones(form);
  if (phones.error) throw new InputError(phones.error);
  const email = text(form, "email").toLowerCase();
  if (name.length < 2 || name.length > 120
    || (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))) {
    throw new InputError("customer");
  }
  const { type, start, end, spaces } = parking(form, now);

  const plates = form.getAll("plate");
  const models = form.getAll("model");
  if (plates.length !== spaces || models.length !== spaces) throw new InputError("vehicles");
  const vehicles = plates.map((value, i) => {
    const plate = typeof value === "string" ? value.toUpperCase().replace(/[\s-]/g, "") : "";
    const model = typeof models[i] === "string" ? models[i].trim() : "";
    if (!/^(?=.*[A-Z])(?=.*\d)[A-Z0-9]{2,12}$/.test(plate) || !model || model.length > 80) {
      throw new InputError("vehicles");
    }
    return { plate, model };
  });
  if (new Set(vehicles.map(vehicle => vehicle.plate)).size !== spaces) throw new InputError("vehicles");

  const departure = shuttle(form, "departure", start, end, routes);
  const returning = shuttle(form, "return", start, end, routes);
  if (departure && returning && returning.pickup <= departure.pickup) throw new InputError("order");
  if (submit && text(form, "accept") !== "on") throw new InputError("terms");
  return { name, phone: phones.phone, secondaryPhone: phones.secondaryPhone, email: email || null,
    type, start, end, vehicles, departure, return: returning };
}

export function validateBooking(form: FormData, now: number, submit = false, routes: ShuttleRoute[] = []) {
  try {
    return { ok: true, booking: parse(form, now, submit, routes) } as const;
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    return { ok: false, error: error.code } as const;
  }
}

export type Booking = ReturnType<typeof parse>;
