import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NATIVE, type Strategy, type Tradability, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { LIQUIDITY_PACE_MS, sliceWaiting } from "../src/engine/liquidity-pace.ts";

/**
 * ADR 0004: a buy of a token too thin for it is cut to the largest size its last measurement says passes the strategy's impact
 * limit; the rest goes back kept for the token and is bought in later slices, each after a pause.
 */

const E18 = 10n ** 18n;
const [, mBTC] = MOCK_TOKENS.map((t) => t.address);
const PASSWORD = "correct horse battery staple";

let dir: string;
let app: App;
let server: FastifyInstance;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-slices-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});

afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function call<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object });
  return { status: res.statusCode, body: res.json() as T };
}

async function setup(patch: Record<string, unknown> = {}): Promise<{ wallet: Wallet; strategy: Strategy }> {
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  const wallet = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" })).body;
  app.chains.mock.injectDeposit(wallet.address, NATIVE, 1n * E18);
  await app.monitor.tick("mock");
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: "Thin", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: "Thin stack",
    enabled: true,
    walletId: wallet.id,
    percentBps: 5000,
    triggerAssets: ["*", NATIVE],
    allocation: { mode: "basket", basketId: basket.body.id },
    ...patch,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { wallet, strategy: res.body };
}

/** The token measured now: cheap up to $100, 8% one way at $1k, nothing at $10k. */
function measureThin(checkedAt = new Date().toISOString()) {
  const size = (usd: number, roundTripCostPct: number | null, status: Tradability["sizes"][number]["status"] = "TRADABLE") => ({
    usd,
    amountIn: String(usd),
    status,
    reason: null,
    buy: roundTripCostPct === null ? null : { source: "mock", router: null, executable: true, amountOut: "1", priceImpactBps: 0, error: null },
    sell: null,
    alternatives: [],
    roundTripCostPct,
    referenceDeviationPct: null,
  });
  const t: Tradability = {
    chain: "mock",
    token: mBTC!,
    symbol: "mBTC",
    quoteAsset: "musd",
    checkedAt,
    sizes: [size(10, 0.2), size(100, 1), size(1_000, 16), size(10_000, null, "INSUFFICIENT_LIQUIDITY")],
    maxTradableUsd: 100,
    status: "TRADABLE",
  };
  app.store.setKv(`tradability:mock:${mBTC!.toLowerCase()}`, t);
}

async function depositAndRun(walletId: string): Promise<string[]> {
  const before = new Set(app.store.listExecutions({ limit: 500, offset: 0 }).items.map((e) => e.id));
  expect((await call("POST", "/api/deposits/simulate", { walletId, asset: NATIVE, amount: (2n * E18).toString() })).status).toBe(200);
  await app.scheduler.tick();
  return newBuys(before);
}

const newBuys = (before: Set<string>) =>
  app.store
    .listExecutions({ limit: 500, offset: 0 })
    .items.filter((e) => !before.has(e.id) && e.kind === "auto_buy")
    .map((e) => e.id);

describe("thin tokens are bought in slices", () => {
  it("cuts the buy to the measured depth, keeps the rest for the token and waits before the next slice", async () => {
    const { wallet, strategy } = await setup();
    measureThin();
    // 2 MOCK at $600 each, half to this strategy: a $600 buy of a token that takes $100 within the 5% impact limit.
    const [id] = await depositAndRun(wallet.id);
    const done = await app.executor.drive(id!);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(done.usdValue).toBeCloseTo(100, 0);

    const kept = app.store.openCredits(strategy.id).filter((c) => c.reservedFor?.toLowerCase() === mBTC!.toLowerCase());
    expect(kept).toHaveLength(1);
    expect(sliceWaiting(app.store, strategy.id, "mock", mBTC!)).toBe(true);

    // The next tick plans no buy of the kept money while the pause runs...
    const before = new Set(app.store.listExecutions({ limit: 500, offset: 0 }).items.map((e) => e.id));
    await app.scheduler.tick();
    expect(newBuys(before)).toHaveLength(0);

    // ...and the next slice once it is over.
    expect(sliceWaiting(app.store, strategy.id, "mock", mBTC!, Date.now() + LIQUIDITY_PACE_MS + 1)).toBe(false);
    app.store.setKv(`liquidity-pace:${strategy.id}:mock:${kept[0]!.reservedFor}`, { until: Date.now() - 1 });
    await app.scheduler.tick();
    const [next] = newBuys(before);
    expect(next).toBeDefined();
    const second = await app.executor.drive(next!);
    expect(second.status, second.error ?? "").toBe("confirmed");
    expect(second.usdValue).toBeCloseTo(100, 0);
  });

  it("never cuts on an old measurement or a token that takes the whole buy", async () => {
    const { wallet } = await setup();
    measureThin(new Date(Date.now() - 2 * 24 * 3_600_000).toISOString());
    const [id] = await depositAndRun(wallet.id);
    const done = await app.executor.drive(id!);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(done.usdValue).toBeCloseTo(600, 0);
  });

  it("keeps a slice at least as big as the fee limit allows, and the fee check then passes it", async () => {
    const { wallet } = await setup({ maxFeePct: 2 });
    // About $2.27 a swap at the economy level: under 2% only buys from $113.40 are worth their fee, so not the $100 depth.
    app.chains.mock.feeMultiplier = 60n;
    measureThin();
    const [id] = await depositAndRun(wallet.id);
    const done = await app.executor.drive(id!);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(done.usdValue).toBeCloseTo(113.4, 1);
  });
});
