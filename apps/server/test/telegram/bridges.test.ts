import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgePlan, BridgeState, Strategy, Wallet } from "@diversify/shared";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { insertBridgeOp, type BridgeOpRow, type NewBridgeOp } from "../../src/db/bridge-store.ts";
import { bridgeRecoveryMessage, laneProposalMessage, type TransferItem } from "../../src/notify/telegram-format.ts";
import { journalLine, type TransferEnd } from "../../src/notify/telegram-screens.ts";
import { configureAndBind, dayCard, harness, type Harness } from "./helpers.ts";

// What the owner is told about money moving between a strategy's own chains (lane transfers) and about any bridge that stopped
// for them: a stopped one pings, every other step is a line on the day's card, paper transfers are not reported, and every figure is
// read from the bridge operation's row, never from the log line that announced it.

const NOW = new Date("2026-12-18T09:00:00Z");
const USDC_ETH = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDT_BSC = "0x55d398326f99059ff775485246999027b3197955";
const USDC_BSC = "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d";

const item: TransferItem = { strategy: "Stack & <hold>", amount: "100", symbol: "USDC", destSymbol: "USDC", fromChain: "Ethereum", toChain: "BNB Smart Chain" };

describe("transfer message wording", () => {
  it("a bridge that stopped pings, says why and where to resolve it, and escapes everything", () => {
    const lane = bridgeRecoveryMessage(item, "No fill by the deadline <money in transit> & more", NOW);
    expect(lane.silent).toBe(false);
    expect(lane.text.split("\n")[0]).toBe("<b>🚨 Lane transfer needs you</b>");
    expect(lane.text).toContain("Stack &amp; &lt;hold&gt; · Ethereum → BNB Smart Chain");
    expect(lane.text).toContain("<b>100 USDC</b>");
    expect(lane.text).toContain("No fill by the deadline &lt;money in transit&gt; &amp; more");
    expect(lane.text).toContain("Resolve it in the admin panel → Activity › Transfers");
    expect(lane.text).not.toMatch(/<money|<hold>/);

    const manual = bridgeRecoveryMessage({ ...item, strategy: null }, "Circle never attested", NOW);
    expect(manual.silent).toBe(false);
    expect(manual.text.split("\n")[0]).toBe("<b>🚨 Bridge needs you</b>");
    expect(manual.text).not.toContain("Resolve it");
    expect(manual.text).toContain("Activity › Transfers");
  });

  it("a proposal pings: the owner approves a strategy's first move once, in the panel (ADR 0005)", () => {
    const p = laneProposalMessage(item, NOW);
    expect(p.silent).toBe(false);
    expect(p.text.split("\n")[0]).toBe("<b>🟡 Lane transfer waits for you</b>");
    expect(p.text).toContain("Stack &amp; &lt;hold&gt;");
    expect(p.text).toContain("<b>100 USDC</b> · Ethereum → BNB Smart Chain");
    expect(p.text).toContain("Home › Needs you");
  });

  it("a line says how a transfer stands and names a different destination coin", () => {
    const line = (end: TransferEnd, over: { received?: string; reason?: string; destSymbol?: string } = {}) =>
      journalLine({
        kind: "transfer",
        at: NOW,
        end,
        item: { ...item, destSymbol: over.destSymbol ?? "USDC" },
        received: over.received ?? null,
        reason: over.reason ?? null,
      });
    expect(line("moving")).toContain("<b>100 USDC</b> · Ethereum → BNB Smart Chain on its way");
    expect(line("moving", { destSymbol: "USDT" })).toContain("(as USDT)");
    expect(line("delivered", { received: "99.9 USDC" })).toContain("arrived as 99.9 USDC");
    expect(line("refunded", { received: "100 USDC" })).toContain("came back as 100 USDC");
    expect(line("failed", { reason: "Simulation failed <x>" })).toContain("failed, the money is back in the pot: Simulation failed &lt;x&gt;");
    expect(line("retrying")).not.toMatch(/failed/i);
  });
});

describe("notifications from lane transfers and bridges", () => {
  let h: Harness;
  let strategy: Strategy;
  let src: Wallet;
  let dst: Wallet;
  /** Messages sent before the test began (the bot says hello when it is bound). */
  let hello = 0;

  beforeEach(async () => {
    h = await harness();
    await configureAndBind(h);
    h.bot.start();
    const w = async (label: string) => (await h.call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label })).body;
    src = await w("Source");
    dst = await w("Dest");
    const [, mBTC] = MOCK_TOKENS.map((t) => t.address);
    const basket = await h.call<{ id: string }>("POST", "/api/baskets", { name: "Majors", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
    expect(basket.status, basket.raw).toBe(200);
    const res = await h.call<Strategy>("POST", "/api/strategies", {
      name: "Stack & <hold>",
      enabled: true,
      walletId: src.id,
      percentBps: 5000,
      triggerAssets: ["*"],
      allocation: { mode: "basket", basketId: basket.body.id },
      maxAssetsPerBuy: 1,
    });
    expect(res.status, res.raw).toBe(200);
    strategy = res.body;
    for (const [chain, address, symbol, decimals] of [
      ["ethereum", USDC_ETH, "USDC", 6],
      ["bsc", USDT_BSC, "USDT", 18],
      ["bsc", USDC_BSC, "USDC", 18],
    ] as const)
      h.app.store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals, logoUrl: null, source: "test", verified: true, tags: [] });
    hello = h.tg.sent().length;
  });
  afterEach(async () => {
    await h.close();
  });

  const plan = { adapter: "relay" } as unknown as BridgePlan;
  const op = (over: Partial<NewBridgeOp> = {}): BridgeOpRow =>
    insertBridgeOp(h.app.store, {
      kind: "lane",
      strategyId: strategy.id,
      adapter: "relay",
      sourceChain: "ethereum",
      destChain: "bsc",
      sourceWalletId: src.id,
      destWalletId: dst.id,
      recipient: dst.address,
      sourceAsset: USDC_ETH,
      destAsset: USDT_BSC,
      amount: "100000000",
      plan,
      createdBy: "policy",
      ...over,
    });
  /** What the engine's move() writes, then says on the bus. */
  const moveTo = (o: BridgeOpRow, state: BridgeState, fields: { error?: string | null; note?: string | null } = {}): void => {
    h.app.store.db.prepare("UPDATE bridge_ops SET state = ?, error = ?, note = ? WHERE id = ?").run(state, fields.error ?? null, fields.note ?? null, o.id);
    h.app.bus.log(state === "RECOVERY_REQUIRED" || state === "FAILED" ? "error" : "info", "bridge.state", `Bridge ${o.id}: PLANNED → ${state}`, {
      operationId: o.id,
      state,
      note: fields.note ?? fields.error ?? null,
    });
  };
  const started = (o: BridgeOpRow, paper = false) =>
    h.app.bus.log("warn", "lanes.transfer", `Lane transfer started: $1.00 FOO x → y (BAR)`, { operationId: o.id, strategyId: strategy.id, paper });
  const credit = (o: BridgeOpRow, walletId: string, asset: string, amount: string) =>
    h.app.store.addCredit({ strategyId: strategy.id, walletId, depositId: null, asset, amount, transferredFrom: o.id, note: `lane:${o.id}` });
  const sentNow = () => h.tg.sent().slice(hello);
  const texts = () => sentNow().map((s) => s.text);
  const settle = () => new Promise((r) => setTimeout(r, 30));

  it("a proposal's alert closes when it ends without an event, also while the alert is still on its way", async () => {
    const shown = () => [...h.tg.chat().values()].map((m) => m.text).filter((t) => t.includes("Lane transfer waits for you"));
    const quiet = op();
    h.app.bus.log("info", "lanes.proposal", "x", { operationId: quiet.id });
    await vi.waitFor(() => expect(shown()).toHaveLength(1));
    await h.bot.settle();
    expect(shown()).toHaveLength(1);
    h.app.store.db.prepare("UPDATE bridge_ops SET state = 'FAILED' WHERE id = ?").run(quiet.id);
    await h.bot.settle();
    expect(shown()).toHaveLength(0);

    const raced = op();
    h.app.bus.log("info", "lanes.proposal", "x", { operationId: raced.id });
    moveTo(raced, "APPROVED");
    await vi.waitFor(() => expect([...h.tg.chat().values()].filter((m) => m.text.includes("no longer waits for you"))).toHaveLength(2));
    expect(shown()).toHaveLength(0);
  });

  it("tells the owner at once, loudly, when any bridge needs them", async () => {
    const lane = op();
    moveTo(lane, "RECOVERY_REQUIRED", {
      error: "Neither the fill nor a refund showed by the deadline <in transit>",
      note: "Needs the owner: money may be in transit",
    });
    await vi.waitFor(() => expect(texts().some((t) => t.includes("Lane transfer needs you"))).toBe(true));
    const sent = h.tg.sent().find((s) => s.text.includes("Lane transfer needs you"))!;
    expect(sent.params.disable_notification).toBe(false);
    expect(sent.text).toContain("Stack &amp; &lt;hold&gt; · Ethereum → BNB Smart Chain");
    expect(sent.text).toContain("<b>100 USDC</b>");
    expect(sent.text).toContain("Neither the fill nor a refund showed by the deadline &lt;in transit&gt;");
    expect(sent.text).toContain("Resolve it in the admin panel → Activity › Transfers");

    const manual = op({ kind: "manual", strategyId: null, adapter: "cctp-v2", destAsset: USDC_BSC });
    moveTo(manual, "RECOVERY_REQUIRED", { error: "Circle never attested" });
    await vi.waitFor(() => expect(texts().some((t) => t.includes("Bridge needs you"))).toBe(true));
    const m = h.tg.sent().find((s) => s.text.includes("Bridge needs you"))!;
    expect(m.params.disable_notification).toBe(false);
    expect(m.text).not.toContain("Stack");
    expect(m.text).toContain("Circle never attested");
  });

  it("falls back to the note when the operation has no error text", async () => {
    const o = op();
    moveTo(o, "RECOVERY_REQUIRED", { note: "Needs the owner: money may be in transit" });
    await vi.waitFor(() => expect(texts().some((t) => t.includes("Needs the owner: money may be in transit"))).toBe(true));
  });

  const card = async () => {
    await settle();
    await h.bot.flushBursts();
    return dayCard(h);
  };

  it("puts live transfers on their way on the card, from their rows, and skips paper", async () => {
    const paper = op({ mode: "paper", amount: "777000000" });
    started(paper, true);
    moveTo(paper, "SOURCE_SUBMITTED");
    const a = op();
    const b = op({ sourceAsset: USDC_ETH, destAsset: USDC_BSC, amount: "25500000" });
    for (const o of [a, b]) {
      started(o);
      moveTo(o, "SOURCE_SUBMITTED");
    }
    const text = await card();
    expect(sentNow()).toHaveLength(1);
    expect(sentNow()[0]!.params.disable_notification).toBe(true);
    expect(text).toContain("In progress: 2 transfers");
    expect(text).toContain("<b>100 USDC</b> · Ethereum → BNB Smart Chain (as USDT) on its way");
    expect(text).toContain("<b>25.5 USDC</b> · Ethereum → BNB Smart Chain on its way");
    expect(text).not.toMatch(/FOO|777/);
  });

  it("says what arrived, and what came back of a refunded one, in the same message", async () => {
    const filled = op();
    moveTo(filled, "SOURCE_SUBMITTED");
    expect(await card()).toContain("on its way");
    credit(filled, dst.id, USDT_BSC, (99_900_000n * 10n ** 12n).toString());
    moveTo(filled, "DELIVERED", { note: "Delivered" });
    expect(await card()).toContain("<b>100 USDC</b> · Ethereum → BNB Smart Chain (as USDT) arrived as 99.9 USDT");

    const refunded = op();
    credit(refunded, src.id, USDC_ETH, "100000000");
    moveTo(refunded, "DELIVERED", { note: "Delivered" });
    expect(await card()).toContain("came back as 100 USDC");
    expect(await card()).not.toContain("on its way");
    expect(sentNow()).toHaveLength(1);
  });

  it("says why a transfer failed, without a sound", async () => {
    moveTo(op(), "FAILED", { error: "Simulation failed (deposit): reverted <x>. Nothing was deposited." });
    expect(await card()).toContain("Transfer fails in simulation (DVF-BRG-007): Simulation failed (deposit): reverted &lt;x&gt;. Nothing was deposited.");
    expect(sentNow().every((s) => s.params.disable_notification === true)).toBe(true);
  });

  it("leaves out bridges that are not lane transfers, and claims no arrival for one the owner settled", async () => {
    moveTo(op({ kind: "manual", strategyId: null }), "DELIVERED", { note: "Delivered" });
    moveTo(op({ kind: "manual", strategyId: null }), "FAILED", { error: "Cancelled" });
    moveTo(op({ mode: "paper" }), "FAILED", { error: "x" });
    expect(await card()).toBe("");
    expect(texts()).toEqual([]);
    moveTo(op(), "DELIVERED", { note: "Delivered" }); // settled by hand as lost: no credit was made
    expect(await card()).toContain("settled by you");
    expect(await card()).not.toMatch(/arrived|came back/);
  });

  it("the alert becomes one line once the transfer goes on, and leaves its buttons", async () => {
    const o = op();
    moveTo(o, "RECOVERY_REQUIRED", { error: "stuck" });
    await vi.waitFor(() => expect(texts().some((t) => t.includes("needs you"))).toBe(true));
    const n = sentNow().length;
    moveTo(o, "BRIDGE_PENDING");
    await vi.waitFor(() => expect([...h.tg.chat().values()]).toContainEqual({ text: "✅ The transfer no longer waits for you.", buttons: [], photo: false }));
    expect([...h.tg.chat().values()].some((m) => m.text.includes("needs you"))).toBe(false);
    expect(sentNow()).toHaveLength(n);
  });

  it("honours the toggles: confirmations gate starts and ends, failures gate a stop", async () => {
    await h.call("PATCH", "/api/integrations/telegram", { notifications: { confirmations: false } });
    const a = op();
    started(a);
    credit(a, dst.id, USDT_BSC, "1");
    moveTo(a, "DELIVERED");
    moveTo(op(), "FAILED", { error: "x" });
    expect(await card()).toBe("");
    expect(texts()).toEqual([]);
    moveTo(op(), "RECOVERY_REQUIRED", { error: "stuck" });
    await vi.waitFor(() => expect(texts().some((t) => t.includes("needs you"))).toBe(true));

    await h.call("PATCH", "/api/integrations/telegram", { notifications: { confirmations: true, failures: false } });
    const before = texts().length;
    moveTo(op(), "RECOVERY_REQUIRED", { error: "stuck again" });
    moveTo(op(), "FAILED", { error: "failed once more" });
    expect(await card()).toContain("failed once more");
    expect(
      texts()
        .slice(before)
        .some((t) => t.includes("needs you")),
    ).toBe(false);
  });
});
