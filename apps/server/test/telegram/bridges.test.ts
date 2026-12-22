import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgePlan, BridgeState, Strategy, Wallet } from "@diversify/shared";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { insertBridgeOp, type BridgeOpRow, type NewBridgeOp } from "../../src/db/bridge-store.ts";
import { bridgeRecoveryMessage, laneFinishedMessage, laneProposalMessage, laneStartedMessage, type TransferItem } from "../../src/notify/telegram-format.ts";
import { configureAndBind, harness, type Harness } from "./helpers.ts";

// What the owner is told about money moving between a strategy's own chains (lane transfers) and about any bridge that stopped
// for them: a stopped one pings, a start and an end are silent, paper transfers are not reported, and every figure is read from
// the bridge operation's row, never from the log line that announced it.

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

  it("starts are silent, one message for several, and name a different destination coin", () => {
    const one = laneStartedMessage([item], NOW);
    expect(one.silent).toBe(true);
    expect(one.text.split("\n")[0]).toBe("<b>🔀 Lane transfer started</b>");
    expect(one.text).toContain("Stack &amp; &lt;hold&gt;");
    expect(one.text).toContain("<b>100 USDC</b> · Ethereum → BNB Smart Chain");
    expect(one.text).not.toContain("(as");

    const many = laneStartedMessage([item, { ...item, strategy: "Second", destSymbol: "USDT" }], NOW);
    expect(many.silent).toBe(true);
    expect(many.text.split("\n")[0]).toBe("<b>🔀 2 lane transfers started</b>");
    expect(many.text).toContain("• Second: <b>100 USDC</b> · Ethereum → BNB Smart Chain (as USDT)");
  });

  it("every end is silent: delivered, refunded, failed", () => {
    const delivered = laneFinishedMessage("delivered", { ...item, received: "99.9", receivedSymbol: "USDC" }, NOW);
    expect(delivered.silent).toBe(true);
    expect(delivered.text.split("\n")[0]).toBe("<b>✅ Lane transfer delivered</b>");
    expect(delivered.text).toContain("Arrived: <b>99.9 USDC</b>");

    const refunded = laneFinishedMessage("refunded", { ...item, received: "100", receivedSymbol: "USDC" }, NOW);
    expect(refunded.silent).toBe(true);
    expect(refunded.text.split("\n")[0]).toBe("<b>↩️ Lane transfer refunded</b>");
    expect(refunded.text).toContain("Back on Ethereum: <b>100 USDC</b>");

    const failed = laneFinishedMessage("failed", { ...item, reason: "Simulation failed <x>" }, NOW);
    expect(failed.silent).toBe(true);
    expect(failed.text.split("\n")[0]).toBe("<b>⚠️ Lane transfer failed</b>");
    expect(failed.text).toContain("Why: Simulation failed &lt;x&gt;");
    expect(failed.text).not.toContain("<x>");

    const again = laneFinishedMessage("retrying", { ...item, reason: "The deposit can never be mined" }, NOW);
    expect(again.silent).toBe(true);
    expect(again.text.split("\n")[0]).toBe("<b>🔁 Lane transfer didn't go through, trying again</b>");
    expect(again.text).toContain("Nothing was lost");
    expect(again.text).not.toMatch(/failed|Why/i);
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

  it("reports a live start from the row, merges several into one silent message, and skips paper", async () => {
    const a = op();
    const b = op({ sourceAsset: USDC_ETH, destAsset: USDC_BSC, amount: "25500000" });
    started(a, true); // paper: nothing
    started(a);
    started(b);
    await h.bot.flushBursts();
    const msgs = sentNow().filter((s) => s.text.includes("lane transfers started"));
    expect(sentNow()).toHaveLength(1);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.params.disable_notification).toBe(true);
    expect(msgs[0]!.text).toContain("2 lane transfers started");
    expect(msgs[0]!.text).toContain("<b>100 USDC</b> · Ethereum → BNB Smart Chain (as USDT)");
    expect(msgs[0]!.text).toContain("<b>25.5 USDC</b> · Ethereum → BNB Smart Chain");
    expect(msgs[0]!.text).not.toContain("FOO");
  });

  it("a lone start is one short message", async () => {
    started(op());
    await h.bot.flushBursts();
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain("Lane transfer started");
  });

  it("reports a delivered transfer with what arrived, and a refunded one with what came back", async () => {
    const filled = op();
    credit(filled, dst.id, USDT_BSC, (99_900_000n * 10n ** 12n).toString());
    moveTo(filled, "DELIVERED", { note: "Delivered" });
    await vi.waitFor(() => expect(texts().some((t) => t.includes("Lane transfer delivered"))).toBe(true));
    const d = h.tg.sent().find((s) => s.text.includes("Lane transfer delivered"))!;
    expect(d.params.disable_notification).toBe(true);
    expect(d.text).toContain("Arrived: <b>99.9 USDT</b>");
    expect(d.text).toContain("<b>100 USDC</b> · Ethereum → BNB Smart Chain (as USDT)");

    const refunded = op();
    credit(refunded, src.id, USDC_ETH, "100000000");
    moveTo(refunded, "DELIVERED", { note: "Delivered" });
    await vi.waitFor(() => expect(texts().some((t) => t.includes("Lane transfer refunded"))).toBe(true));
    const r = h.tg.sent().find((s) => s.text.includes("Lane transfer refunded"))!;
    expect(r.params.disable_notification).toBe(true);
    expect(r.text).toContain("Back on Ethereum: <b>100 USDC</b>");
  });

  it("reports a failed transfer silently with its reason", async () => {
    const o = op();
    moveTo(o, "FAILED", { error: "Simulation failed (deposit): reverted <x>. Nothing was deposited." });
    await vi.waitFor(() => expect(texts().some((t) => t.includes("Lane transfer failed"))).toBe(true));
    const sent = h.tg.sent().find((s) => s.text.includes("Lane transfer failed"))!;
    expect(sent.params.disable_notification).toBe(true);
    expect(sent.text).toContain("Why: Transfer fails in simulation (DVF-BRG-007): Simulation failed (deposit): reverted &lt;x&gt;. Nothing was deposited.");
  });

  it("says nothing of what the owner did themselves or of bridges that are not lane transfers", async () => {
    const lost = op(); // settled by hand as lost: no credit was made
    moveTo(lost, "DELIVERED", { note: "Delivered" });
    const manual = op({ kind: "manual", strategyId: null });
    moveTo(manual, "DELIVERED", { note: "Delivered" });
    moveTo(op({ kind: "manual", strategyId: null }), "FAILED", { error: "Cancelled" });
    const paper = op({ mode: "paper" });
    moveTo(paper, "FAILED", { error: "x" });
    moveTo(op(), "SETTLED"); // a step on the way, not an end
    await settle();
    await h.bot.flushBursts();
    expect(texts()).toEqual([]);
  });

  it("an end never overtakes its own start", async () => {
    const o = op();
    started(o);
    moveTo(o, "FAILED", { error: "Gave up" });
    await vi.waitFor(() => expect(texts().some((t) => t.includes("Lane transfer failed"))).toBe(true));
    const order = texts().map((t) => (t.includes("started") ? "started" : t.includes("failed") ? "failed" : "other"));
    expect(order).toEqual(["started", "failed"]);
  });

  it("honours the toggles: confirmations gate starts and ends, failures gate a stop", async () => {
    await h.call("PATCH", "/api/integrations/telegram", { notifications: { confirmations: false } });
    const a = op();
    started(a);
    credit(a, dst.id, USDT_BSC, "1");
    moveTo(a, "DELIVERED");
    moveTo(op(), "FAILED", { error: "x" });
    await settle();
    await h.bot.flushBursts();
    expect(texts()).toEqual([]);
    moveTo(op(), "RECOVERY_REQUIRED", { error: "stuck" });
    await vi.waitFor(() => expect(texts().some((t) => t.includes("needs you"))).toBe(true));

    await h.call("PATCH", "/api/integrations/telegram", { notifications: { confirmations: true, failures: false } });
    const before = texts().length;
    moveTo(op(), "RECOVERY_REQUIRED", { error: "stuck again" });
    moveTo(op(), "FAILED", { error: "failed once more" });
    await vi.waitFor(() => expect(texts().some((t) => t.includes("Lane transfer failed"))).toBe(true));
    expect(
      texts()
        .slice(before)
        .some((t) => t.includes("needs you")),
    ).toBe(false);
  });
});
