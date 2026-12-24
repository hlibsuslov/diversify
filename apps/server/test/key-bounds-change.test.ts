import { isBounded, type KeyBounds, KeyBoundsInput, NO_KEY_BOUNDS, widensBounds, withBounds } from "@diversify/shared";
import { describe, expect, it } from "vitest";

const SOON = "2030-01-01T00:00:00.000Z";
const LATER = "2031-01-01T00:00:00.000Z";
const b = (over: Partial<KeyBounds>): KeyBounds => ({ ...NO_KEY_BOUNDS, ...over });

describe("widening the bounds of a key", () => {
  it.each<[string, Partial<KeyBounds>, Partial<KeyBounds>]>([
    ["a strategy more", { strategies: ["a"] }, { strategies: ["a", "b"] }],
    ["all strategies", { strategies: [] }, { strategies: null }],
    ["more to buy with", { dailyBuyUsd: 5 }, { dailyBuyUsd: 6 }],
    ["the shared limit alone", { dailyBuyUsd: 1_000_000 }, { dailyBuyUsd: null }],
    ["more to send", { dailySendUsd: 0 }, { dailySendUsd: 1 }],
    ["a later end", { expiresAt: SOON }, { expiresAt: LATER }],
    ["no end", { expiresAt: SOON }, { expiresAt: null }],
  ])("%s widens it, and the way back doesn't", (_, before, after) => {
    expect(widensBounds(b(before), b(after))).toBe(true);
    expect(widensBounds(b(after), b(before))).toBe(false);
  });

  it("what is narrower in one and wider in another widens it", () => {
    expect(widensBounds(b({ strategies: ["a"] }), b({ strategies: ["b"] }))).toBe(true);
    expect(widensBounds(b({ strategies: ["a", "b"], dailyBuyUsd: 5 }), b({ strategies: ["a"], dailyBuyUsd: 6 }))).toBe(true);
  });

  it("the same bounds widen nothing", () => {
    const same = b({ strategies: ["a", "b"], dailyBuyUsd: 5, dailySendUsd: 1, expiresAt: SOON });
    expect(widensBounds(same, { ...same, strategies: ["b", "a"] })).toBe(false);
    expect(widensBounds(NO_KEY_BOUNDS, NO_KEY_BOUNDS)).toBe(false);
  });
});

describe("a change of the bounds", () => {
  it("leaves alone what it doesn't name, and null takes a bound off", () => {
    const before = b({ strategies: ["a"], dailyBuyUsd: 5, expiresAt: SOON });
    expect(withBounds(before, {})).toEqual(before);
    expect(withBounds(before, { dailyBuyUsd: null })).toEqual({ ...before, dailyBuyUsd: null });
    expect(withBounds(before, { strategies: ["b", "b"], expiresAt: "2030-01-01T02:00:00+02:00" })).toEqual({ ...before, strategies: ["b"] });
  });

  it("an empty list and a limit of $0 are bounds", () => {
    expect(isBounded(NO_KEY_BOUNDS)).toBe(false);
    for (const one of [{ strategies: [] }, { dailyBuyUsd: 0 }, { dailySendUsd: 0 }, { expiresAt: SOON }]) expect(isBounded(b(one))).toBe(true);
  });

  it.each([
    { strategy: ["a"] },
    { dailyBuyUsd: -1 },
    { dailyBuyUsd: Number.POSITIVE_INFINITY },
    { expiresAt: "2030-01-01" },
    { expiresAt: "2030-01-01T00:00:00" },
  ])("%o is not taken", (bad) => {
    expect(KeyBoundsInput.safeParse(bad).success).toBe(false);
  });
});
