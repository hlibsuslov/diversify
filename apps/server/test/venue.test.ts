import { describe, expect, it } from "vitest";
import { beatsBy, chooseQuote } from "../src/chains/venue.ts";
import type { SwapQuote } from "../src/chains/types.ts";

const quote = (out: bigint, venue?: string): SwapQuote => ({
  dex: "jupiter",
  ...(venue ? { venue } : {}),
  assetIn: "a",
  assetOut: "b",
  amountIn: 1n,
  expectedOut: out,
  minOut: out,
  priceImpactBps: null,
  route: "",
  liquidityUsd: null,
  gasEstimate: null,
  payload: null,
  quotedAt: 0,
});
const ok = <T>(value: T): PromiseFulfilledResult<T> => ({ status: "fulfilled", value });
const failed = (reason: unknown): PromiseRejectedResult => ({ status: "rejected", reason });

describe("beatsBy", () => {
  it("needs more output than the base by the margin, and never equal output", () => {
    expect(beatsBy(1_005n, 1_000n, 50)).toBe(true);
    expect(beatsBy(1_004n, 1_000n, 50)).toBe(false);
    expect(beatsBy(1_000n, 1_000n, 0)).toBe(false);
    expect(beatsBy(1_001n, 1_000n, 0)).toBe(true);
  });
});

describe("chooseQuote", () => {
  it("takes the venue's quote only when it beats the pinned route by the margin", () => {
    expect(chooseQuote(ok(quote(1_000n)), ok(quote(1_010n, "v")), 50).venue).toBe("v");
    expect(chooseQuote(ok(quote(1_000n)), ok(quote(1_004n, "v")), 50).venue).toBeUndefined();
    expect(chooseQuote(ok(quote(1_000n)), ok(null), 50).venue).toBeUndefined();
    expect(chooseQuote(ok(quote(1_000n)), failed(new Error("down")), 50).venue).toBeUndefined();
  });

  it("takes any quote of the venue when the pinned route has none, and otherwise raises the pinned route's own error", () => {
    expect(chooseQuote(failed(new Error("no route")), ok(quote(1n, "v")), 500).venue).toBe("v");
    expect(() => chooseQuote(failed(new Error("no route")), ok(null), 50)).toThrow("no route");
    expect(() => chooseQuote(failed(new Error("no route")), failed(new Error("other")), 50)).toThrow("no route");
  });
});
