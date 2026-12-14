import type { ParkingType } from "../booking/pricing";
import type { CalendarDay } from "./calendar";

type Gap = "full" | "closed" | "short";
type Span<T> = { first: string; last: string; value: T };
export type ParkingPlan = {
  conflicts: Span<Gap>[];
  suggestion: Span<ParkingType>[];
  blocked: Span<Gap>[];
  alternativeError: boolean;
};

function append<T>(ranges: Span<T>[], day: string, value: T) {
  const previous = ranges.at(-1);
  if (previous && previous.value === value && Date.parse(day) - Date.parse(previous.last) === 86_400_000) previous.last = day;
  else ranges.push({ first: day, last: day, value });
}

function gap(day: CalendarDay, spaces: number): Gap | null {
  if (day.remaining <= 0) return "full";
  if (day.closed || day.percent >= 99) return "closed";
  return day.remaining < spaces ? "short" : null;
}

async function calendar(month: string, type: ParkingType, signal: AbortSignal, request: typeof fetch) {
  const response = await request("/api/book/availability?" + new URLSearchParams({ month, type }), { signal });
  if (!response.ok) throw new Error("Calendar unavailable");
  const rows: CalendarDay[] = await response.json();
  return new Map(rows.map(row => [row.day, row]));
}

function readDay(rows: Map<string, CalendarDay>, day: string) {
  const row = rows.get(day);
  if (!row || typeof row.closed !== "boolean" || !Number.isInteger(row.remaining) || !Number.isFinite(row.percent)) {
    throw new Error("Incomplete calendar");
  }
  return row;
}

// Calendar dates include the exit date, just like customer_parking_available.
// A calendar recommendation never creates a hold or changes the priced booking.
export async function loadParkingPlan(first: string, last: string, type: ParkingType, spaces: number,
  signal: AbortSignal, request = fetch): Promise<ParkingPlan> {
  const other = type === "covered" ? "uncovered" : "covered";
  const plan: ParkingPlan = { conflicts: [], suggestion: [], blocked: [], alternativeError: false };
  const cursor = new Date(first + "T00:00:00Z");
  let day = first;
  // Read one month at a time. Only request the other category in months with gaps.
  while (day <= last) {
    signal.throwIfAborted();
    const month = day.slice(0, 7);
    const primary = await calendar(month, type, signal, request);
    let fallback: Map<string, CalendarDay> | undefined;
    while (day <= last && day.startsWith(month)) {
      const reason = gap(readDay(primary, day), spaces);
      if (reason) {
        append(plan.conflicts, day, reason);
        if (!plan.alternativeError) {
          try {
            fallback ??= await calendar(month, other, signal, request);
            const unavailable = gap(readDay(fallback, day), spaces);
            if (unavailable) append(plan.blocked, day, unavailable);
          } catch {
            signal.throwIfAborted();
            plan.alternativeError = true;
          }
        }
      }
      append(plan.suggestion, day, reason ? other : type);
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      day = cursor.toISOString().slice(0, 10);
    }
  }
  if (!plan.conflicts.length || plan.blocked.length || plan.alternativeError) plan.suggestion = [];
  return plan;
}
