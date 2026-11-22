// Currency is carried as decimal text across the browser and PostgREST.
export function validAmount(input: string, allowZero: boolean) {
  return /^[0-9]{1,10}(\.[0-9]{1,2})?$/.test(input) &&
    (allowZero || /[1-9]/.test(input)) ? input : null;
}

export function formatMyr(value: string) {
  const [whole, fraction = ""] = value.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return "RM " + grouped + "." + fraction.padEnd(2, "0");
}
