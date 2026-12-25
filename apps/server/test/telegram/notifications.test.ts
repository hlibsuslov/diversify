import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_BASKET_ITEMS, NATIVE, type Strategy, type Wallet } from "@diversify/shared";
import { MOCK_TOKENS, registerMockToken } from "../../src/chains/mock/driver.ts";
import { CB, esc, failuresMessage, killSwitchMessage, lateDepositMessage, link } from "../../src/notify/telegram-format.ts";
import { CAPTION_MAX, journalLine, visibleLength, type JournalEntry } from "../../src/notify/telegram-screens.ts";
import { configureAndBind, dayCard, harness, message, OWNER, PASSWORD, tap, type Harness } from "./helpers.ts";

const E18 = 10n ** 18n;
const NOW = new Date("2026-12-09T09:00:00Z");

const BUY = {
  kind: "buy",
  at: NOW,
  status: "confirmed",
  strategy: "BTC stack",
  amountIn: "50",
  symbolIn: "USDC",
  amountOut: "0.0007",
  atLeast: false,
  symbolOut: "WBTC",
  paidTo: null,
  reason: null,
  txUrl: null,
  paper: false,
} as const satisfies JournalEntry;
const ROUTE = { strategy: "S", amount: "1", symbol: "USDC", destSymbol: "USDC", fromChain: "Ethereum", toChain: "Solana" };

describe("formatting", () => {
  it("escapes every interpolated value for HTML parse mode", () => {
    expect(esc(`<b>"Tom & Jerry"</b>`)).toBe("&lt;b&gt;&quot;Tom &amp; Jerry&quot;&lt;/b&gt;");
    const m = lateDepositMessage(
      [
        {
          amount: "1.5",
          symbol: "<X>",
          usdValue: 3000,
          walletLabel: "Main & <i>hot</i>",
          chainName: "Ethereum",
          txUrl: "https://etherscan.io/tx/0x1?a=1&b=<2>",
        },
      ],
      NOW,
    );
    expect(m.text).toContain("Main &amp; &lt;i&gt;hot&lt;/i&gt;");
    expect(m.text).toContain("&lt;X&gt;");
    expect(m.text).toContain(`<a href="https://etherscan.io/tx/0x1?a=1&amp;b=&lt;2&gt;">`);
    expect(m.text).not.toMatch(/<i>hot/);

    const evil = "<b>&";
    const lines = [
      journalLine({ kind: "deposit", at: NOW, amount: "1", symbol: evil, usdValue: 1, wallet: evil, txUrl: null, simulated: false, pending: false }),
      journalLine({ ...BUY, strategy: evil, symbolIn: evil, symbolOut: evil, paidTo: evil }),
      journalLine({ ...BUY, status: "failed", reason: evil }),
      journalLine({ kind: "transfer", at: NOW, end: "failed", received: null, reason: evil, item: { ...ROUTE, symbol: evil } }),
    ];
    for (const l of lines) {
      expect(l).toContain("&lt;b&gt;&amp;");
      expect(l).not.toContain(evil);
    }
  });

  it("links only real https explorers", () => {
    expect(link("#tx/0xabc", "tx")).toBe("");
    expect(link("javascript:alert(1)", "tx")).toBe("");
    expect(link("https://solscan.io/tx/1", "tx")).toContain("href");
  });

  it("marks paper trades", () => {
    expect(journalLine({ ...BUY, paper: true })).toContain("(paper)");
    expect(journalLine(BUY)).not.toContain("paper");
  });

  it("says who a direct buy paid, and never presents a guaranteed minimum as a receipt", () => {
    const measured = journalLine({ ...BUY, paidTo: "Ledger <cold>" });
    expect(measured).toContain("paid to Ledger &lt;cold&gt;");
    expect(measured).not.toContain("at least");
    expect(journalLine({ ...BUY, atLeast: true })).toContain("at least 0.0007 WBTC");
    expect(journalLine(BUY)).not.toContain("paid to");
  });

  it("failures ping; reasons are escaped", () => {
    const f = failuresMessage("S", "BSC", [{ what: "auto buy BNB → CAKE", reason: "price impact <3%> too high", paper: false, txUrl: null }], NOW);
    expect(f.silent).toBe(false);
    expect(f.text).toContain("price impact &lt;3%&gt; too high");
    expect(killSwitchMessage(true, "<admin>", NOW).text).toContain("By &lt;admin&gt;");
  });
});

describe("notifications from engine events", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
    await configureAndBind(h);
    h.bot.start();
  });
  afterEach(async () => {
    await h.close();
  });

  async function wallet(): Promise<Wallet> {
    const res = await h.call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits <main>" });
    expect(res.status, res.raw).toBe(200);
    h.app.chains.mock.injectDeposit(res.body.address, NATIVE, 1n * E18);
    await h.app.monitor.tick("mock");
    return res.body;
  }

  async function strategy(walletId: string): Promise<Strategy> {
    const [, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address);
    const basket = await h.call<{ id: string }>("POST", "/api/baskets", {
      name: "Majors",
      chain: "mock",
      items: [
        { token: mBTC, weightBps: 6000 },
        { token: mETH, weightBps: 4000 },
      ],
    });
    expect(basket.status, basket.raw).toBe(200);
    const res = await h.call<Strategy>("POST", "/api/strategies", {
      name: "Stack & hold",
      enabled: true,
      walletId,
      percentBps: 5000,
      triggerAssets: ["*", NATIVE],
      allocation: { mode: "basket", basketId: basket.body.id },
      maxAssetsPerBuy: 2,
    });
    expect(res.status, res.raw).toBe(200);
    return res.body;
  }

  it("never writes raw base units of a token it cannot read", async () => {
    const w = await wallet();
    h.app.chains.mock.injectDeposit(w.address, "0x00000000000000000000000000000000000000ab", 5n * E18);
    await h.app.monitor.tick("mock");
    await vi.waitFor(async () => {
      await h.bot.flushBursts();
      expect(dayCard(h)).toContain("unknown amount");
    });
    expect(
      h.tg
        .shown()
        .map((s) => s.text)
        .join("\n"),
    ).not.toContain("5000000000000000000");
  });

  it("puts deposits, work in progress and buys on one card, marked PAPER, and honours toggles", async () => {
    const w = await wallet();
    await strategy(w.id);
    await vi.waitFor(async () => {
      await h.bot.flushBursts();
      expect(dayCard(h)).toContain("Deposits: <b>1</b>");
    });
    expect(dayCard(h).split("\n")[0]).toContain("PAPER");
    expect(dayCard(h)).toContain("Deposits &lt;main&gt;");
    expect(dayCard(h)).not.toContain("<a href"); // simulator explorer links are not real URLs
    const sent = h.tg.sent().length;
    expect(h.tg.sent().at(-1)!.params.disable_notification).toBe(true);

    const sim = await h.call("POST", "/api/deposits/simulate", { walletId: w.id, asset: NATIVE, amount: (2n * E18).toString() });
    expect(sim.status, sim.raw).toBe(200);
    await h.app.scheduler.tick();
    const legs = h.app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).items;
    expect(legs).toHaveLength(2);
    await vi.waitFor(async () => {
      await h.bot.flushBursts();
      expect(dayCard(h)).toContain("In progress: 2 buys");
    });
    expect(dayCard(h)).toContain("Deposits: <b>2</b>");

    for (const e of legs) await h.app.executor.drive(e.id);
    await vi.waitFor(async () => {
      await h.bot.flushBursts();
      expect(dayCard(h)).toContain("Buys: <b>2</b>");
    });
    expect(dayCard(h)).not.toContain("In progress");
    expect(dayCard(h).match(/✅ .*\(paper\) · Stack &amp; hold/g)).toHaveLength(2);
    // All of it in the message that was there: nothing new in the chat.
    expect(h.tg.sent()).toHaveLength(sent);

    await h.call("PATCH", "/api/integrations/telegram", { notifications: { deposits: false } });
    await h.call("POST", "/api/deposits/simulate", { walletId: w.id, asset: NATIVE, amount: E18.toString() });
    await new Promise((r) => setTimeout(r, 50));
    await h.bot.flushBursts();
    expect(dayCard(h)).not.toMatch(/Deposits|💰/);
    expect(dayCard(h)).toContain("Buys: <b>2</b>");
  });

  it("a full basket: 60 buys of one deposit, and every message and screen stays within Telegram's limits", async () => {
    const w = await wallet();
    const tokens = Array.from({ length: MAX_BASKET_ITEMS }, (_, i) => `0x${(0xa000 + i).toString(16).padStart(40, "0")}`);
    tokens.forEach((address, i) => registerMockToken({ address, symbol: `WIDE${i}`, name: `Wide token <${i}>`, decimals: 18, priceUsd: 1 + i }));
    const items = tokens.map((token, i) => ({ token, weightBps: i < 40 ? 167 : 166 }));
    const basket = await h.call<{ id: string }>("POST", "/api/baskets", { name: "Wide", chain: "mock", items });
    expect(basket.status, basket.raw).toBe(200);
    const made = await h.call<Strategy>("POST", "/api/strategies", {
      name: "Sixty at once",
      enabled: true,
      walletId: w.id,
      percentBps: 10_000,
      triggerAssets: ["*", NATIVE],
      allocation: { mode: "basket", basketId: basket.body.id },
      maxAssetsPerBuy: "all",
    });
    expect(made.status, made.raw).toBe(200);
    await h.call("POST", "/api/deposits/simulate", { walletId: w.id, asset: NATIVE, amount: (100n * E18).toString() });
    await h.app.scheduler.tick();
    const legs = h.app.store.listExecutions({ kind: "auto_buy", limit: 100, offset: 0 }).items;
    expect(legs).toHaveLength(MAX_BASKET_ITEMS);
    for (const e of legs) await h.app.executor.drive(e.id);
    await vi.waitFor(async () => {
      await h.bot.flushBursts();
      expect(dayCard(h)).toContain(`Buys: <b>${MAX_BASKET_ITEMS}</b>`);
    });
    // Every screen the owner can open, with the basket's 60 tokens held and 60 buys in the journal.
    await h.bot.handleUpdate(message(OWNER, "/start"));
    const screens = [
      CB.portfolio,
      CB.wholePortfolio,
      CB.activity(0),
      CB.activity(5),
      CB.strategies,
      CB.strategy(made.body.id),
      CB.needs,
      CB.addresses,
      CB.reports,
      CB.home,
    ];
    for (const screen of screens) await tap(h, screen);
    const shown = h.tg.shown();
    expect(shown.length).toBeGreaterThan(screens.length);
    for (const m of shown) {
      const caption = m.params.caption !== undefined || m.params.media !== undefined;
      if (!m.params.rich_message) expect(visibleLength(m.text), m.text.slice(0, 80)).toBeLessThanOrEqual(caption ? CAPTION_MAX : 4096);
      else expect((m.params.rich_message as { blocks: unknown[] }).blocks.length).toBeLessThanOrEqual(500);
    }
  });

  it("reports every send an API key makes, with sound", async () => {
    const [mUSD] = MOCK_TOKENS.map((t) => t.address) as [string];
    const w = await wallet();
    h.app.chains.mock.injectDeposit(w.address, mUSD, 50_000_000n);
    const key = (await h.call<{ secret: string }>("POST", "/api/api-keys", { name: "<laptop>", scope: "full", password: PASSWORD })).body.secret;
    const to = (await h.call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Savings" })).body;
    const headers = { authorization: `Bearer ${key}` };
    const preview = await h.server.inject({
      method: "POST",
      url: "/api/send/preview",
      headers,
      payload: { walletId: w.id, asset: mUSD, amount: "20000000", to: { kind: "wallet", walletId: to.id } },
    });
    const sent = await h.server.inject({
      method: "POST",
      url: "/api/send/execute",
      headers,
      payload: { ...preview.json().confirmation, idempotencyKey: "telegram-test", confirm: true },
    });
    expect(sent.statusCode, sent.body).toBe(200);
    await vi.waitFor(() => expect(h.tg.sent().some((s) => s.text.includes("API key sends funds"))).toBe(true));
    const [m, ...more] = h.tg.sent().filter((s) => s.text.includes("API key sends funds"));
    expect(more).toEqual([]);
    expect(m!.params.disable_notification).toBe(false);
    expect(m!.text).toContain("20 mUSD");
    // A key can rename a wallet: the address says where it really goes.
    expect(m!.text).toContain(`→ Savings (${to.address.slice(0, 6)}…${to.address.slice(-4)})`);
    expect(m!.text).toContain("&lt;laptop&gt;");
    expect(m!.text).toContain("PAPER");
  });

  it("reports free money an API key puts into a strategy, and where its buys go", async () => {
    const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
    const w = await wallet();
    h.app.chains.mock.injectDeposit(w.address, mUSD, 50_000_000n);
    const key = (await h.call<{ secret: string }>("POST", "/api/api-keys", { name: "<laptop>", scope: "admin" })).body.secret;
    const cold = "0x1111111111111111111111111111111111111111";
    expect((await h.call("POST", "/api/address-book", { chain: "mock", address: cold, label: "Cold", password: PASSWORD })).status).toBe(200);
    const basket = (await h.call<{ id: string }>("POST", "/api/baskets", { name: "B", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] })).body;
    const s = await h.call<{ id: string }>("POST", "/api/strategies", {
      name: "Stack <b>",
      enabled: true,
      walletId: w.id,
      percentBps: 10_000,
      triggerAssets: [mUSD],
      allocation: { mode: "basket", basketId: basket.id },
      destination: { mode: "forward", address: cold },
    });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const res = await h.server.inject({
      method: "POST",
      url: `/api/strategies/${s.body.id}/fund`,
      headers: { authorization: `Bearer ${key}` },
      payload: { asset: mUSD, amount: "20000000" },
    });
    expect(res.statusCode, res.body).toBe(200);
    await vi.waitFor(() => expect(h.tg.sent().some((m) => m.text.includes("API key funds a strategy"))).toBe(true));
    const m = h.tg.sent().find((x) => x.text.includes("API key funds a strategy"))!;
    expect(m.params.disable_notification).toBe(false);
    for (const part of ["20 mUSD", "→ Stack &lt;b&gt;", "0x1111…1111", "&lt;laptop&gt;", "Not in the daily limit"]) expect(m.text).toContain(part);
  });

  it("reports an emergency stop from the admin panel, but not its own", async () => {
    await h.call("POST", "/api/settings/kill-switch", { on: true, reason: "<maintenance>" });
    await vi.waitFor(() => expect(h.tg.sent().some((s) => s.text.includes("Emergency stop is ON"))).toBe(true));
    const sent = h.tg.sent().find((s) => s.text.includes("Emergency stop is ON"))!;
    expect(sent.params.disable_notification).toBe(false);
    expect(sent.text).not.toContain("<maintenance>");

    await h.bot.handleUpdate(message(OWNER, "/resume"));
    const resume = (h.tg.sent().at(-1)!.params.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]![0]!;
    const before = h.tg.sent().length;
    await tap(h, resume.callback_data);
    expect(h.app.store.getSettings().killSwitch).toBe(false);
    // The outcome is an edit of the panel, no echo; the alert that rang says it is over.
    await vi.waitFor(() => expect([...h.tg.chat().values()].map((m) => m.text)).toContain("▶️ Trading runs again."));
    expect(h.tg.sent().length).toBe(before);
  });

  it("forwards an unexplained coin arrival to the owner, escaped and silent", async () => {
    h.app.bus.log("warn", "monitor.unexplained", "1.5 ETH arrived on <Main> without a visible transfer (likely an internal transfer).", {
      walletId: "w",
      chain: "ethereum",
      amount: "1",
      height: "9",
    });
    await vi.waitFor(() => expect(h.tg.sent().some((s) => s.text.includes("Unexplained arrival"))).toBe(true));
    const sent = h.tg.sent().find((s) => s.text.includes("Unexplained arrival"))!;
    expect(sent.text).toContain("1.5 ETH arrived on &lt;Main&gt; without a visible transfer");
    expect(sent.text).not.toContain("<Main>");
    expect(sent.params.disable_notification).toBe(true);
  });

  it("says that a deposit seen too late is not invested, with its amount and what to do", async () => {
    const w = await wallet();
    await strategy(w.id);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() - 25 * 3_600_000);
    h.app.chains.mock.injectDeposit(w.address, MOCK_TOKENS[0]!.address, 10_000_000n);
    vi.mocked(Date.now).mockRestore();
    await h.app.monitor.tick("mock");
    await h.bot.flushBursts();
    const sent = h.tg.sent().find((s) => s.text.includes("Late deposit: not invested"))!;
    expect(sent.text).toContain("<b>10 mUSD</b>");
    expect(sent.text).toContain("Use wallet balance");
    expect(sent.params.disable_notification).toBeFalsy();
    expect(dayCard(h)).not.toContain("10 mUSD");
  });

  it("toggles a strategy through list → confirm → outcome", async () => {
    const w = await wallet();
    const s = await strategy(w.id);
    await h.bot.handleUpdate(message(OWNER, "/strategies"));
    const list = h.tg.sent().at(-1)!;
    expect(list.text).toContain("Stack &amp; hold");
    type Kb = { inline_keyboard: { text: string; callback_data: string; style?: string }[][] };
    expect((list.params.reply_markup as Kb).inline_keyboard[0]![0]).toMatchObject({ text: "🟢 Stack & hold", callback_data: `st:o:${s.id}` });

    await tap(h, CB.strategy(s.id));
    await tap(h, CB.toggleAsk(s.id));
    const yes = (h.tg.shown().at(-1)!.params.reply_markup as Kb).inline_keyboard[0]![0]!;
    expect(yes.style).toBe("danger");
    expect(h.app.store.getStrategy(s.id)!.enabled).toBe(true);
    for (const m of h.tg.shown())
      for (const b of ((m.params.reply_markup as Kb | undefined)?.inline_keyboard ?? []).flat())
        expect(Buffer.byteLength(b.callback_data ?? "")).toBeLessThanOrEqual(64);

    await tap(h, yes.callback_data);
    expect(h.app.store.getStrategy(s.id)!.enabled).toBe(false);
    expect(h.tg.shown().at(-1)!.text).toContain("is now off");
  });

  it("sends the daily summary once at the configured UTC time", async () => {
    const at = new Date();
    const hhmm = `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
    await h.call("PATCH", "/api/integrations/telegram", { notifications: { dailySummaryAtUtc: hhmm } });
    expect(await h.bot.maybeDailySummary()).toBe(true);
    expect(await h.bot.maybeDailySummary()).toBe(false);
    const summary = h.tg.sent().at(-1)!;
    expect(summary.text).toMatch(/^<b>📅 .* · PAPER<\/b>/);
    expect(summary.text).toContain("<b>Day before</b>");
    expect(summary.text).toContain("PnL, all time");
    expect(summary.params.disable_notification).toBe(true);
  });
});
