import { isCalendarDate } from "../parking/calendar";

export type ParkingType = "covered" | "uncovered";

export type BookingQuote = {
  type: ParkingType; days: number; spaces: number; currency: "MYR";
  daily: string; parking: string; discountId: string | null; minDays: number | null; maxDays: number | null;
  percentage: string; discount: string; departure: string | null; returning: string | null; total: string;
  departureRouteId?: string | null; returnRouteId?: string | null;
};

export function parsePreview(type: ParkingType, start: string, end: string, spaces: number,
  departure: string | null, returning: string | null, customer: boolean) {
  const valid = (value: string) => /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):(?:00|30)$/.test(value)
    && isCalendarDate(value.slice(0, 10));
  const validRoute = (id: string | null) => id === null || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
  if (!valid(start) || !valid(end) || end <= start || !Number.isInteger(spaces) || spaces < 1 || spaces > 100
    || !validRoute(departure) || !validRoute(returning)) return null;
  return { p_type: type, p_start: start + ":00+08:00", p_end: end + ":00+08:00", p_spaces: spaces,
    p_departure_route: departure, p_return_route: returning, p_customer: customer, p_check_availability: true };
}
