import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Analytics, NATIVE } from "@diversify/shared";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { CB } from "../../src/notify/telegram-format.ts";
import { type Holding, portfolioTotals, visibleLength, wholePortfolioScreen } from "../../src/notify/telegram-screens.ts";
import { holdingsOf } from "../../src/notify/telegram-views.ts";
import { configureAndBind, harness, message, OWNER, panelId, tap, type Harness } from "./helpers.ts";

// What the portfolio is worth and what was paid are said of the same assets, and every asset bought can be seen.

const NOW = new Date("2026-12-11T12:00:00Z");
const holding = (symbol: string, valueUsd: number | null, paidUsd: number, unpricedPaidUsd = 0): Holding => ({ symbol, valueUsd, paidUsd, unpricedPaidUsd });
const refuse = (code: number, description: string) => ({ status: code, body: { ok: false, error_code: code, description } });

describe("the sums", () => {
  it("an asset without a price is in neither what it is worth nor what was paid", () => {
    expect(portfolioTotals([holding("A", 68, 70), holding("B", null, 0, 33)])).toEqual({
      valueUsd: 68,
      paidUsd: 70,
      pnlUsd: -2,
      pnlPct: expect.closeTo(-2.857, 2),
      unpriced: 1,
      unpricedPaidUsd: 33,
    });
    expect(portfolioTotals([holding("B", null, 0, 33)])).toMatchObject({ valueUsd: null, pnlUsd: null, pnlPct: null });
  });

  it("one asset in two strategies is one row, and its part without a price stays apart", () => {
    type Bought = Pick<Analytics["strategies"][number]["holdings"][number], "symbol" | "investedUsd" | "valueUsd" | "acquired">;
    const strategy = (...holdings: Bought[]) => ({ holdings: holdings.map((h) => ({ token: "0x1", ...h })) }) as Analytics["strategies"][number];
    const rows = holdingsOf({
      strategies: [
        strategy({ symbol: "A", investedUsd: 10, valueUsd: 12, acquired: "5" }, { symbol: "NEVER", investedUsd: 0, valueUsd: 0, acquired: "0" }),
        strategy({ symbol: "A", investedUsd: 7, valueUsd: null, acquired: "3" }, { symbol: "Cash", investedUsd: 30, valueUsd: 30, acquired: "0" }),
      ],
    });
    expect(rows).toEqual([holding("Cash", 30, 30), holding("A", 12, 10, 7)]);
  });
});

describe("the whole portfolio", () => {
  const many = Array.from({ length: 140 }, (_, i) => holding(`T${i}`, 140 - i, 100));
  const table = (list: Holding[]) => {
    const block = wholePortfolioScreen({ paper: false, feesUsd: 1, holdings: list }, NOW).rich!.find((b) => b.type === "table");
    return (block?.type === "table" ? block.cells : []).map((r) => r.map((c) => (typeof c.text === "string" ? c.text : c.text.text)));
  };

  it("lists every asset, and the rows add up to the total", () => {
    const rows = table(many);
    expect(rows[0]).toEqual(["Asset", "Worth", "Paid", "Result"]);
    expect(rows.slice(2).map((r) => r[0])).toEqual(many.map((h) => h.symbol));
    const sum = (column: number) => rows.slice(2).reduce((n, r) => n + Number(r[column]!.replace(/[$,]/g, "")), 0);
    expect(rows[1]).toEqual(["Total", "$9,870.00", "$14,000.00", "-29.5%"]);
    expect([sum(1), sum(2)]).toEqual([9870, 14000]);
  });

  it("names what has no price, with what was paid for it", () => {
    expect(table([holding("A", 12, 10, 7), holding("FREE", null, 0)]).slice(2)).toEqual([
      ["A", "$12.00", "$10.00", "+20.0%"],
      ["A", "no price", "$7.00", "–"],
      ["FREE", "no price", "$0.00", "–"],
    ]);
  });

  it("stays within the 500 blocks of a rich message and says what it left out", () => {
    const screen = wholePortfolioScreen({ paper: false, feesUsd: 1, holdings: Array(600).fill(holding("W".repeat(40), 1e9, 1e9)) }, NOW);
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
    const real = h.app.prices.priceUsd.bind(h.app.prices);
    h.app.prices.priceUsd = async (chain, asset) => (asset.toLowerCase() === MOCK_TOKENS[2]!.address.toLowerCase() ? null : real(chain, asset));
    h.bot["views"].forget();
    await h.bot.handleUpdate(message(OWNER, "/portfolio"));
  });
  afterEach(() => h.close());
  const last = () => [...h.tg.chat().values()].at(-1)!;

  it("one asset without a price does not make the rest look like a loss", () => {
    expect(last().text).toMatch(/Worth <b>\$29\.91<\/b> for \$30\.00 paid/);
    expect(last().text).toMatch(/No price now for 1 asset, \$30\.00 paid/);
    expect(last().text).toMatch(/-0\.3%/);
  });

  it("opens as a table in place of the picture, is refreshed in place and goes back to the picture", async () => {
    await tap(h, CB.wholePortfolio);
    expect(h.tg.chat().size).toBe(1);
    expect(last()).toMatchObject({ rich: true, photo: false, text: expect.stringContaining("no price | $30.00") });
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
    expect(last()).toMatchObject({ text: expect.stringContaining("no price now, $30.00 paid") });
    const text = panelId(h);
    h.tg.next.set("editMessageText", [refuse(400, "Bad Request: can't parse rich message")]);
    await tap(h, CB.again(CB.wholePortfolio));
    expect(panelId(h)).toBe(text);
    expect(last()).toMatchObject({ text: expect.stringContaining("no price now") });
  });
});
