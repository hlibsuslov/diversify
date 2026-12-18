/**
 * The strategy form's stock pricing policy: a saved strategy reads as its policy, the payload carries the policy with the older stock
 * rules written to match, and every policy but the strict one needs a premium limit.
 */
import { describe, expect, it } from "vitest";
import { StrategyInput, type PricingPolicy, type Strategy } from "@diversify/shared";
import { buildStrategies } from "../src/dev/mock-data.ts";
import { buildInput, draftFromStrategy, emptyDraft, newStrategyDraft } from "../src/features/strategies/strategy-draft.ts";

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

  it("starts a new strategy on the owner's default policy from Settings, and on buying at once without one", () => {
    expect(newStrategyDraft().pricingPolicy).toBe("ANY_TIME_DEX");
    for (const policy of ["STRICT_MARKET_HOURS", "EXTENDED_HOURS", "ADAPTIVE", "TWENTY_FOUR_SEVEN_VERIFIED"] as const) {
      expect(newStrategyDraft("", policy).pricingPolicy).toBe(policy);
    }
    // Only the policy follows the setting: the rest of the form is the same.
    expect({ ...newStrategyDraft("", "ADAPTIVE"), pricingPolicy: "ANY_TIME_DEX" }).toEqual(newStrategyDraft());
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

describe("the guard against the last close (ANY_TIME_DEX)", () => {
  const rules = (over: Record<string, unknown> = {}) => ({
    tradingHours: "any" as const,
    maxPremiumPct: 2,
    closedMarket: "wait" as const,
    maxLastClosePremiumPct: null,
    ...over,
  });

  it("is off when the field is blank, and a saved value comes back into the form", () => {
    expect(emptyDraft().stockLastClosePremium).toBe("");
    expect(buildInput(valid("ANY_TIME_DEX")).input?.stockRules).toMatchObject({ maxLastClosePremiumPct: null });
    const saved5 = draftFromStrategy(saved({ pricingPolicy: "ANY_TIME_DEX", stockRules: rules({ maxLastClosePremiumPct: 5 }) }));
    expect(saved5.stockLastClosePremium).toBe("5");
    expect(buildInput(saved5).input?.stockRules).toMatchObject({ maxLastClosePremiumPct: 5 });
  });

  it("takes a percent from 0.1 to 50, with a decimal comma, and refuses anything else", () => {
    expect(buildInput(valid("ANY_TIME_DEX", { stockLastClosePremium: "2,5" })).input?.stockRules).toMatchObject({ maxLastClosePremiumPct: 2.5 });
    for (const bad of ["0", "0.05", "51", "abc", "-1"]) {
      const { input, errors } = buildInput(valid("ANY_TIME_DEX", { stockLastClosePremium: bad }));
      expect(input, bad).toBeNull();
      expect(errors.stockLastClosePremium, bad).toBeTruthy();
    }
  });

  it("is not sent, and not checked, under any other policy", () => {
    for (const policy of ["STRICT_MARKET_HOURS", "EXTENDED_HOURS", "ADAPTIVE", "TWENTY_FOUR_SEVEN_VERIFIED"] as const) {
      const { input, errors } = buildInput(valid(policy, { stockLastClosePremium: "200" }));
      expect(errors, policy).toEqual({});
      expect(input?.stockRules, policy).toMatchObject({ maxLastClosePremiumPct: null });
    }
  });
});
