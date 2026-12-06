import type { Recommendation, VehicleChoice } from "./model";

type Combination = { seats: number; luggage: number; smallLuggage: number; choices: VehicleChoice[] };

export function recommendVehicles(available: VehicleChoice[], drivers: number, passengers: number, suitcases: number,
  smallSuitcases = 0, minimumVehicles = 1): Recommendation {
  const vehicles = new Map<string, VehicleChoice[]>();
  for (const option of available) {
    const profiles = vehicles.get(option.id) ?? [];
    profiles.push(option);
    vehicles.set(option.id, profiles);
  }
  const maxPairs = Math.min(100, drivers, vehicles.size);
  const result: Recommendation = { choices: [], availableDrivers: drivers, availableVehicles: vehicles.size, reasons: [] };
  if (maxPairs === 0) {
    return { ...result, reasons: [drivers === 0 ? "No drivers are available for this interval." : "No vehicles are available for this interval."] };
  }
  if (maxPairs < minimumVehicles) {
    return { ...result, reasons: [`${minimumVehicles} vehicles were confirmed. Only ${maxPairs} can be paired with available drivers.`] };
  }

  // Keep the best small-luggage coverage for each capped seat and large-luggage total.
  // Descending counts use each vehicle only once.
  const states = Array.from({ length: maxPairs + 1 }, () => new Map<number, Combination>());
  states[0].set(0, { seats: 0, luggage: 0, smallLuggage: 0, choices: [] });
  let best: Combination | undefined;
  for (const profiles of vehicles.values()) {
    for (let count = Math.min(maxPairs, best ? best.choices.length - 1 : maxPairs); count > 0; count--) {
      for (const state of states[count - 1].values()) for (const vehicle of profiles) {
        const seats = state.seats + vehicle.seats;
        const luggage = state.luggage + vehicle.luggage;
        const smallLuggage = state.smallLuggage + (vehicle.smallLuggage ?? 0);
        const key = Math.min(seats, passengers) * (suitcases + 1) + Math.min(luggage, suitcases);
        const existing = states[count].get(key);
        if (existing && Math.min(existing.smallLuggage, smallSuitcases) >= Math.min(smallLuggage, smallSuitcases)) continue;
        const next = { seats, luggage, smallLuggage, choices: [...state.choices, vehicle] };
        states[count].set(key, next);
        if (count >= minimumVehicles && seats >= passengers && luggage >= suitcases && smallLuggage >= smallSuitcases
          && (!best || count < best.choices.length)) best = next;
      }
    }
    if (best?.choices.length === minimumVehicles) break;
  }

  if (best) {
    return { ...result, choices: best.choices, reasons: [
      `${best.choices.length} ${best.choices.length === 1 ? "vehicle is" : "vehicles are"} sufficient, with ${best.seats} passenger seats and room for ${best.luggage} large and ${best.smallLuggage} small suitcases.`,
      "Select an available driver for each vehicle before saving.",
    ] };
  }

  const maximum = (field: "seats" | "luggage" | "smallLuggage") => [...vehicles.values()].map(profiles => Math.max(...profiles.map(vehicle => vehicle[field] ?? 0)))
    .sort((a, b) => b - a).slice(0, maxPairs).reduce((sum, capacity) => sum + capacity, 0);
  const seats = maximum("seats");
  const luggage = maximum("luggage");
  const smallLuggage = maximum("smallLuggage");
  const reasons = [];
  if (seats < passengers) reasons.push(`Passenger shortage: up to ${seats} seats with the available driver count, ${passengers} needed.`);
  if (luggage < suitcases) reasons.push(`Luggage shortage: room for up to ${luggage} large suitcases with the available driver count, ${suitcases} needed.`);
  if (smallLuggage < smallSuitcases) reasons.push(`Small luggage shortage: room for up to ${smallLuggage} small suitcases, ${smallSuitcases} needed.`);
  if (!reasons.length) reasons.push("No combination within the available driver count meets all passenger and luggage requirements.");
  return { ...result, reasons };
}
