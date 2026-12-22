import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liquidityCapUsd } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type App, createApp } from "../../src/app.ts";
import { JupiterError } from "../../src/chains/solana/jupiter.ts";
import type { ReadOnlyQuote, SwapQuote } from "../../src/chains/types.ts";
import { loadConfig } from "../../src/config.ts";
import { previewPlacement } from "../../src/engine/placement.ts";
import { assessTradability, lastTradability } from "../../src/engine/tradability.ts";

// Ondo on Solana: priced by the order venue without a wallet, which takes orders from $1 (ADR 0012).

const SLVON = "iy11ytbSGcUnrjE6Lfv78TFqxKyUESfku1FugS9ondo";
const XSTOCK = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const PRICE = 40;
let dir: string;
let app: App;
/** What the venues answer: null, no route; otherwise the impact, %, of a buy (and as much again on the way back). */
let pool: (usd: number) => number | null;
let order: (usd: number) => number | null | string;

const out = (stockIn: boolean, amount: bigint, lossPct: number) =>
  BigInt(Math.floor(Number(amount) * (stockIn ? PRICE / 1_000 : 1_000 / PRICE) * (1 - lossPct / 100)));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-minimum-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,solana", DIVERSIFY_AUTH: "none" }));
  for (const [address, provider] of [
    [SLVON, "ondo"],
    [XSTOCK, "xstocks"],
  ] as const) {
    app.store.upsertTokenSeed({ chain: "solana", address, symbol: "SLV", name: "SLV", decimals: 9, logoUrl: null, source: "test", verified: true, tags: [] });
    app.store.setTokenStock("solana", address, {
      provider,
      ticker: "SLV",
      isin: null,
      halted: false,
      multiplier: 1,
      referencePriceUsd: null,
      referenceAt: null,
    });
  }
  turn(true);
  vi.spyOn(app.catalog, "stockReference").mockResolvedValue({ priceUsd: PRICE, unitsPerToken: 1 } as never);
  vi.spyOn(app.catalog, "decimals").mockResolvedValue(6);
  vi.spyOn(app.prices, "valueUsd").mockResolvedValue(0.001);
  const driver = app.chains.get("solana");
  const usdOf = (stockIn: boolean, amount: bigint) => (stockIn ? (Number(amount) / 1e9) * PRICE : Number(amount) / 1e6);
  const isStock = (a: string) => a === SLVON || a === XSTOCK;
  Object.assign(driver, {
    estimateSwapFee: async () => 5_000n,
    estimateApprovalFee: async () => 0n,
    quote: async (req: { assetIn: string; assetOut: string; amountIn: bigint }) => {
      const sell = isStock(req.assetIn);
      const impact = pool(usdOf(sell, req.amountIn));
      if (impact === null) throw new JupiterError("Jupiter quote failed (HTTP 400): no routes", 400, "NO_ROUTES_FOUND");
      return { dex: "jupiter", route: "pool", expectedOut: out(sell, req.amountIn, impact), priceImpactBps: impact * 100 } as SwapQuote;
    },
    readOnlyQuotes: async (req: { assetIn: string; amountIn: bigint }): Promise<ReadOnlyQuote[]> => {
      const sell = isStock(req.assetIn);
      const impact = order(usdOf(sell, req.amountIn));
      const none = { source: "jupiter-order", router: null, amountOut: null, priceImpactBps: null };
      if (typeof impact !== "number") return [{ ...none, error: impact ?? "Failed to get quotes" }];
      const executable = app.store.getSettings().venues.jupiterOrder.enabled;
      return [
        { source: "jupiter-order", router: "jupiterz", amountOut: out(sell, req.amountIn, impact), priceImpactBps: impact * 100, error: null, executable },
      ];
    },
  });
  pool = () => null;
  order = () => 0.1;
});
afterEach(() => {
  vi.restoreAllMocks();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

function turn(enabled: boolean): void {
  const s = app.store.getSettings();
  app.store.updateSettings({ venues: { ...s.venues, jupiterOrder: { ...s.venues.jupiterOrder, enabled } } });
}
const assess = (sizesUsd: number[], token = SLVON) => assessTradability(app, { chain: "solana", token, sizesUsd });
const place = async (buyUsd: number, token = SLVON) => {
  const p = await previewPlacement({ store: app.store, chains: app.chains, prices: app.prices }, { chain: "solana", token, buyUsd });
  return p.options.find((o) => o.address === token)!;
};

describe("measuring", () => {
  it("where the pools have no route, the order venue's price both ways is the measurement, from $1 up", async () => {
    const t = await assess([0.35, 1, 10]);
    expect(t.sizes.map((s) => [s.usd, s.status, s.buy?.source ?? null])).toEqual([
      [0.35, "NO_BUY_ROUTE", null],
      [1, "TRADABLE", "jupiter-order"],
      [10, "TRADABLE", "jupiter-order"],
    ]);
    expect(t.sizes[1]!.roundTripCostPct).toBeCloseTo(0.2, 1);
    expect(t.maxTradableUsd).toBe(10);
  });

  it("a pool route that fits is kept; one that costs too much gives way and stays readable", async () => {
    pool = (usd) => (usd < 5 ? 0.1 : 30);
    const t = await assess([1, 10]);
    expect(t.sizes.map((s) => s.buy?.source)).toEqual(["jupiter-metis", "jupiter-order"]);
    expect(t.sizes[1]!.alternatives).toMatchObject([{ source: "jupiter-metis", priceImpactBps: 3_000 }]);
    order = () => 20;
    expect((await assess([10])).sizes[0]!.buy?.source).toBe("jupiter-metis");
  });

  it("only while the venue is on, and never for xStocks, whose orders it refuses with a wallet", async () => {
    expect((await assess([10], XSTOCK)).sizes[0]!.status).toBe("NO_BUY_ROUTE");
    turn(false);
    expect((await assess([10])).sizes[0]!.status).toBe("NO_BUY_ROUTE");
  });

  it("outside market hours nothing is told about the token; no way back is said", async () => {
    order = () => "Trading is not available outside of market hours";
    expect((await assess([10])).sizes[0]!.status).toBe("MARKET_CLOSED");
    let asked = 0;
    order = () => (asked++ === 0 ? 0.1 : null);
    expect((await assess([10])).sizes[0]!.status).toBe("NO_SELL_ROUTE");
  });

  it("turned off later, what only it filled is no route again: no buy is cut or passed by it", async () => {
    order = (usd) => (usd > 50 ? 30 : 0.1);
    await assess([1, 10, 100]);
    const cap = () => liquidityCapUsd(lastTradability(app.store, "solana", SLVON), 60, 1, new Date().toISOString());
    expect(cap()).toBe(10);
    turn(false);
    expect(lastTradability(app.store, "solana", SLVON)).toMatchObject({ maxTradableUsd: null, status: "NO_BUY_ROUTE" });
    expect(cap()).toBeNull();
  });
});

describe("placement", () => {
  it("under the minimum: fails with it when nothing else fills the buy, passes from it up", async () => {
    await assess([1, 10]);
    expect(await place(0.35)).toMatchObject({ state: "fails", why: { code: "below_minimum", usd: 1 }, minBuy: { usd: 1, venue: "jupiter-order" } });
    expect(await place(1)).toMatchObject({ state: "best", why: null, minBuy: { usd: 1 } });
    await assess([0.35]);
    expect((await place(0.35)).why).toMatchObject({ code: "below_minimum", usd: 1 });
  });

  it("not when a pool route fills it, not before anything is measured, not with the venue off", async () => {
    expect(await place(0.35)).toMatchObject({ state: "unmeasured", why: { code: "not_measured" } });
    pool = () => 0.1;
    app.store.setTokenMarket("solana", SLVON, { liquidityUsd: 5_000_000, poolsUsd: 5_000_000 } as never);
    await assess([1, 10]);
    expect(await place(0.35)).toMatchObject({ state: "best", minBuy: null });
    pool = () => null;
    await assess([1, 10]);
    turn(false);
    expect(await place(0.35)).toMatchObject({ state: "fails", why: { code: "no_market" }, minBuy: null });
  });

  it("another issuer's token has none", async () => {
    pool = () => 0.1;
    await assess([1], XSTOCK);
    expect((await place(0.35, XSTOCK)).minBuy).toBeNull();
  });
});
