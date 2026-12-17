/**
 * The strategy form's stock pricing policy: a saved strategy reads as its policy, the payload carries the policy with the older stock
 * rules written to match, and every policy but the strict one needs a premium limit.
 */
import { describe, expect, it } from "vitest";
import { StrategyInput, type PricingPolicy, type Strategy } from "@diversify/shared";
import { buildStrategies } from "../src/dev/mock-data.ts";
import { buildInput, draftFromStrategy, emptyDraft } from "../src/features/strategies/strategy-draft.ts";

const saved = (over: Partial<Strategy> = {}): Strategy => ({ ...buildStrategies()[0]!, ...over });

/** A new strategy's draft made valid: a name and a basket, paying from a wallet that exists. */
const valid = (policy: PricingPolicy, over: Record<string, unknown> = {}) => ({
  ...draftFromStrategy(saved()),
  pricingPolicy: policy,
  ...over,
});

describe("the pricing policy in the strategy form", () => {
  it("starts new strategies on buying at once (ANY_TIME_DEX) and reads a saved one by its policy", () => {
    expect(emptyDraft().pricingPolicy).toBe("ANY_TIME_DEX");
    for (const policy of ["STRICT_MARKET_HOURS", "EXTENDED_HOURS", "ADAPTIVE", "TWENTY_FOUR_SEVEN_VERIFIED", "ANY_TIME_DEX"] as const) {
      expect(draftFromStrategy(saved({ pricingPolicy: policy })).pricingPolicy).toBe(policy);
    }
  });

  it("sends the policy with the older rules written to match, and the premium limit", () => {
    const expected: [PricingPolicy, "market_hours" | "any"][] = [
      ["STRICT_MARKET_HOURS", "market_hours"],
      ["EXTENDED_HOURS", "market_hours"],
      ["ADAPTIVE", "any"],
      ["TWENTY_FOUR_SEVEN_VERIFIED", "any"],
    ];
    for (const [policy, hours] of expected) {
      const { input, errors } = buildInput(valid(policy));
      expect(errors, policy).toEqual({});
      expect(input).toMatchObject({ pricingPolicy: policy, stockRules: { tradingHours: hours, maxPremiumPct: 2, closedMarket: "wait" } });
      expect(StrategyInput.safeParse(input).success).toBe(true);
    }
  });

  it("refuses a blank premium limit for every policy but the strict one", () => {
    for (const policy of ["EXTENDED_HOURS", "ADAPTIVE", "TWENTY_FOUR_SEVEN_VERIFIED"] as const) {
      const { input, errors } = buildInput(valid(policy, { stockPremium: "" }));
      expect(input, policy).toBeNull();
      expect(errors.stockPremium, policy).toBeTruthy();
    }
    const strict = buildInput(valid("STRICT_MARKET_HOURS", { stockPremium: "" }));
    expect(strict.errors).toEqual({});
    expect(strict.input).toMatchObject({ pricingPolicy: "STRICT_MARKET_HOURS", stockRules: { maxPremiumPct: null } });
  });

  it("keeps a saved last-close fallback with the any-time policy only", () => {
    const legacy = draftFromStrategy(
      saved({
        pricingPolicy: "TWENTY_FOUR_SEVEN_VERIFIED",
        stockRules: { tradingHours: "any", maxPremiumPct: 1, closedMarket: "last_close", maxLastClosePremiumPct: null },
      }),
    );
    expect(legacy.legacyLastClose).toBe(true);
    expect(buildInput(legacy).input?.stockRules).toMatchObject({ closedMarket: "last_close" });
    // Any other policy drops it: none of them offers it.
    expect(buildInput({ ...legacy, pricingPolicy: "ADAPTIVE" }).input?.stockRules).toMatchObject({ closedMarket: "wait" });
    expect(buildInput({ ...legacy, pricingPolicy: "STRICT_MARKET_HOURS" }).input?.stockRules).toMatchObject({ closedMarket: "wait" });
  });
});
