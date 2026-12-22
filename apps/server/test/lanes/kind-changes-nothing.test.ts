import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetKindOf, NATIVE, type StockInfo, type Strategy, type Wallet } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { type App, createApp } from "../../src/app.ts";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { loadConfig } from "../../src/config.ts";

// A strategy saved before funds were classified and listings read buys the same things in the same amounts afterwards.

const [mUSD, NVDA, SPY, GLD] = MOCK_TOKENS.map((t) => t.address) as [string, string, string, string];
let dir: string;
let app: App;
let server: FastifyInstance;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-14T16:00:00Z")); // Monday, US session open
  dir = mkdtempSync(join(tmpdir(), "diversify-kinds-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function call<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
  const res = await server.inject({ method, url, payload: body as object });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as T;
}
/** A stock token's row as an older version stored it, or with what is read now. */
async function stock(address: string, ticker: string, more: Partial<StockInfo> = {}) {
  await app.catalog.ensure("mock", address);
  const old = { provider: "xstocks", ticker, isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null } as const;
  app.store.setTokenStock("mock", address, { ...old, ...more });
}

describe("a basket of a share, a fund and a gold fund", () => {
  it("is bought the same after its tokens' kinds are read anew", async () => {
    for (const [address, ticker] of [
      [NVDA, "NVDA"],
      [SPY, "SPY"],
      [GLD, "GLD"],
    ] as const)
      await stock(address, ticker, { fund: null });
    vi.spyOn(app.catalog, "stockReference").mockImplementation(async (_chain, address) => {
      return { priceUsd: MOCK_TOKENS.find((t) => t.address === address)!.priceUsd, unitsPerToken: 1 } as never;
    });
    await call("POST", "/api/vault/init", { password: "correct horse battery staple" });
    const w = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" });
    app.chains.mock.injectDeposit(w.address, NATIVE, 10n ** 18n);
    await app.monitor.tick("mock");
    const items = [
      { token: NVDA, weightBps: 5_000 },
      { token: SPY, weightBps: 3_000 },
      { token: GLD, weightBps: 2_000 },
    ];
    const basket = await call<{ id: string }>("POST", "/api/baskets", { name: "Mix", chain: "mock", items });
    const allocation = { mode: "basket", basketId: basket.id };
    const s = await call<Strategy>("POST", "/api/strategies", {
      name: "Mix",
      enabled: true,
      walletId: w.id,
      percentBps: 10_000,
      maxAssetsPerBuy: 3,
      triggerAssets: [mUSD],
      allocation,
    });

    const seen = new Set<string>();
    const batch = async () => {
      await call("POST", "/api/deposits/simulate", { walletId: w.id, asset: mUSD, amount: "2000000000" });
      for (let i = 0; i < 12; i++) {
        await app.scheduler.tick();
        await app.executor.tick();
        vi.advanceTimersByTime(5_000);
      }
      const made = app.store.listExecutions({ limit: 100, offset: 0 }).items.filter((e) => !seen.has(e.id) && e.kind === "auto_buy");
      for (const e of made) seen.add(e.id);
      return made.map((e) => [e.assetOut, e.amountIn, e.status, e.error]).sort();
    };
    const saved = () => JSON.stringify([app.store.getBasket(basket.id), { ...app.store.getStrategy(s.id), updatedAt: null, lastRunAt: null }]);

    const before = await batch();
    expect(before.length).toBe(3);
    expect(before.map((e) => e[2])).toEqual(["confirmed", "confirmed", "confirmed"]);
    const config = saved();
    const kind = (a: string) => assetKindOf(app.store.getToken("mock", a)!);
    expect([NVDA, SPY, GLD].map(kind)).toEqual(["stock", "stock", "stock"]);

    const listing = { country: "US", mic: "ARCX" };
    await stock(NVDA, "NVDA", { fund: null, underlyingIsin: "US67066G1040", listing });
    await stock(SPY, "SPY", { fund: { name: "SPDR S&P 500 ETF Trust", type: "etf", leverage: 1, underlying: "sp500" }, listing });
    await stock(GLD, "GLD", { fund: { name: "SPDR Gold Shares", type: "trust", leverage: 1, underlying: "gold" }, listing });
    expect([NVDA, SPY, GLD].map(kind)).toEqual(["stock", "etf", "etf"]);
    expect(await batch()).toEqual(before);
    expect(saved()).toBe(config);
  });
});
