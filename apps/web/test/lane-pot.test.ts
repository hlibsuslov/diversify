/** A strategy on several chains buys chain by chain: no summed pot is ever measured against one target, and each waiting sum says what it is. */
import { describe, expect, it } from "vitest";
import type { Strategy } from "@diversify/shared";
import { laneRow, owedKind } from "../src/features/strategies/lane-model.ts";
import type { BatchPreview } from "../src/lib/types.ts";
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

describe("what a chain's closed preview row says", () => {
  const plan = (legs: number, over: object = {}) =>
    ({ legs: Array(legs).fill({}), totalUsd: 3.5, feeEstimateUsd: 0.008, status: "ready", ...over }) as unknown as BatchPreview;

  it("under its target: how much more, whatever it would buy", () => {
    expect(laneRow(plan(2), 0.4, 5)).toEqual({ kind: "short", usd: 4.6 });
  });
  it("a batch: its size and fee, and that it waits when the plan says so", () => {
    expect(laneRow(plan(1), 5, 5)).toEqual({ kind: "batch", usd: 3.5, feeUsd: 0.008, waiting: false });
    expect(laneRow(plan(1, { status: "waiting" }), 3.5, null)).toMatchObject({ waiting: true });
  });
  it("no legs: waits, or nothing to buy", () => {
    expect(laneRow(plan(0, { status: "waiting" }), 9, 5)).toEqual({ kind: "waiting" });
    expect(laneRow(plan(0, { status: "empty", totalUsd: 0 }), 0, null)).toEqual({ kind: "nothing" });
  });
});
