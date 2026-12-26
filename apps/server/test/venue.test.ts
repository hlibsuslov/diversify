import { describe, expect, it } from "vitest";
import { beatsBy, chooseAmong, VenueUnavailableError, venueOf } from "../src/chains/venue.ts";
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

describe("one venue beside the pinned route", () => {
  const chooseQuote = (pinned: Parameters<typeof chooseAmong>[0], result: Parameters<typeof chooseAmong>[1][number]["result"], marginBps: number) =>
    chooseAmong(pinned, [{ result, marginBps }]);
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

describe("chooseAmong", () => {
  const pinned = ok(quote(1_000n));
  const venue = (result: PromiseSettledResult<SwapQuote | null>, marginBps = 0) => ({ result, marginBps });

  it("weighs what is left after network fees when every quote knows its own, else the outputs", () => {
    const fee = (q: SwapQuote, gasEstimate: bigint | null) => ok({ ...q, gasEstimate });
    const base = fee(quote(10_000n), 100n);
    expect(chooseAmong(base, [venue(fee(quote(10_050n, "v"), 400n))], 1).venue).toBeUndefined();
    expect(chooseAmong(base, [venue(fee(quote(10_050n, "v"), 100n))], 1).venue).toBe("v");
    expect(chooseAmong(base, [venue(fee(quote(10_050n, "v"), null))], 1).venue).toBe("v");
    expect(chooseAmong(base, [venue(fee(quote(10_050n, "v"), 400n))]).venue).toBe("v");
  });

  it("takes the venue paying most among those that beat the pinned route by their own margin, the earlier one on a tie", () => {
    const venues = (a: bigint, b: bigint) => [venue(ok(quote(a, "a")), 50), venue(ok(quote(b, "b")), 200)];
    expect(chooseAmong(pinned, venues(1_010n, 1_030n)).venue).toBe("b");
    // The second pays more but not by its larger margin: the first stands.
    expect(chooseAmong(pinned, venues(1_010n, 1_015n)).venue).toBe("a");
    expect(chooseAmong(pinned, venues(1_004n, 1_015n)).venue).toBeUndefined();
    expect(chooseAmong(pinned, venues(1_020n, 1_020n)).venue).toBe("a");
    expect(chooseAmong(pinned, []).venue).toBeUndefined();
  });

  it("ignores a venue that has nothing or failed", () => {
    expect(chooseAmong(pinned, [venue(failed(new Error("down"))), venue(ok(null)), venue(ok(quote(1_100n, "c")))]).venue).toBe("c");
    expect(chooseAmong(pinned, [venue(ok(quote(1_100n, "c"))), venue(ok(quote(1_050n, "d")))]).venue).toBe("c");
  });

  it("takes the best quote of any venue when the pinned route has none, whatever their margins", () => {
    const none = failed(new Error("no route"));
    expect(chooseAmong(none, [venue(ok(quote(1n, "a")), 500), venue(ok(quote(3n, "b")), 500)]).venue).toBe("b");
  });

  it("raises the pinned route's error when no venue has a quote, unless a venue merely could not answer: that is the error then", () => {
    const none = failed(new Error("no route"));
    expect(() => chooseAmong(none, [venue(ok(null)), venue(failed(new Error("other")))])).toThrow("no route");
    const down = new VenueUnavailableError("KyberSwap rate limit reached (HTTP 429)");
    expect(() => chooseAmong(none, [venue(ok(null)), venue(failed(down))])).toThrow(down);
    // The pinned route's quote wins over an outage of a venue, and a venue that did quote over another one's outage.
    expect(chooseAmong(pinned, [venue(failed(down))]).venue).toBeUndefined();
    expect(chooseAmong(none, [venue(failed(down)), venue(ok(quote(2n, "ok")))]).venue).toBe("ok");
  });
});

describe("the venue of a quote", () => {
  it("tells two venues apart that report the same exchange", () => {
    expect(venueOf({ dex: "jupiter", venue: "jupiter-order" })).not.toBe(venueOf({ dex: "jupiter" }));
  });
});
