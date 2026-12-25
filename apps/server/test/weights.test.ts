import { BasketInput, MAX_BASKET_ITEMS, MaxAssetsPerBuy, weightLimitsRefusal, weightsWithin, type WeightLimits } from "@diversify/shared";
import { describe, expect, it } from "vitest";

/** Weights shared out within a cap, a floor and a stablecoin share (packages/shared/src/weights.ts). */

const none: WeightLimits = { cashBps: 0, capBps: null, floorBps: null };
const total = (w: readonly number[] | null) => (w ?? []).reduce((a, b) => a + b, 0);

describe("weightsWithin", () => {
  it("shares out in proportion, to exactly 100%", () => {
    expect(weightsWithin([1, 1, 1], none)).toEqual([3334, 3333, 3333]);
    expect(weightsWithin([3, 1], none)).toEqual([7500, 2500]);
    expect(weightsWithin([1, 1, 1], { ...none, cashBps: 1000 })).toEqual([3000, 3000, 3000]);
    expect(weightsWithin([5], none)).toEqual([10_000]);
  });

  it("a full basket: an equal split adds up to exactly 100%, a skewed one leaves every token a basis point, and both can be saved", () => {
    const token = (i: number) => `0x${i.toString(16).padStart(40, "0")}`;
    const saves = (w: number[]) =>
      BasketInput.safeParse({ name: "Full", chain: "ethereum", items: w.map((weightBps, i) => ({ token: token(i), weightBps })) }).success;
    const equal = weightsWithin(new Array<number>(MAX_BASKET_ITEMS).fill(1), none)!;
    expect([total(equal), Math.min(...equal), Math.max(...equal)]).toEqual([10_000, 166, 167]);
    const skewed = weightsWithin(
      Array.from({ length: MAX_BASKET_ITEMS }, (_, i) => 1e9 / 10 ** i),
      none,
    )!;
    expect([total(skewed), Math.min(...skewed)]).toEqual([10_000, 1]);
    expect([saves(equal), saves(skewed)]).toEqual([true, true]);
    // One more is refused, as a batch of more tokens than a basket holds is.
    expect(saves(weightsWithin(new Array<number>(MAX_BASKET_ITEMS + 1).fill(1), none)!)).toBe(false);
    expect([MaxAssetsPerBuy.safeParse(MAX_BASKET_ITEMS).success, MaxAssetsPerBuy.safeParse(MAX_BASKET_ITEMS + 1).success]).toEqual([true, false]);
  });

  it("passes what a cap takes to the others in proportion, again when that brings one of them to it", () => {
    expect(weightsWithin([80, 10, 10], { ...none, capBps: 5000 })).toEqual([5000, 2500, 2500]);
    // 60 / 30 / 10 at a cap of 40%: the second reaches the cap only with what the first gave up.
    expect(weightsWithin([60, 30, 10], { ...none, capBps: 4000 })).toEqual([4000, 4000, 2000]);
  });

  it("takes what a floor needs from the others in proportion", () => {
    expect(weightsWithin([98, 1, 1], { ...none, floorBps: 500 })).toEqual([9000, 500, 500]);
    expect(weightsWithin([60, 30, 1], { cashBps: 1000, capBps: null, floorBps: 900 })).toEqual([5400, 2700, 900]);
  });

  it("gives a token too small for a basis point one, so that the basket can be saved", () => {
    expect(weightsWithin([1e12, 1], none)).toEqual([9999, 1]);
  });

  it("keeps exact limits that leave one answer", () => {
    expect(weightsWithin([9, 1], { ...none, capBps: 5000 })).toEqual([5000, 5000]);
    expect(weightsWithin([9, 1, 5, 7], { ...none, floorBps: 2500 })).toEqual([2500, 2500, 2500, 2500]);
  });

  it("refuses limits no weights can keep, and values that are no numbers above 0", () => {
    expect(weightLimitsRefusal(3, { ...none, capBps: 3000 })).toMatch(/3 tokens at most 30% each make 90%/);
    expect(weightLimitsRefusal(3, { ...none, floorBps: 4000 })).toMatch(/at least 40% each make 120%/);
    expect(weightLimitsRefusal(2, { cashBps: 0, capBps: 1000, floorBps: 2000 })).toMatch(/floor \(20%\) is above the cap \(10%\)/);
    expect(weightLimitsRefusal(2, { ...none, cashBps: 9999 })).toMatch(/leaves nothing for 2 tokens/);
    expect(weightLimitsRefusal(0, none)).not.toBeNull();
    expect(weightsWithin([1, 1, 1], { ...none, capBps: 3000 })).toBeNull();
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(weightsWithin([1, bad], none)).toBeNull();
  });

  it("holds for any basket: whole numbers, exactly 100% with the stablecoins, every weight within its limits, the order kept", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    let kept = 0;
    for (let i = 0; i < 5000; i++) {
      const values = Array.from({ length: 1 + Math.floor(random() * 20) }, () => 10 ** (random() * 13 - 1));
      const limits: WeightLimits = {
        cashBps: random() < 0.5 ? 0 : Math.floor(random() * 9000),
        capBps: random() < 0.5 ? null : 1 + Math.floor(random() * 6000),
        floorBps: random() < 0.5 ? null : 1 + Math.floor(random() * 900),
      };
      const weights = weightsWithin(values, limits);
      expect(weights === null).toBe(weightLimitsRefusal(values.length, limits) !== null);
      if (!weights) continue;
      kept++;
      expect(total(weights) + limits.cashBps).toBe(10_000);
      for (const w of weights) {
        expect(Number.isInteger(w)).toBe(true);
        expect(w).toBeGreaterThanOrEqual(limits.floorBps ?? 1);
        expect(w).toBeLessThanOrEqual(limits.capBps ?? 10_000);
      }
      const byValue = values.map((v, k) => ({ v, w: weights[k]! })).sort((a, b) => a.v - b.v);
      for (let k = 1; k < byValue.length; k++) expect(byValue[k]!.w).toBeGreaterThanOrEqual(byValue[k - 1]!.w - 1);
    }
    expect(kept).toBeGreaterThan(1000);
  });
});
