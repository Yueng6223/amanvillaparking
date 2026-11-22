import type { Recommendation, VehicleChoice } from "./model";

type Combination = { seats: number; luggage: number; choices: VehicleChoice[] };

export function recommendVehicles(available: VehicleChoice[], drivers: number, passengers: number, suitcases: number): Recommendation {
  const maxPairs = Math.min(drivers, available.length);
  const result: Recommendation = { choices: [], availableDrivers: drivers, availableVehicles: available.length, reasons: [] };
  if (maxPairs === 0) {
    return { ...result, reasons: [drivers === 0 ? "No drivers are available for this interval." : "No vehicles are available for this interval."] };
  }

  // For a given vehicle count and seat coverage, only the strongest luggage
  // capacity can improve a future combination. Descending counts use each vehicle once.
  const states = Array.from({ length: maxPairs + 1 }, () => new Map<number, Combination>());
  states[0].set(0, { seats: 0, luggage: 0, choices: [] });
  let best: Combination | undefined;
  for (const vehicle of available) {
    for (let count = Math.min(maxPairs, best ? best.choices.length - 1 : maxPairs); count > 0; count--) {
      for (const state of states[count - 1].values()) {
        const seats = state.seats + vehicle.seats;
        const luggage = state.luggage + vehicle.luggage;
        const key = Math.min(seats, passengers);
        const existing = states[count].get(key);
        if (existing && Math.min(existing.luggage, suitcases) >= Math.min(luggage, suitcases)) continue;
        const next = { seats, luggage, choices: [...state.choices, vehicle] };
        states[count].set(key, next);
        if (seats >= passengers && luggage >= suitcases && (!best || count < best.choices.length)) best = next;
      }
    }
    if (best?.choices.length === 1) break;
  }

  if (best) {
    return { ...result, choices: best.choices, reasons: [
      `${best.choices.length} ${best.choices.length === 1 ? "vehicle is" : "vehicles are"} sufficient, with ${best.seats} passenger seats and room for ${best.luggage} large suitcases.`,
      "Select an available driver for each vehicle before saving.",
    ] };
  }

  const maximum = (field: "seats" | "luggage") => available.map(vehicle => vehicle[field])
    .sort((a, b) => b - a).slice(0, maxPairs).reduce((sum, capacity) => sum + capacity, 0);
  const seats = maximum("seats");
  const luggage = maximum("luggage");
  const reasons = [];
  if (seats < passengers) reasons.push(`Passenger shortage: up to ${seats} seats with the available driver count, ${passengers} needed.`);
  if (luggage < suitcases) reasons.push(`Luggage shortage: room for up to ${luggage} large suitcases with the available driver count, ${suitcases} needed.`);
  if (!reasons.length) reasons.push("No combination within the available driver count meets both passenger and luggage requirements.");
  return { ...result, reasons };
}
