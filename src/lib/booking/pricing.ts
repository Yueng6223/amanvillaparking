import { isCalendarDate } from "../parking/calendar";

export type ParkingType = "covered" | "uncovered";
export type ShuttleDemand = { passengers: number; suitcases: number; smallSuitcases: number };
export type ShuttleSelection = { routeId: string; demand: ShuttleDemand };
export type ShuttleQuote = {
  pricingMethod: "per_required_vehicle"; passengers: number; largeSuitcases: number; smallSuitcases: number;
  requiredVehicles: number; quotedVehicles: number; farePerVehicle: string; charge: string;
};

export type BookingQuote = {
  type: ParkingType; days: number; spaces: number; currency: "MYR";
  daily: string; parking: string; discountId: string | null; minDays: number | null; maxDays: number | null;
  percentage: string; discount: string; departure: string | null; returning: string | null; total: string;
  departureRouteId?: string | null; returnRouteId?: string | null;
  departureShuttle?: ShuttleQuote | null; returnShuttle?: ShuttleQuote | null;
  billingMethod?: "calendar_day" | "rounded_24_hour";
};

export function validShuttleSelection({ routeId, demand }: ShuttleSelection) {
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(routeId)
    && [demand.passengers, demand.suitcases, demand.smallSuitcases].every((count, index) =>
      Number.isInteger(count) && count >= (index === 0 ? 1 : 0) && count <= 100);
}

export function queryShuttleSelection(query: URLSearchParams, key: string): ShuttleSelection | null {
  const routeId = query.get(key);
  if (!routeId) return null;
  const quantity = (suffix: string) => {
    const raw = query.get(key + suffix);
    return raw && /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
  };
  return { routeId, demand: { passengers: quantity("Passengers"), suitcases: quantity("Large"), smallSuitcases: quantity("Small") } };
}

export function setShuttleQuery(query: URLSearchParams, key: string, { routeId, demand }: ShuttleSelection) {
  query.set(key, routeId);
  query.set(key + "Passengers", String(demand.passengers));
  query.set(key + "Large", String(demand.suitcases));
  query.set(key + "Small", String(demand.smallSuitcases));
}

export function parsePreview(type: ParkingType, start: string, end: string, spaces: number,
  departure: ShuttleSelection | null, returning: ShuttleSelection | null, customer: boolean) {
  const valid = (value: string) => /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):(?:00|30)$/.test(value)
    && isCalendarDate(value.slice(0, 10));
  if (!valid(start) || !valid(end) || end <= start || !Number.isInteger(spaces) || spaces < 1 || spaces > 100
    || (departure && !validShuttleSelection(departure)) || (returning && !validShuttleSelection(returning))) return null;
  return { p_type: type, p_start: start + ":00+08:00", p_end: end + ":00+08:00", p_spaces: spaces,
    p_departure_route: departure?.routeId ?? null, p_return_route: returning?.routeId ?? null,
    p_departure_demand: departure?.demand ?? null, p_return_demand: returning?.demand ?? null,
    p_customer: customer, p_check_availability: true };
}
