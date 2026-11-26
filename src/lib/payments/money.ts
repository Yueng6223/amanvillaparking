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

export function sumMyr(amounts: (string | null)[]) {
  const cents = BigInt(100);
  const total = amounts.reduce((sum, amount) => {
    const [whole, fraction = ""] = (amount ?? "0").split(".");
    return sum + BigInt(whole) * cents + BigInt(fraction.padEnd(2, "0"));
  }, BigInt(0));
  return (total / cents).toString() + "." + (total % cents).toString().padStart(2, "0");
}
