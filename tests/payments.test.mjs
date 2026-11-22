import assert from "node:assert/strict";
import test from "node:test";
import { formatMyr, validAmount } from "../src/lib/payments/money.ts";

test("accepts exact MYR decimal strings and rejects rounding or numeric exponent input", () => {
  assert.equal(validAmount("0.01", false), "0.01");
  assert.equal(validAmount("9999999999.99", false), "9999999999.99");
  assert.equal(validAmount("0.00", true), "0.00");
  for (const value of ["0.00", "1.001", "1e2", "-1", "10000000000", "1,000", "Infinity", " 10 "]) {
    assert.equal(validAmount(value, false), null);
  }
  assert.equal(formatMyr("9007199254740993.01"), "RM 9,007,199,254,740,993.01");
  assert.equal(formatMyr("0.1"), "RM 0.10");
});
