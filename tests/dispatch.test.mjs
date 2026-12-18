import assert from "node:assert/strict";
import test from "node:test";
import { recommendVehicles } from "../src/lib/dispatch/recommendation.ts";
import { draftPairs } from "../src/lib/dispatch/draft.ts";

const van = (id, seats, luggage) => ({ id, name: id, seats, luggage });

test("recommends the fewest feasible vehicles with separate passenger and luggage capacity", () => {
  const options = [van("seats", 9, 1), van("luggage", 2, 10), van("large", 12, 12)];
  assert.deepEqual(recommendVehicles(options, 2, 10, 10).choices.map(choice => choice.id), ["large"]);
  assert.deepEqual(recommendVehicles(options.slice(0, 2), 2, 10, 10).choices.map(choice => choice.id), ["seats", "luggage"]);
  const infeasible = recommendVehicles(options.slice(0, 2), 1, 9, 10);
  assert.deepEqual(infeasible.choices, []);
  assert.match(infeasible.reasons.join(" "), /within the available driver count/);
});

test("reports specific shortages and respects each registered vehicle once", () => {
  const options = [van("first", 4, 2), van("second", 3, 2)];
  assert.match(recommendVehicles(options, 2, 8, 4).reasons.join(" "), /Passenger shortage/);
  assert.match(recommendVehicles(options, 2, 6, 5).reasons.join(" "), /Luggage shortage/);
  assert.equal(recommendVehicles(options, 0, 4, 2).choices.length, 0);
  assert.equal(recommendVehicles(options.slice(0, 1), 3, 8, 4).choices.length, 0);
});

test("dispatch recommends distinct vehicles for all three capacity categories", () => {
  const options = [
    { ...van("seats", 6, 1), smallLuggage: 1 },
    { ...van("large", 2, 5), smallLuggage: 1 },
    { ...van("small", 2, 1), smallLuggage: 5 },
  ];
  assert.equal(recommendVehicles(options, 2, 6, 5, 5).choices.length, 0);
  assert.deepEqual(recommendVehicles(options, 3, 6, 5, 5).choices.map(choice => choice.id), ["seats", "large", "small"]);
  assert.match(recommendVehicles(options.slice(0, 2), 3, 6, 5, 5).reasons.join(" "), /Small luggage shortage/);
});

test("a new multi-vehicle draft prefills vehicles and profiles but leaves drivers unassigned", () => {
  const suggestedVehicles = [{ id: "van-a", profileId: "large-luggage" }, { id: "van-b", profileId: "standard" }];
  const rows = draftPairs({ pairs: [] }, { suggestedVehicles });
  assert.deepEqual(rows.map(({ driverId, vehicleId, profileId }) => ({ driverId, vehicleId, profileId })), [
    { driverId: "", vehicleId: "van-a", profileId: "large-luggage" },
    { driverId: "", vehicleId: "van-b", profileId: "standard" },
  ]);
  assert.deepEqual(draftPairs({ pairs: [] }, null), []);
});

test("editing retains saved assignments and a new draft uses trip availability", () => {
  const saved = { id: "assignment", driver_id: "driver", vehicle_id: "saved-van", capacity_profile_id: "saved-profile" };
  const suggestedVehicles = [{ id: "available-van", profileId: "standard" }];
  const vehicle_plan = [{ id: "reserved-van", profileId: "reserved-profile" }, { id: "second-van", profileId: "second-profile" }];
  const availability = { suggestedVehicles };
  assert.deepEqual(draftPairs({ pairs: [saved], vehicle_plan }, availability), [
    { key: "assignment", driverId: "driver", vehicleId: "saved-van", profileId: "saved-profile" },
  ]);
  assert.deepEqual(draftPairs({ pairs: [], vehicle_plan }, availability).map(row => row.vehicleId), ["available-van"]);
});

test("the confirmed count sets the minimum recommendation and draft size", () => {
  const vehicles = [{ id: "van", name: "Van", seats: 8, luggage: 4 }, { id: "car", name: "Car", seats: 4, luggage: 2 }];
  const suggestedVehicles = recommendVehicles(vehicles, 2, 4, 2, 0, 2).choices;
  assert.equal(suggestedVehicles.length, 2);
  assert.equal(recommendVehicles(vehicles, 1, 4, 2, 0, 2).choices.length, 0);
  assert.deepEqual(draftPairs({ pairs: [], confirmed_vehicle_count: 2 }, { suggestedVehicles: vehicles.slice(0, 1) })
    .map(pair => pair.vehicleId), ["van", ""]);
});

test("reopening a reviewed shortfall keeps exactly the approved pairs", () => {
  const job = { confirmed_vehicle_count: 2, pairs: [{ id: "assignment", driver_id: "driver", vehicle_id: "van" }] };
  assert.equal(draftPairs(job).length, 2);
  assert.equal(draftPairs({ ...job, shortfall_reviewed: true }).length, 1);
});
