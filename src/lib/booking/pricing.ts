import { isCalendarDate } from "../parking/calendar";

export type ParkingType = "covered" | "uncovered";
export type ShuttleDemand = { passengers: number; suitcases: number; smallSuitcases: number };
export type ShuttleSelection = { routeId: string; pickup?: string; demand: ShuttleDemand };
export type ShuttleQuote = {
  pricingMethod: "per_required_vehicle"; passengers: number; largeSuitcases: number; smallSuitcases: number;
  requiredVehicles: number; quotedVehicles: number; farePerVehicle: string; charge: string;
};

export type ParkingPriceGroup = {
  freeDays?: number;
  startsAt: string; firstDate: string; lastDate: string; days: number;
  promotionId: string | null; promotion: string | null; promotionStart: string | null; promotionEnd: string | null;
  rate: string; subtotal: string; discountId: string | null; minDays: number | null; maxDays: number | null;
  discountStart: string | null; discountEnd: string | null; percentage: string; discount: string; charge: string;
};

export type BookingQuote = {
  type: ParkingType; days: number; spaces: number; currency: "MYR";
  daily: string; parking: string; discountId: string | null; minDays: number | null; maxDays: number | null;
  percentage: string; discount: string; departure: string | null; returning: string | null; total: string;
  departureRouteId?: string | null; returnRouteId?: string | null;
  departureShuttle?: ShuttleQuote | null; returnShuttle?: ShuttleQuote | null;
  discountChoice?: string;
  shuttlePricingPending?: boolean;
  capacityReview?: Partial<Record<"departure" | "return", number>>;
  billingMethod?: "calendar_day" | "rounded_24_hour";
  pricingVersion?: 2;
  parkingStart?: string; parkingEnd?: string;
  standardParking?: string; scheduledAdjustment?: string; parkingCharge?: string; parkingSavings?: string;
  parkingGroups?: ParkingPriceGroup[]; promotionIds?: string[]; discountIds?: string[];
};

export function pricingStatus(enabled: boolean, start: string | null, end: string | null, today: string) {
  if (!enabled) return "Disabled";
  if (start && today < start) return "Scheduled";
  if (end && today > end) return "Expired";
  return "Active";
}

function validLocalSlot(value: string) {
  return /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):(?:00|30)$/.test(value) && isCalendarDate(value.slice(0, 10));
}

export function validShuttleSelection({ routeId, demand, pickup }: ShuttleSelection) {
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(routeId)
    && !!pickup && validLocalSlot(pickup)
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
  return { routeId, pickup: query.get(key + "Pickup") ?? "", demand: {
    passengers: quantity("Passengers"), suitcases: quantity("Large"), smallSuitcases: quantity("Small"),
  } };
}

export function setShuttleQuery(query: URLSearchParams, key: string, { routeId, demand, pickup }: ShuttleSelection) {
  query.set(key, routeId);
  if (pickup) query.set(key + "Pickup", pickup);
  query.set(key + "Passengers", String(demand.passengers));
  query.set(key + "Large", String(demand.suitcases));
  query.set(key + "Small", String(demand.smallSuitcases));
}

export function pricedShuttleDemand(selection: ShuttleSelection) {
  return { ...selection.demand, pickup: selection.pickup + ":00+08:00" };
}

export function parsePreview(type: ParkingType, start: string, end: string, spaces: number,
  departure: ShuttleSelection | null, returning: ShuttleSelection | null, customer: boolean) {
  if (!validLocalSlot(start) || !validLocalSlot(end) || end <= start || !Number.isInteger(spaces) || spaces < 1 || spaces > 100
    || (departure && !validShuttleSelection(departure)) || (returning && !validShuttleSelection(returning))) return null;
  return { p_type: type, p_start: start + ":00+08:00", p_end: end + ":00+08:00", p_spaces: spaces,
    p_departure_route: departure?.routeId ?? null, p_return_route: returning?.routeId ?? null,
    p_departure_demand: departure ? pricedShuttleDemand(departure) : null, p_return_demand: returning ? pricedShuttleDemand(returning) : null,
    p_customer: customer, p_check_availability: true };
}
