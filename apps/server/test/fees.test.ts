import { describe, expect, it } from "vitest";
import { NATIVE } from "@diversify/shared";
import type { ChainDriver } from "../src/chains/types.ts";
import { buyFee, feeFloor, legFloor, minBuyUsd, usdText } from "../src/engine/fees.ts";

/** A driver that knows only its fees: a swap of 100 and an approval of 20 (native base units) at every level. */
const driver = (approval: boolean) =>
  ({
    estimateSwapFee: async () => 100n,
    ...(approval ? { estimateApprovalFee: async () => 20n } : {}),
  }) as unknown as ChainDriver;

describe("buyFee", () => {
  it("is the swap plus the approval a token sends first; the native coin needs none", async () => {
    expect(await buyFee(driver(true), "economy", "0xtoken", { vault: false })).toBe(120n);
    expect(await buyFee(driver(true), "economy", NATIVE, { vault: false })).toBe(100n);
  });

  it("counts no approval on chains whose swaps need none", async () => {
    expect(await buyFee(driver(false), "economy", "0xtoken", { vault: false })).toBe(100n);
  });

  it("counts a send of the output at the price of a swap, and about 2.1 times all of it through a vault", async () => {
    expect(await buyFee(driver(true), "economy", "0xtoken", { vault: false, transfers: 1 })).toBe(220n);
    expect(await buyFee(driver(true), "economy", "0xtoken", { vault: true })).toBe(252n);
  });
});

describe("the smallest buy within the fee limit", () => {
  it("is the fee of a buy over the limit: $0.024 at 2% is $1.20, at 1% $2.40", () => {
    expect(minBuyUsd(0.024, 2)).toBeCloseTo(1.2, 10);
    expect(minBuyUsd(0.024, 1)).toBeCloseTo(2.4, 10);
  });

  it("writes small fees with two significant digits and the rest in cents", () => {
    expect(usdText(0.024)).toBe("$0.024");
    expect(usdText(0.0756)).toBe("$0.076");
    expect(usdText(0.15)).toBe("$0.15");
    expect(usdText(4.4)).toBe("$4.40");
  });
});

describe("feeFloor", () => {
  const usdt = (usd: number) => ({ asset: "usdt", usd, feeUsd: 0.024 });

  it("one coin: the smallest leg is its fee over the limit, and a pot below it pays for nothing", () => {
    expect(feeFloor([usdt(4.4)], 2, 7)).toEqual({ spend: ["usdt"], minLegUsd: expect.closeTo(1.2, 10) });
    expect(feeFloor([usdt(1.19)], 2, 7)).toBeNull();
  });

  it("leaves a coin too small for a buy of its own in the pot, so it doesn't hold back the rest", () => {
    // $0.50 of ETH can't pay for a $1.00 buy at 2%; it waits, and $100 of USDT is spent on its own.
    const floor = feeFloor([usdt(100), { asset: "eth", usd: 0.5, feeUsd: 0.02 }], 2, 7);
    expect(floor?.spend).toEqual(["usdt"]);
    expect(floor?.minLegUsd).toBeCloseTo(1.2, 10);
  });

  it("leaves a coin in the pot when it pays for fewer legs than the batch wants", () => {
    // USDC alone pays for one leg ($1.50 at $1.20); with it, $101.50 could make only one leg of all seven.
    const floor = feeFloor([usdt(100), { asset: "usdc", usd: 1.5, feeUsd: 0.024 }], 2, 7);
    expect(floor?.spend).toEqual(["usdt"]);
  });

  it("spends two coins together when each pays for as many legs as the batch wants, at the floor of the poorer one", () => {
    const floor = feeFloor([usdt(10), { asset: "usdc", usd: 5, feeUsd: 0.024 }], 2, 3);
    expect(floor?.spend).toEqual(["usdt", "usdc"]);
    // USDC pays for 4.17 legs: a leg is at least $15 / 4.17 = $3.60, so its part ($1.20) still pays its own fee.
    expect(floor?.minLegUsd).toBeCloseTo(3.6, 10);
  });

  it("a coin without a fee has no floor", () => {
    expect(legFloor([{ asset: "free", usd: 5, feeUsd: 0 }], 2)).toBe(0);
    expect(feeFloor([{ asset: "free", usd: 5, feeUsd: 0 }], 2, 3)).toEqual({ spend: ["free"], minLegUsd: 0 });
  });
});
