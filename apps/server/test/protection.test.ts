import { ChainKey, PROTECTION_MODES, protectionLimits, protectionModeOf, StrategyInput } from "@diversify/shared";
import { describe, expect, it } from "vitest";

const contexts = [true, false].flatMap((stocks) => [null, ...ChainKey.options].map((chain) => ({ stocks, chain })));

describe("protection modes", () => {
  it("each mode is recognised from its own numbers, for every kind of basket and chain", () => {
    for (const context of contexts) for (const mode of PROTECTION_MODES) expect(protectionModeOf(protectionLimits(mode, context), context)).toBe(mode);
  });

  it("each next mode is never tighter than the one before, and a stock basket never tighter than a crypto one", () => {
    const tighter = (a: object, b: object) => Object.entries(a).some(([k, v]) => v !== null && (b as Record<string, number | null>)[k]! < v);
    for (const context of contexts) {
      const [careful, balanced, persistent] = PROTECTION_MODES.map((m) => protectionLimits(m, context));
      expect(tighter(careful!, balanced!)).toBe(false);
      expect(tighter(balanced!, persistent!)).toBe(false);
    }
    for (const mode of PROTECTION_MODES)
      expect(tighter(protectionLimits(mode, { stocks: false, chain: null }), protectionLimits(mode, { stocks: true, chain: null }))).toBe(false);
  });

  it("a number changed by hand is Custom; a premium limit nothing uses doesn't count", () => {
    const crypto = { stocks: false, chain: "solana" as const };
    const limits = protectionLimits("balanced", crypto);
    expect(protectionModeOf({ ...limits, slippagePct: 0.9 }, crypto)).toBeNull();
    expect(protectionModeOf({ ...limits, stockPremiumPct: 7 }, crypto)).toBe("balanced");
    expect(protectionModeOf({ ...limits, stockPremiumPct: 7 }, { ...crypto, stocks: true })).toBeNull();
  });

  it("no mode allows the 4% premium that waiting has beaten", () => {
    for (const mode of PROTECTION_MODES) expect(protectionLimits(mode, { stocks: true, chain: "solana" }).stockPremiumPct).toBeLessThan(3.85);
  });

  it("every mode is a valid strategy", () => {
    const shape = StrategyInput.shape;
    for (const context of contexts)
      for (const mode of PROTECTION_MODES) {
        const l = protectionLimits(mode, context);
        expect(shape.slippageBps.safeParse(l.slippagePct * 100).success).toBe(true);
        expect(shape.maxPriceImpactBps.safeParse(l.maxImpactPct * 100).success).toBe(true);
        expect(shape.maxFeePct.safeParse(l.maxFeePct).success).toBe(true);
        expect(shape.retryMinutes.safeParse(l.retryMinutes).success).toBe(true);
      }
  });
});
