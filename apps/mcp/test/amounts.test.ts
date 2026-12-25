import { describe, expect, it } from "vitest";
import { type AssetInfo, usd } from "../src/format.ts";
import { toBaseUnits } from "../src/toolkit.ts";

describe("an amount of money", () => {
  const info = { decimals: 6 } as AssetInfo;
  it.each(["0,25", "1,000", "1.250,50", "1,250.50"])("%s is refused: a comma can be a decimal point or a thousands separator", (amount) => {
    expect(() => toBaseUnits({ amount }, info, "USDC")).toThrow(/comma/);
  });
  it("with a decimal point is taken as written", () => {
    expect([".5", "0.25", "1250.5"].map((amount) => toBaseUnits({ amount }, info, "USDC"))).toEqual(["500000", "250000", "1250500000"]);
  });
  it("in dollars has at least two decimals", () => {
    expect([0.99999, 0.5, 0.25, 0.0123, 1e-13, -0.99999, 1234.5].map(usd)).toEqual(["$1.00", "$0.50", "$0.25", "$0.0123", "$0.00", "$-1.00", "$1,234.50"]);
  });
});
