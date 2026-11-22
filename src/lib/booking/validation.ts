export const shuttleLocations = ["KLIA Terminal 1", "KLIA Terminal 2", "ERL Salak Tinggi"];
export const maxSpaces = 10;
export type Language = "en" | "ms";

type ErrorCode = "customer" | "parking" | "vehicles" | "departure" | "return" | "order" | "terms" | "invalid";
type Shuttle = { location: string; pickup: string; passengers: number; suitcases: number; flight: string | null; notes: string | null };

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

function integer(value: string, min: number, max: number) {
  const number = /^\d{1,3}$/.test(value) ? Number(value) : NaN;
  return number >= min && number <= max ? number : null;
}

function localTime(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(value + "+08:00");
  if (!Number.isFinite(date.getTime())) return null;
  const local = new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 16);
  return local === value ? date.toISOString() : null;
}

function parking(form: FormData, now: number): { type: "covered" | "uncovered"; start: string; end: string; spaces: number } {
  const type = text(form, "parkingType");
  const start = localTime(text(form, "start"));
  const end = localTime(text(form, "end"));
  const spaces = integer(text(form, "spaces"), 1, maxSpaces);
  if ((type !== "covered" && type !== "uncovered") || !start || !end
    || Date.parse(start) < Math.floor(now / 60000) * 60000 || start >= end || spaces === null) {
    throw new InputError("parking");
  }
  return { type, start, end, spaces };
}

function shuttle(form: FormData, direction: "departure" | "return", start: string, end: string): Shuttle | null {
  const choice = text(form, direction);
  if (choice === "no") return null;
  const location = text(form, direction + "Location");
  const pickup = localTime(text(form, direction + "Pickup"));
  const passengers = integer(text(form, direction + "Passengers"), 1, 100);
  const suitcases = integer(text(form, direction + "Suitcases"), 0, 100);
  const flight = text(form, direction + "Flight").toUpperCase().replaceAll(" ", "");
  const notes = text(form, direction + "Notes");
  if (choice !== "yes" || !shuttleLocations.includes(location) || !pickup || pickup < start || pickup > end
    || passengers === null || suitcases === null || notes.length > 500
    || (flight && (direction !== "return" || location === "ERL Salak Tinggi" || !/^[A-Z0-9]{2,3}\d{1,4}[A-Z]?$/.test(flight)))) {
    throw new InputError(direction);
  }
  return { location, pickup, passengers, suitcases, flight: flight || null, notes: notes || null };
}

function parse(form: FormData, now: number, submit: boolean) {
  const name = text(form, "name");
  const rawPhone = text(form, "phone").replace(/[\s().-]/g, "");
  const phone = rawPhone.replace(/^0(?!0)/, "+60").replace(/^0060/, "+60").replace(/^60/, "+60");
  const email = text(form, "email").toLowerCase();
  if (name.length < 2 || name.length > 120 || !/^\+60[1-9]\d{7,9}$/.test(phone)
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

  const departure = shuttle(form, "departure", start, end);
  const returning = shuttle(form, "return", start, end);
  if (departure && returning && returning.pickup <= departure.pickup) throw new InputError("order");
  if (submit && text(form, "accept") !== "on") throw new InputError("terms");
  return { name, phone, email: email || null, type, start, end, vehicles, departure, return: returning };
}

export function validateBooking(form: FormData, now: number, submit = false) {
  try {
    return { ok: true, booking: parse(form, now, submit) } as const;
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    return { ok: false, error: error.code } as const;
  }
}

export type Booking = ReturnType<typeof parse>;
