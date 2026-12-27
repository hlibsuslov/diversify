import { describe, expect, it } from "vitest";
import type { ConvertResultLeg } from "@diversify/shared";
import { amountOf, convertMood, freshReady, legInDoubt, NO_FRESH_ADDRESS, recipientOf } from "../src/features/wallets/convert-model.ts";

describe("a conversion with a transfer in doubt", () => {
  const leg = (error: string) => ({
    status: "failed" as const,
    execution: { status: "failed", fundsStatus: "UNVERIFIED", error, updatedAt: "2026-12-27T10:00:00Z" } as ConvertResultLeg["execution"],
    forward: null,
  });
  it("is examined, not mourned, until the chain has proven that nothing arrived", () => {
    const lost = leg("Transaction looks expired, but no node can prove that it never landed");
    const refused = leg("On-chain failure (transfer): execution reverted");
    expect([lost, refused].map(legInDoubt)).toEqual([true, false]);
    const over = (l: typeof lost) => convertMood({ total: 1, done: 0, failed: 1, legs: [l as ConvertResultLeg] });
    expect(over(lost)).toBe("check");
    expect(over(refused)).toBe("sad");
  });
});

describe("the recipient a choice stands for", () => {
  it("is nothing until a choice is made", () => {
    expect(recipientOf(null, NO_FRESH_ADDRESS)).toBeNull();
    expect(recipientOf("nonsense", NO_FRESH_ADDRESS)).toBeNull();
  });

  it("maps this wallet, the primary wallet, another wallet and a saved address", () => {
    expect(recipientOf("self", NO_FRESH_ADDRESS)).toEqual({ kind: "self" });
    expect(recipientOf("primary", NO_FRESH_ADDRESS)).toEqual({ kind: "primary" });
    expect(recipientOf("wallet:w_eth2", NO_FRESH_ADDRESS)).toEqual({ kind: "wallet", walletId: "w_eth2" });
    expect(recipientOf("address:0xabc", NO_FRESH_ADDRESS)).toEqual({ kind: "address", address: "0xabc" });
  });

  it("takes a typed address only once something is typed, without the spaces around it", () => {
    expect(recipientOf("new", NO_FRESH_ADDRESS)).toBeNull();
    expect(recipientOf("new", { ...NO_FRESH_ADDRESS, address: "  0x1111111111111111111111111111111111111111 " })).toEqual({
      kind: "address",
      address: "0x1111111111111111111111111111111111111111",
    });
  });
});

describe("a typed address", () => {
  const good = { address: "0x1111111111111111111111111111111111111111", password: "secret words here", saveAs: "Friend" };

  it("is ready with a valid address, the master password and a name", () => {
    expect(freshReady("ethereum", good)).toBe(true);
    expect(freshReady("ethereum", { ...good, password: "" })).toBe(false);
    expect(freshReady("ethereum", { ...good, saveAs: "   " })).toBe(false);
    expect(freshReady("ethereum", { ...good, address: "0x123" })).toBe(false);
    expect(freshReady("ethereum", { ...good, address: "" })).toBe(false);
  });
});

describe("the amount typed for one balance", () => {
  it("is everything that is free when left empty, and base units otherwise", () => {
    expect(amountOf("", 6)).toBe("max");
    expect(amountOf("  ", 6)).toBe("max");
    expect(amountOf("12.5", 6)).toBe("12500000");
    expect(amountOf("12,5", 6)).toBe("12500000");
  });

  it("refuses zero, text and more decimals than the asset has", () => {
    expect(amountOf("0", 6)).toBeNull();
    expect(amountOf("abc", 6)).toBeNull();
    expect(amountOf("-1", 6)).toBeNull();
    expect(amountOf("1.2345678", 6)).toBeNull();
  });
});

describe("the mascot over a conversion", () => {
  const leg = (swap: string, forward?: string) =>
    ({
      execution: { status: swap, updatedAt: "2026-12-27T10:00:00Z" },
      forward: forward ? { status: forward, updatedAt: "2026-12-27T10:01:00Z" } : null,
    }) as ConvertResultLeg;
  it("follows the transactions, the one that sends the result on too", () => {
    expect(convertMood({ total: 1, done: 0, failed: 0, legs: [leg("signed")] })).toBe("send");
    expect(convertMood({ total: 1, done: 0, failed: 0, legs: [leg("confirmed")] })).toBe("wait");
    expect(convertMood({ total: 1, done: 0, failed: 0, legs: [leg("confirmed", "submitted")] })).toBe("confirm");
  });
  it("tells how it ended", () => {
    expect(convertMood({ total: 2, done: 2, failed: 0, legs: [] })).toBe("glad");
    expect(convertMood({ total: 2, done: 1, failed: 1, legs: [] })).toBe("partial");
    expect(convertMood({ total: 1, done: 0, failed: 1, legs: [] })).toBe("sad");
  });
});
