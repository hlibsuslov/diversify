import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BooksMismatch, StuckOperation, Wallet } from "@diversify/shared";
import { booksMismatchMessage, stuckMessage, uncheckedRangeMessage } from "../../src/notify/telegram-format.ts";
import { configureAndBind, harness, type Harness } from "./helpers.ts";

// What the owner is told about books that don't agree, operations that are stuck, and deposits nobody could look for.

const NOW = new Date("2026-12-21T09:00:00Z");
const mismatch: BooksMismatch = {
  kind: "orphaned",
  strategyId: "s1",
  strategyName: "Stack & <hold>",
  walletId: null,
  chain: "solana",
  asset: "USDT",
  symbol: "USDT",
  decimals: 6,
  amount: "892000",
  executionIds: ["e1"],
};
const stuck = (over: Partial<StuckOperation> = {}): StuckOperation => ({
  id: "e1",
  kind: "buy",
  reason: "outcome_unknown",
  action: "return_to_pot",
  strategyId: "s1",
  strategyName: "Tech",
  walletId: "w1",
  chain: "solana",
  asset: "USDT",
  symbol: "USDT",
  decimals: 6,
  amount: "892000",
  since: NOW.toISOString(),
  txHash: null,
  detail: null,
  ...over,
});

describe("wording", () => {
  it("books that don't agree ping, with the strategy, the amount and what is wrong", () => {
    const m = booksMismatchMessage([mismatch], NOW);
    expect(m.silent).toBe(false);
    expect(m.text).toContain("• Stack &amp; &lt;hold&gt;: <b>0.892 USDT</b> · left out of the pot");
  });
  it("stuck operations read once per reason, however many wait", () => {
    const m = stuckMessage([stuck(), ...["a", "b", "c"].map((id) => stuck({ id, reason: "vault_locked" }))], NOW);
    expect(m.text.split("\n")[0]).toBe("<b>🟡 4 operations need you</b>");
    expect(m.text).toContain("• Tech: <b>0.892 USDT</b> · sent, but nobody can tell whether it landed");
    expect(m.text).toContain("• Tech: 3 × waits for the vault");
  });
  it("an unchecked range names the wallet and the blocks", () => {
    const m = uncheckedRangeMessage({ wallet: "Main", address: "Addr1", chain: "Solana", from: "101", to: "299" }, NOW);
    expect(m.silent).toBe(false);
    expect(m.text).toContain("Main · Solana");
    expect(m.text).toContain("<code>Addr1</code>\nBlocks 101 to 299");
  });
});

describe("notifications", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
    await configureAndBind(h);
    h.bot.start();
  });
  afterEach(async () => {
    await h.close();
  });
  const since = async (from: number, log: () => void) => {
    log();
    await new Promise((r) => setTimeout(r, 50));
    return h.tg.sent().slice(from);
  };

  it("each problem becomes one message, and one that is over closes its own", async () => {
    const w = (await h.call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Main" })).body;
    const { bus, store } = h.app;
    const texts = () => [...h.tg.chat().values()].map((m) => m.text);
    let n = h.tg.sent().length;
    const one = async (log: () => void) => {
      expect(await since(n, log)).toHaveLength(1);
      n = h.tg.sent().length;
    };
    await one(() => bus.log("error", "books.mismatch", "x", { mismatches: [mismatch] }));
    expect(await since(n, () => bus.log("info", "books.agree", "x", null))).toEqual([]);
    expect(texts()).toContain("✅ Books agree again.");
    expect(texts().some((t) => t.includes("left out of the pot"))).toBe(false);

    store.setKv("test.books", { stuck: [stuck()] });
    await one(() => bus.log("warn", "operation.stuck", "x", { stuck: [stuck()] }));
    await h.bot.settle();
    expect(texts()).not.toContain("✅ Nothing is stuck any more.");
    store.setKv("test.books", { stuck: [] });
    await h.bot.settle();
    expect(texts()).toContain("✅ Nothing is stuck any more.");
    expect(h.tg.sent()).toHaveLength(n);

    // A new one replaces the message, not the news of the one still open; what is told elsewhere keeps nothing open.
    const other = stuck({ id: "e2", strategyId: "s2", strategyName: "Metals" });
    store.setKv("test.books", { stuck: [stuck(), other, stuck({ id: "d1", reason: "deposits_left" })] });
    await one(() => bus.log("warn", "operation.stuck", "x", { stuck: [other] }));
    const open = texts().filter((t) => t.includes("operations need you"));
    expect(open).toHaveLength(1);
    expect(open[0]).toMatch(/2 operations[\s\S]*Metals[\s\S]*Tech/);
    store.setKv("test.books", { stuck: [stuck({ id: "d1", reason: "deposits_left" })] });
    await h.bot.settle();
    expect(texts().some((t) => t.includes("operations need you"))).toBe(false);

    const second: BooksMismatch = { ...mismatch, strategyId: "s2", strategyName: "Metals" };
    store.setKv("test.books", { mismatches: [mismatch, second] });
    await one(() => bus.log("error", "books.mismatch", "x", { mismatches: [second] }));
    expect(texts().find((t) => t.includes("Books don't agree"))).toMatch(/Metals[\s\S]*Stack/);

    await one(() => bus.log("warn", "monitor.unchecked", "x", { walletId: w.id, address: w.address, chain: "mock", from: "1", to: "2" }));
  });
});
