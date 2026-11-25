import assert from "node:assert/strict";
import test from "node:test";
import { recommendVehicles } from "../src/lib/dispatch/recommendation.ts";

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
