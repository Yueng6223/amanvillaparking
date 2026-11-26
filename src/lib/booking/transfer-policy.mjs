/** @param {string} value @param {"departure" | "return"} direction */
export function readTransferPreference(value, direction) {
  if (value === "together") return value;
  if (direction === "departure" && value === "airport_dropoff_first") return value;
  if (direction === "return" && value === "car_collection_first") return value;
  return null;
}
