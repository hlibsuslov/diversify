import { describe, expect, it } from "vitest";
import type { ActivityMove, BridgeOp } from "@diversify/shared";
import { moveCost, movePhase, moveSeconds } from "../src/features/activity/move-model.ts";

const op = {
  state: "DELIVERED",
  amount: "2500000",
  receivedAmount: "2474929000000000000",
  approvedAt: undefined,
  createdAt: "2026-12-22T09:00:00.000Z",
  plan: {},
} as unknown as BridgeOp;
const move: ActivityMove = {
  op,
  outcome: "arrived",
  steps: [
    { key: "approved", at: "2026-12-22T09:03:53.000Z" },
    { key: "arrived", at: "2026-12-22T09:04:26.000Z" },
  ],
  depositIds: [],
  batchIds: [],
};

describe("a move's state", () => {
  it("reads in words from the operation and where its money ended up", () => {
    expect(movePhase({ ...move, op: { ...op, state: "PLANNED" }, outcome: null })).toBe("waits");
    expect(movePhase({ ...move, op: { ...op, state: "BRIDGE_PENDING" }, outcome: null })).toBe("moving");
    expect(movePhase(move)).toBe("arrived");
    expect(movePhase({ ...move, op: { ...op, state: "SETTLED" }, outcome: "returned" })).toBe("returned");
    expect(movePhase({ ...move, op: { ...op, state: "RECOVERY_REQUIRED" }, outcome: null })).toBe("needsYou");
    expect(movePhase({ ...move, op: { ...op, state: "FAILED" }, outcome: null })).toBe("failed");
    expect(movePhase({ ...move, op: { ...op, state: "FAILED", retry: "pending" }, outcome: null })).toBe("retrying");
    expect(movePhase({ ...move, op: { ...op, state: "FAILED", retry: "done" }, outcome: null })).toBe("retried");
    expect(movePhase({ ...move, outcome: "lost" })).toBe("failed");
  });
});

describe("what a move cost", () => {
  it("is what was sent less what arrived, across coins with different decimals", () => {
    const cost = moveCost(move, 6, 18)!;
    expect(cost.estimate).toBe(false);
    expect(cost.usd).toBeCloseTo(0.025071, 6);
    expect(cost.pct).toBeCloseTo(1.0028, 3);
  });

  it("before arrival is the quote's figure, marked as such", () => {
    const planned = { ...op, state: "PLANNED", receivedAmount: null, plan: { lane: { quote: { outAmount: "2470000000000000000" } } } } as unknown as BridgeOp;
    const cost = moveCost({ ...move, op: planned, outcome: null }, 6, 18)!;
    expect(cost.estimate).toBe(true);
    expect(cost.usd).toBeCloseTo(0.03, 6);
  });

  it("is unknown without a quote or an arrival", () => {
    expect(moveCost({ ...move, op: { ...op, receivedAmount: null }, outcome: null }, 6, 18)).toBeNull();
  });
});

describe("how long it took", () => {
  it("counts from the approval to the money being there", () => {
    expect(moveSeconds(move)).toBe(33);
  });

  it("is unknown while it is on its way", () => {
    expect(moveSeconds({ ...move, steps: move.steps.slice(0, 1), outcome: null })).toBeNull();
  });
});
