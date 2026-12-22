/** A strategy on several chains buys chain by chain: no summed pot is ever measured against one target, and each waiting sum says what it is. */
import { describe, expect, it } from "vitest";
import type { Strategy } from "@diversify/shared";
import { owedKind } from "../src/features/strategies/lane-model.ts";
import { laneTarget, potTarget } from "../src/features/strategies/strategy-state.tsx";

const strategy = (chains: number, over: Partial<Strategy> = {}) =>
  ({
    schedule: { mode: "threshold", minBatchUsd: 5 },
    minBatchUsd: null,
    lanes: chains > 1 ? [{ chain: "solana" }, { chain: "bsc" }] : [],
    ...over,
  }) as unknown as Strategy;

describe("pot target", () => {
  it("one chain: the pot is measured against it", () => {
    expect(potTarget(strategy(1))).toBe(5);
  });

  it("two chains: none for the sum, one for each chain", () => {
    expect(potTarget(strategy(2))).toBeNull();
    expect(laneTarget(strategy(2))).toBe(5);
  });

  it("no target of zero", () => {
    expect(laneTarget(strategy(2, { schedule: { mode: "per_deposit" }, minBatchUsd: 0 } as Partial<Strategy>))).toBeNull();
  });
});

describe("what a waiting sum says", () => {
  const wait = { usd: 3, minTransferUsd: 5.8 };
  it("under the smallest transfer: how much of how much at least", () => {
    expect(owedKind(wait, true)).toBe("below");
  });
  it("enough to move: it waits for something else, which the reason names", () => {
    expect(owedKind({ usd: 6, minTransferUsd: 5.8 }, true)).toBe("waiting");
  });
  it("no amount ever moves it", () => {
    expect(owedKind({ usd: 6, minTransferUsd: null }, true)).toBe("never");
  });
  it("moves off: never promises a move", () => {
    expect(owedKind(wait, false)).toBe("off");
  });
});
