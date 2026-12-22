import { describe, expect, it } from "vitest";
import type { BridgeOp } from "@diversify/shared";
import { delayedTo, refundedTo, stuckLaneOps } from "../src/features/strategies/transit-model.ts";

const NOW = Date.parse("2026-12-22T12:00:00.000Z");
const op = (o: Partial<BridgeOp>): BridgeOp =>
  ({
    id: "br",
    kind: "lane",
    mode: "live",
    state: "BRIDGE_PENDING",
    strategyId: "s",
    sourceChain: "solana",
    destChain: "bsc",
    createdAt: "2026-12-22T11:40:00.000Z",
    usualSec: 90,
    note: null,
    ...o,
  }) as BridgeOp;

describe("lane transfers that need a word", () => {
  it("is delayed only past twice the route's usual time", () => {
    expect(delayedTo([op({})], "s", "bsc", NOW)).toHaveLength(1);
    expect(delayedTo([op({ createdAt: "2026-12-22T11:58:00.000Z" })], "s", "bsc", NOW)).toHaveLength(0);
  });

  it("claims no delay without a usual time, or once it stopped or arrived", () => {
    for (const o of [{ usualSec: undefined }, { state: "RECOVERY_REQUIRED" as const }, { state: "SETTLED" as const }, { destChain: "solana" as const }])
      expect(delayedTo([op(o)], "s", "bsc", NOW)).toHaveLength(0);
  });

  it("says money came back only while the latest transfer to the chain was refunded", () => {
    const back = op({ id: "a", state: "SETTLED", note: "Refunded: owed to the destination lane again" });
    expect(refundedTo([back], "s", "bsc")?.id).toBe("a");
    expect(refundedTo([back, op({ id: "b", createdAt: "2026-12-22T11:50:00.000Z" })], "s", "bsc")).toBeNull();
    expect(refundedTo([op({ state: "SETTLED", note: "Refunded: it stays on the lane it came from" })], "s", "bsc")).toBeNull();
  });

  it("lists the stopped transfers the owner can settle, on Home for every strategy", () => {
    const stuck = op({ state: "RECOVERY_REQUIRED" });
    expect(stuckLaneOps([stuck, op({}), op({ state: "RECOVERY_REQUIRED", mode: "paper" }), op({ state: "RECOVERY_REQUIRED", kind: "manual" })])).toEqual([
      stuck,
    ]);
    expect(stuckLaneOps([stuck], "other")).toEqual([]);
  });
});
