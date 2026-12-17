/**
 * Activity feed rules: who an address is (from the owner's own data only) and which day an entry falls on in the viewer's time
 * zone, plus the transactions the details panel lists.
 */
import type { ActivityTrace, AddressBookEntry, Execution, Wallet } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { dayKey, dayName, groupByDay, resolveParty, sameAddress, traceTransactions } from "../src/features/activity/activity-model";

const wallet = (p: Partial<Wallet>): Wallet => ({
  id: "w1",
  chain: "ethereum",
  address: "0xAbC0000000000000000000000000000000000001",
  label: "Main deposits",
  role: "deposit",
  hasKey: true,
  keySource: "seed",
  vault: null,
  derivationPath: null,
  enabled: true,
  createdAt: "2026-01-01T00:00:00Z",
  ...p,
});
const entry = (p: Partial<AddressBookEntry>): AddressBookEntry => ({
  id: "a1",
  chain: "ethereum",
  address: "0x5aD3b8E1c72F94a06dB3e5C1f8A790d24B6c3E1f",
  label: "Cold storage",
  createdAt: "2026-01-01T00:00:00Z",
  ...p,
});

describe("resolveParty", () => {
  const book = {
    wallets: [wallet({}), wallet({ id: "w_sol", chain: "solana", address: "4Nd1mYQq7qkL3vTn8WcJ6pXeA2sRzHuB9fKtGoDyVa5E", label: "Solana pot" })],
    addressBook: [
      entry({ icon: { kind: "glyph", glyph: "snowflake", tone: "teal" } }),
      entry({ id: "a2", chain: "bsc", address: "0x71c0e5b8d3a24f9617c8a0e2b5d4f3917a6c8e20", label: "BNB cold" }),
    ],
  };

  it("names a saved destination with its icon, whatever the address's letter case on an EVM chain", () => {
    const party = resolveParty("ethereum", "0x5ad3b8e1c72f94a06db3e5c1f8a790d24b6c3e1f", book);
    expect(party).toEqual({
      kind: "destination",
      label: "Cold storage",
      icon: { kind: "glyph", glyph: "snowflake", tone: "teal" },
      address: entry({}).address,
    });
  });

  it("names the owner's own wallet", () => {
    expect(resolveParty("ethereum", "0xabc0000000000000000000000000000000000001", book)).toMatchObject({
      kind: "wallet",
      label: "Main deposits",
      walletId: "w1",
    });
  });

  it("prefers the address-book entry when a destination is also watched as a wallet", () => {
    const watched = { ...book, wallets: [...book.wallets, wallet({ id: "w_watch", keySource: "watch", address: entry({}).address, label: "Cold (watch)" })] };
    expect(resolveParty("ethereum", entry({}).address, watched)).toMatchObject({ kind: "destination", label: "Cold storage" });
  });

  it("does not borrow a name saved for another network", () => {
    expect(resolveParty("ethereum", "0x71c0e5b8d3a24f9617c8a0e2b5d4f3917a6c8e20", book)).toEqual({
      kind: "unknown",
      address: "0x71c0e5b8d3a24f9617c8a0e2b5d4f3917a6c8e20",
    });
  });

  it("matches Solana addresses exactly: base58 letter case is part of the address", () => {
    expect(resolveParty("solana", "4Nd1mYQq7qkL3vTn8WcJ6pXeA2sRzHuB9fKtGoDyVa5E", book)).toMatchObject({ kind: "wallet", label: "Solana pot" });
    expect(resolveParty("solana", "4nd1myqq7qkl3vtn8wcj6pxea2srzhub9fktgodyva5e", book).kind).toBe("unknown");
    expect(sameAddress("solana", "AbC", "abc")).toBe(false);
    expect(sameAddress("ethereum", "0xAbC", "0xabc")).toBe(true);
  });

  it("never invents a name for an address nobody saved", () => {
    expect(resolveParty("ethereum", "0x3c4be2d7e0a91f58c6b1d2e7f94a0b6c58d1e2f3", { wallets: [], addressBook: [] })).toEqual({
      kind: "unknown",
      address: "0x3c4be2d7e0a91f58c6b1d2e7f94a0b6c58d1e2f3",
    });
  });
});

describe("days", () => {
  it("puts a moment on the viewer's calendar day, not UTC's", () => {
    // 22:30 UTC on the 15th is already the 16th in Kyiv (UTC+2 in winter) and still the 15th in New York.
    expect(dayKey("2026-12-15T22:30:00Z", "Europe/Kyiv")).toBe("2026-12-16");
    expect(dayKey("2026-12-15T22:30:00Z", "America/New_York")).toBe("2026-12-15");
    expect(dayKey("2026-12-15T22:30:00Z", "UTC")).toBe("2026-12-15");
  });

  it("names today and yesterday in the viewer's zone, then dates, with the year once it is another year", () => {
    const now = new Date("2026-12-16T00:30:00Z"); // 02:30 on the 16th in Kyiv
    expect(dayName("2026-12-16", now, "Europe/Kyiv")).toEqual({ kind: "today" });
    expect(dayName("2026-12-15", now, "Europe/Kyiv")).toEqual({ kind: "yesterday" });
    expect(dayName("2026-12-14", now, "Europe/Kyiv")).toEqual({ kind: "date", withYear: false });
    expect(dayName("2025-12-31", now, "Europe/Kyiv")).toEqual({ kind: "date", withYear: true });
    // The same instant is still the 15th in New York: there the 15th is today.
    expect(dayName("2026-12-15", now, "America/New_York")).toEqual({ kind: "today" });
  });

  it("counts yesterday across a daylight-saving change", () => {
    // Europe switched to winter time on 25 October 2026: that day has 25 hours.
    expect(dayName("2026-10-25", new Date("2026-10-26T08:00:00Z"), "Europe/Kyiv")).toEqual({ kind: "yesterday" });
  });

  it("groups a newest-first list by day, keeping the order inside each day", () => {
    const items = [
      { id: "a", at: "2026-12-16T09:00:00Z" },
      { id: "b", at: "2026-12-16T01:00:00Z" },
      { id: "c", at: "2026-12-15T23:00:00Z" },
      { id: "d", at: "2026-12-14T12:00:00Z" },
    ];
    const groups = groupByDay(items, (i) => i.at, "UTC");
    expect(groups.map((g) => [g.key, g.items.map((i) => i.id)])).toEqual([
      ["2026-12-16", ["a", "b"]],
      ["2026-12-15", ["c"]],
      ["2026-12-14", ["d"]],
    ]);
    // In Kyiv 23:00 UTC on the 15th is the 16th: it joins the first day.
    expect(groupByDay(items, (i) => i.at, "Europe/Kyiv").map((g) => g.items.length)).toEqual([3, 1]);
  });

  it("never splits one day into two groups when the list is out of order", () => {
    const items = [{ at: "2026-12-16T09:00:00Z" }, { at: "2026-12-15T09:00:00Z" }, { at: "2026-12-16T08:00:00Z" }];
    expect(groupByDay(items, (i) => i.at, "UTC").map((g) => g.key)).toEqual(["2026-12-16", "2026-12-15"]);
  });
});

describe("traceTransactions", () => {
  const ex = (p: Partial<Execution>): Execution =>
    ({
      id: "x",
      kind: "auto_buy",
      chain: "ethereum",
      assetIn: "usdc",
      assetOut: "link",
      amountIn: "1",
      txHash: null,
      ...p,
    }) as Execution;
  const trace = {
    batch: {},
    health: "completed",
    sources: [
      { deposit: { id: "d1", chain: "ethereum", txHash: "0xdep", asset: "usdc", simulated: false } },
      { deposit: { id: "d2", chain: "ethereum", txHash: "0xtest", asset: "usdc", simulated: true } },
      { deposit: null },
    ],
    legs: [
      { execution: ex({ id: "g", kind: "gas_topup", txHash: "0xgas", assetOut: "native" }), delivery: { execution: null } },
      { execution: ex({ id: "b1", txHash: "0xbuy" }), delivery: { execution: ex({ id: "f1", kind: "forward", txHash: "0xfwd", assetIn: "link" }) } },
      { execution: ex({ id: "b2", txHash: null }), delivery: { execution: null } },
    ],
  } as unknown as ActivityTrace;

  it("lists deposits, then each buy with its transfer, skipping test deposits and what has no transaction yet", () => {
    expect(traceTransactions(trace).map((r) => [r.kind, r.hash])).toEqual([
      ["deposit", "0xdep"],
      ["gas", "0xgas"],
      ["buy", "0xbuy"],
      ["transfer", "0xfwd"],
    ]);
  });
});
