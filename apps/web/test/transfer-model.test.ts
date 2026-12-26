/**
 * The transfers list: what needs the owner, and the order it is shown in.
 */
import type { BridgeOp } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { canResolve, splitTransfers, strategyTransfers } from "../src/features/activity/transfer-model";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const HOUR = 3_600_000;

const op = (p: Partial<BridgeOp> & { id: string }): BridgeOp =>
  ({
    state: "BRIDGE_PENDING",
    adapter: "relay",
    kind: "lane",
    strategyId: "s1",
    mode: "live",
    sourceChain: "ethereum",
    destChain: "solana",
    sourceWalletId: "w1",
    destWalletId: "w2",
    recipient: "r",
    sourceAsset: "usdc",
    destAsset: "usdc",
    amount: "100000000",
    createdAt: ago(HOUR),
    sourceTxs: [{ label: "deposit", hash: "0xa", state: "confirmed" }],
    sourceTxHash: "0xa",
    destTxs: [],
    ...p,
  }) as BridgeOp;

describe("transfer order", () => {
  it("puts a stopped transfer first, then those moving, then the finished ones, each newest first", () => {
    const list = [
      op({ id: "done-old", state: "DELIVERED", createdAt: ago(30 * HOUR) }),
      op({ id: "moving", createdAt: ago(1 * HOUR) }),
      op({ id: "stopped-old", state: "RECOVERY_REQUIRED", createdAt: ago(48 * HOUR) }),
      op({ id: "failed", state: "FAILED", createdAt: ago(5 * HOUR) }),
      op({ id: "moving-new", state: "SOURCE_SUBMITTED", createdAt: ago(0.1 * HOUR) }),
    ];
    const { open, past } = splitTransfers(list);
    expect(open.map((o) => o.id)).toEqual(["stopped-old", "moving-new", "moving"]);
    expect(past.map((o) => o.id)).toEqual(["failed", "done-old"]);
  });

  it("shows a strategy's own lane transfers only, the open ones first, cut to the limit", () => {
    const list = [
      op({ id: "a", state: "DELIVERED", createdAt: ago(2 * HOUR) }),
      op({ id: "b", createdAt: ago(3 * HOUR) }),
      op({ id: "other", strategyId: "s2" }),
      op({ id: "manual", kind: "manual", strategyId: null }),
      op({ id: "c", state: "DELIVERED", createdAt: ago(9 * HOUR) }),
    ];
    const { shown, total } = strategyTransfers(list, "s1", 2);
    expect(shown.map((o) => o.id)).toEqual(["b", "a"]);
    expect(total).toBe(3);
  });
});

describe("what the owner can settle", () => {
  it("is a live lane transfer that stopped for them, as the server allows", () => {
    expect(canResolve(op({ id: "x", state: "RECOVERY_REQUIRED" }))).toBe(true);
    expect(canResolve(op({ id: "x", state: "RECOVERY_REQUIRED", mode: "paper" }))).toBe(false);
    expect(canResolve(op({ id: "x", state: "RECOVERY_REQUIRED", kind: "manual" }))).toBe(false);
    // A manual bridge only while it is open whether its burn landed.
    expect(canResolve(op({ id: "x", state: "RECOVERY_REQUIRED", kind: "manual", resumeState: "SOURCE_SUBMITTED" }))).toBe(true);
    expect(canResolve(op({ id: "x", state: "RECOVERY_REQUIRED", kind: "manual", resumeState: "BRIDGE_PENDING" }))).toBe(false);
    expect(canResolve(op({ id: "x", state: "BRIDGE_PENDING" }))).toBe(false);
  });
});
