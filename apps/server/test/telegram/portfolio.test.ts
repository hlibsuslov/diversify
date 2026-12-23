import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NATIVE } from "@diversify/shared";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { CB } from "../../src/notify/telegram-format.ts";
import { type Holding, type PortfolioView, visibleLength, wholePortfolioScreen } from "../../src/notify/telegram-screens.ts";
import { configureAndBind, harness, message, OWNER, panelId, tap, type Harness } from "./helpers.ts";

// What the portfolio is worth and what was put in are said of the same assets, and every asset bought can be seen. The sums themselves are
// the portfolio page's (portfolio-model.test.ts).

const NOW = new Date("2026-12-11T12:00:00Z");
const holding = (symbol: string, valueUsd: number, putInUsd: number, over: Partial<Holding> = {}): Holding => ({
  symbol,
  valueUsd,
  putInUsd,
  pnlPct: (valueUsd / putInUsd - 1) * 100,
  stale: false,
  sold: false,
  ...over,
});
const view = (holdings: Holding[], skipped = 0): PortfolioView => {
  const [valueUsd, investedUsd] = [holdings.reduce((n, h) => n + h.valueUsd, 0), holdings.reduce((n, h) => n + h.putInUsd, 0)];
  return {
    paper: false,
    holdings,
    stale: holdings.filter((h) => h.stale).length,
    skipped,
    total: { valueUsd, investedUsd, pnlUsd: valueUsd - investedUsd, pnlPct: (valueUsd / investedUsd - 1) * 100, feesUsd: 1 },
  };
};
const refuse = (code: number, description: string) => ({ status: code, body: { ok: false, error_code: code, description } });

describe("the whole portfolio", () => {
  const table = (v: PortfolioView) => {
    const block = wholePortfolioScreen(v, NOW).rich!.find((b) => b.type === "table");
    return (block?.type === "table" ? block.cells : []).map((r) => r.map((c) => (typeof c.text === "string" ? c.text : c.text.text)));
  };

  it("lists every asset, and the rows add up to the total", () => {
    const many = Array.from({ length: 140 }, (_, i) => holding(`T${i}`, 140 - i, 100));
    const rows = table(view(many));
    expect(rows[0]).toEqual(["Asset", "Worth", "Put in", "Result"]);
    expect(rows.slice(2).map((r) => r[0])).toEqual(many.map((h) => h.symbol));
    const sum = (column: number) => rows.slice(2).reduce((n, r) => n + Number(r[column]!.replace(/[$,]/g, "")), 0);
    expect(rows[1]).toEqual(["Total", "$9,870.00", "$14,000.00", "-29.5%"]);
    expect([sum(1), sum(2)]).toEqual([9870, 14000]);
  });

  it("marks what rests on an old price, what was sold, and counts the buys left out", () => {
    const v = view([holding("OLD", 12, 10, { stale: true }), holding("GONE", 0, -2, { sold: true, pnlPct: 20 })], 3);
    expect(table(v).slice(2)).toEqual([
      ["OLD", "$12.00*", "$10.00", "+20.0%"],
      ["GONE", "sold", "-$2.00", "+20.0%"],
    ]);
    const notes = "* No price now for 1 asset: the last known one is used. 3 buys left out: what was paid or received is not known.";
    expect(wholePortfolioScreen(v, NOW).rich).toContainEqual({ type: "paragraph", text: notes });
    expect(wholePortfolioScreen(v, NOW).text).toContain(notes);
  });

  it("stays within the 500 blocks of a rich message and says what it left out", () => {
    const screen = wholePortfolioScreen(view(Array(600).fill(holding("W".repeat(40), 1e9, 1e9))), NOW);
    const blocks = screen.rich!.reduce((n, b) => n + 1 + (b.type === "table" ? b.cells.length : 0), 0);
    expect(blocks).toBeLessThanOrEqual(500);
    expect(JSON.stringify(screen.rich!.map((b) => (b.type === "table" ? b.cells.map((r) => r.map((c) => c.text)) : b.text))).length).toBeLessThan(32_768);
    expect(screen.rich!.at(-1)).toMatchObject({ type: "footer", text: expect.stringContaining("The 200 smallest are not listed") });
    // As text there is less room, and it says how much is missing.
    expect(visibleLength(screen.text)).toBeLessThanOrEqual(4096);
    expect(screen.text).toMatch(/… and \d+ more/);
  });
});

describe("in the chat", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
    await configureAndBind(h);
    for (const [i, token] of [MOCK_TOKENS[1]!, MOCK_TOKENS[2]!].entries()) {
      const wallet = (await h.call<{ id: string }>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: `W${i}` })).body;
      const items = [{ token: token.address, weightBps: 10_000 }];
      const basket = (await h.call<{ id: string }>("POST", "/api/baskets", { name: `B${i}`, chain: "mock", items })).body;
      const allocation = { mode: "basket", basketId: basket.id };
      const strategy = { name: `S${i}`, enabled: true, walletId: wallet.id, percentBps: 5000, triggerAssets: ["*", NATIVE], allocation, maxAssetsPerBuy: 1 };
      await h.call("POST", "/api/strategies", strategy);
      await h.call("POST", "/api/deposits/simulate", { walletId: wallet.id, asset: NATIVE, amount: (10n ** 17n).toString() });
    }
    await h.app.scheduler.tick();
    for (const e of h.app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).items) await h.app.executor.drive(e.id);
    // One of the two tokens has no price now: only what was paid for it is known.
    const stored = h.app.prices.storedPriceUsd.bind(h.app.prices);
    h.app.prices.storedPriceUsd = (chain, asset) => (asset.toLowerCase() === MOCK_TOKENS[2]!.address.toLowerCase() ? null : stored(chain, asset));
    h.bot["views"].forget();
    await h.bot.handleUpdate(message(OWNER, "/portfolio"));
  });
  afterEach(() => h.close());
  const last = () => [...h.tg.chat().values()].at(-1)!;

  it("one asset without a price does not make the rest look like a loss", () => {
    const [, worth, putIn] = /Worth <b>\$([\d.]+)<\/b> for \$([\d.]+) put in/.exec(last().text) ?? [];
    expect(Number(putIn)).toBeCloseTo(60, 1);
    expect(Number(worth)).toBeGreaterThan(59);
    expect(last().text).toMatch(/No price now for 1 asset: the last known one is used/);
  });

  it("the strategy and the day before say when a value rests on an old price; the other strategy does not", async () => {
    const notes: boolean[] = [];
    for (const s of h.app.store.listStrategies()) {
      await tap(h, CB.strategy(s.id));
      expect(last().text).toMatch(/Worth <b>\$\d+\.\d\d<\/b> for \$30\.00 put in/);
      notes.push(last().text.includes("No price now for 1 asset"));
    }
    expect(notes.sort()).toEqual([false, true]);
    expect(await h.bot["views"].summary(new Date(0), new Date())).toMatchObject({ stale: 1, skipped: 0 });
  });

  it("test buys are not shown as real ones", async () => {
    h.bot["views"].isPaperNow = () => false;
    await tap(h, CB.again(CB.portfolio));
    expect(last().text).toContain("Nothing bought yet.");
    expect(last().text).not.toContain("PAPER");
  });

  it("opens as a table in place of the picture, is refreshed in place and goes back to the picture", async () => {
    await tap(h, CB.wholePortfolio);
    expect(h.tg.chat().size).toBe(1);
    expect(last()).toMatchObject({ rich: true, photo: false, text: expect.stringMatching(/\| \$\d+\.\d\d\* \| \$30\.00/) });
    const table = panelId(h);
    await tap(h, CB.again(CB.wholePortfolio));
    await tap(h, CB.portfolio);
    expect(panelId(h)).toBe(table);
    expect(h.tg.chat().size).toBe(1);
    expect(last()).toEqual(expect.objectContaining({ photo: true }));
    expect(last().rich).toBeUndefined();
  });

  it("is plain text where Telegram takes no rich message, opened and refreshed", async () => {
    h.tg.next.set("sendRichMessage", [refuse(404, "Not Found")]);
    await tap(h, CB.wholePortfolio);
    expect(last()).toMatchObject({ text: expect.stringContaining("Portfolio · PAPER: 2 assets") });
    const text = panelId(h);
    h.tg.next.set("editMessageText", [refuse(400, "Bad Request: can't parse rich message")]);
    await tap(h, CB.again(CB.wholePortfolio));
    expect(panelId(h)).toBe(text);
    expect(last()).toMatchObject({ text: expect.stringContaining("Portfolio · PAPER: 2 assets") });
  });

  it("goes back from the text to the picture, and opens anew when the table was deleted", async () => {
    h.tg.next.set("sendRichMessage", [refuse(404, "Not Found")]);
    await tap(h, CB.wholePortfolio);
    await tap(h, CB.portfolio);
    expect(last().photo).toBe(true);
    await tap(h, CB.wholePortfolio);
    const table = panelId(h);
    h.tg.next.set("editMessageText", [refuse(400, "Bad Request: message to edit not found")]);
    await tap(h, CB.again(CB.wholePortfolio));
    expect(panelId(h)).not.toBe(table);
    expect(last().rich).toBe(true);
  });
});
