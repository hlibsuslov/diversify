import { describe, expect, it } from "vitest";
import type { BridgeOp, Deposit, Execution, TraceLeg } from "@diversify/shared";
import { batchOutcome, claim, Group, groupLine, moveNews, outcomeMood, paysInto, toastAmount } from "../src/features/live/toast-model.ts";

const deposit = { id: "d1", status: "confirmed", simulated: false, walletId: "w1" } as Deposit;

describe("a pop-up's amount", () => {
  it("is rounded to what a person reads, and never base units", () => {
    expect(toastAmount("5000000000000000000", 18, "USDT")).toBe("5 USDT");
    expect(toastAmount("2474929000000000000", 18, "USDT")).toBe("2.4749 USDT");
    expect(toastAmount("5000000000000000000", null, null)).toBeNull();
  });
});

describe("who a deposit is for", () => {
  it("names the strategies that take from its wallet, lanes included", () => {
    const strategies = [
      { name: "A", walletId: "w1", lanes: [], enabled: true },
      { name: "B", walletId: "w2", lanes: [{ walletId: "w1" }], enabled: true },
      { name: "Off", walletId: "w1", lanes: [], enabled: false },
    ];
    expect(paysInto(deposit, strategies)).toBe("A, B");
  });
});

describe("the mascot over a finished batch", () => {
  const mood = (kind: "bought" | "failed", bought: number, total: number) =>
    outcomeMood({ kind, assets: Array.from({ length: bought }, () => "0x"), total, unknown: false });
  it("dances only for a whole basket", () => {
    expect(mood("bought", 3, 3)).toBe("happy");
    expect(mood("bought", 2, 3)).toBe("glad");
    expect(mood("bought", 1, 1)).toBe("glad");
  });
  it("tells a part from nothing", () => {
    expect(mood("failed", 1, 2)).toBe("partial");
    expect(mood("failed", 0, 2)).toBe("sad");
  });
});

describe("a finished batch", () => {
  const leg = (status: Execution["status"], assetOut: string, extra: Partial<Execution> = {}) => ({
    execution: { kind: "auto_buy", status, assetOut, usdValue: 2.5, error: null, errorCode: null, ...extra } as Execution,
  });

  it("is said once it is over, with what was bought", () => {
    expect(batchOutcome({ health: "in_progress", legs: [leg("confirmed", "a")] })).toBeNull();
    expect(batchOutcome({ health: "completed", legs: [leg("confirmed", "a"), leg("confirmed", "b")] })).toEqual({
      kind: "bought",
      assets: ["a", "b"],
      usd: 5,
      failed: null,
      total: 2,
      unknown: false,
    });
  });

  it("is a failure with the failed buy's error when something did not work", () => {
    const out = batchOutcome({ health: "partial", legs: [leg("confirmed", "a"), leg("failed", "b", { error: "boom", dvfCode: "DVF-BUY-004" })] });
    expect(out).toMatchObject({ kind: "failed", failed: { code: "DVF-BUY-004" }, assets: ["a"], total: 2 });
  });

  it("is in doubt, not failed, while a signed transfer of it is not settled; one the network refused has failed", () => {
    const sent = (error: string) => ({
      ...leg("confirmed", "a"),
      delivery: { execution: leg("failed", "a", { fundsStatus: "UNVERIFIED", error }).execution } as TraceLeg["delivery"],
    });
    const mood = (error: string) => outcomeMood(batchOutcome({ health: "partial", legs: [sent(error)] })!);
    expect(mood("Transaction looks expired, but no node can prove that it never landed")).toBe("check");
    expect(mood("On-chain failure (transfer): execution reverted")).toBe("partial");
  });

  it("has one mood wherever it is told: a transfer that failed counts, a buy that was cancelled or skipped by a rule does not", () => {
    const over = (health: "completed" | "partial" | "failed" | "stopped", ...legs: Parameters<typeof batchOutcome>[0]["legs"]) => {
      const out = batchOutcome({ health, legs });
      return out && outcomeMood(out);
    };
    const sent = (status: Execution["status"]) => ({ ...leg("confirmed", "c"), delivery: { execution: leg(status, "c").execution } as TraceLeg["delivery"] });
    expect(over("completed", leg("confirmed", "a"), leg("confirmed", "b"))).toBe("happy");
    expect(over("completed", leg("confirmed", "a"))).toBe("glad");
    expect(over("partial", leg("confirmed", "a"), sent("failed"))).toBe("partial");
    expect(over("partial", leg("confirmed", "a"), leg("failed", "b"))).toBe("partial");
    expect(over("partial", leg("confirmed", "a"), leg("skipped", "b"))).toBe("glad");
    expect(over("partial", leg("confirmed", "a"), leg("cancelled", "b"))).toBe("glad");
    expect(over("failed", leg("failed", "a"), leg("skipped", "b"))).toBe("sad");
    expect(over("stopped", leg("cancelled", "a"), leg("cancelled", "b"))).toBeNull();
  });

  it("is nothing when the engine itself held it back", () => {
    expect(batchOutcome({ health: "stopped", legs: [leg("skipped", "a")] })).toBeNull();
  });
});

describe("news of a move", () => {
  const op = { id: "m1", kind: "lane", mode: "live", state: "PLANNED", approvedBy: null, note: null, error: null } as BridgeOp;

  it("asks, then tells where the money is", () => {
    expect(moveNews(op)).toBe("waits");
    expect(moveNews({ ...op, state: "BRIDGE_PENDING" })).toBeNull();
    expect(moveNews({ ...op, state: "DELIVERED" })).toBe("arrived");
    expect(moveNews({ ...op, state: "SETTLED", note: "Refunded: owed to the destination lane again" })).toBe("returned");
    expect(moveNews({ ...op, state: "RECOVERY_REQUIRED" })).toBe("needsYou");
  });

  it("says nothing about paper, or a proposal the owner declined", () => {
    expect(moveNews({ ...op, mode: "paper", state: "DELIVERED" })).toBeNull();
    expect(moveNews({ ...op, state: "FAILED", error: "Cancelled by the owner; nothing was sent" })).toBeNull();
    expect(moveNews({ ...op, state: "FAILED", approvedBy: "owner", error: "The deposit reverted" })).toBe("failed");
    // Never landed, nothing lost, sent again by itself: said as that while it is ahead, and the next move speaks for itself after.
    expect(moveNews({ ...op, state: "FAILED", approvedBy: "policy", retry: "pending" })).toBe("retrying");
    expect(moveNews({ ...op, state: "FAILED", approvedBy: "policy", retry: "done" })).toBeNull();
  });
});

const memory = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
};

describe("saying something once", () => {
  it("is claimed by the first tab, and stays claimed after a reload", () => {
    const store = memory();
    expect(claim(store, "d:1", 1_000)).toBe(true);
    expect(claim(store, "d:1", 2_000)).toBe(false);
    expect(claim(store, "d:2", 2_000)).toBe(true);
  });
});

describe("quick events", () => {
  it("share one pop-up while they keep coming, and start a new one after a pause", () => {
    const group = new Group<string>("deposit", 10_000);
    const first = group.add("a", 0);
    expect(group.add("b", 3_000)).toEqual({ id: first.id, items: ["a", "b"] });
    expect(group.add("c", 20_000).items).toEqual(["c"]);
    expect(groupLine(["$5.00", null])).toBe("$5.00");
  });
});
