/**
 * The transfers list: what needs the owner, the order it is shown in, and the money in flight counted against the caps.
 */
import type { BridgeOp } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import {
  canResolve,
  canResume,
  countsInTransit,
  countsToday,
  resumeStep,
  splitTransfers,
  strategyTransfers,
  transferUsage,
} from "../src/features/activity/transfer-model";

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

describe("caps", () => {
  it("counts live lane transfers not yet over against the in-transit cap, and never paper or manual ones", () => {
    expect(countsInTransit(op({ id: "x" }))).toBe(true);
    expect(countsInTransit(op({ id: "x", state: "RECOVERY_REQUIRED" }))).toBe(true);
    for (const state of ["DELIVERED", "SETTLED", "FAILED"] as const) expect(countsInTransit(op({ id: "x", state }))).toBe(false);
    expect(countsInTransit(op({ id: "x", mode: "paper" }))).toBe(false);
    expect(countsInTransit(op({ id: "x", kind: "manual" }))).toBe(false);
  });

  it("counts what was made since 00:00 UTC against the daily cap, except one that failed before signing anything", () => {
    expect(countsToday(op({ id: "x", createdAt: ago(1 * HOUR) }), NOW)).toBe(true);
    expect(countsToday(op({ id: "x", createdAt: ago(13 * HOUR) }), NOW)).toBe(false);
    expect(countsToday(op({ id: "x", state: "FAILED", sourceTxs: [], sourceTxHash: null }), NOW)).toBe(false);
    // An approval signed but not the money's own transaction: the server still does not count it.
    expect(countsToday(op({ id: "x", state: "FAILED", sourceTxHash: null }), NOW)).toBe(false);
    expect(countsToday(op({ id: "x", state: "FAILED" }), NOW)).toBe(true);
    expect(countsToday(op({ id: "x", state: "RECOVERY_REQUIRED", sourceTxHash: null }), NOW)).toBe(true);
    expect(countsToday(op({ id: "x", mode: "paper" }), NOW)).toBe(false);
  });

  it("adds the amounts in dollars, with each chain's own decimals", () => {
    const list = [
      op({ id: "a", amount: "120000000" }),
      op({ id: "b", amount: "60000000000000000000", sourceChain: "bsc", state: "DELIVERED" }),
      op({ id: "c", amount: "500000000", createdAt: ago(30 * HOUR), state: "DELIVERED" }),
    ];
    const decimals = (o: BridgeOp) => (o.sourceChain === "bsc" ? 18 : 6);
    expect(transferUsage(list, NOW, decimals)).toEqual({ inTransitUsd: 120, todayUsd: 180 });
  });

  it("gives no figure while a counted coin's decimals are unknown", () => {
    expect(transferUsage([op({ id: "a" })], NOW, () => undefined)).toBeNull();
    expect(transferUsage([op({ id: "a", state: "DELIVERED", createdAt: ago(40 * HOUR) })], NOW, () => undefined)).toEqual({ inTransitUsd: 0, todayUsd: 0 });
  });
});

describe("canResume", () => {
  const stopped = (p: Partial<BridgeOp> = {}) => op({ id: "a", kind: "manual", state: "RECOVERY_REQUIRED", resumeState: "BRIDGE_PENDING", ...p });

  it("offers it for the owner's own transfer that asked for recovery and knows where it stopped", () => {
    expect(canResume(stopped())).toBe(true);
    expect(canResume(stopped({ mode: "paper" }))).toBe(true);
  });

  it("does not offer it in another state, without a step to return to, or for the engine's lane transfer", () => {
    expect(canResume(stopped({ state: "REQUOTE_REQUIRED" }))).toBe(false);
    expect(canResume(stopped({ state: "BRIDGE_PENDING" }))).toBe(false);
    expect(canResume(stopped({ resumeState: null }))).toBe(false);
    expect(canResume(stopped({ kind: "lane" }))).toBe(false);
  });
});

describe("resumeStep", () => {
  it("says what the engine does next from the state it returns to", () => {
    expect(resumeStep("APPROVED")).toBe("send");
    expect(resumeStep("SOURCE_SUBMITTED")).toBe("check");
    expect(resumeStep("SOURCE_CONFIRMED")).toBe("deliver");
    expect(resumeStep("BRIDGE_PENDING")).toBe("deliver");
    expect(resumeStep("DESTINATION_RECEIVED")).toBe("finish");
    expect(resumeStep("DESTINATION_EXECUTION")).toBe("finish");
  });
});
