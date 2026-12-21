import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Strategy, type Tradability, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { JUPITER_V6, programFailure, type ProgramFailure } from "../src/chains/solana/program-error.ts";
import type { SwapQuote } from "../src/chains/types.ts";
import { loadConfig } from "../src/config.ts";
import { publicExecution, type ExecutionRow } from "../src/db/store.ts";
import { avoidedVenues, avoidVenues, nextStep, retryDelayMs, smallerSliceUsd } from "../src/engine/swap-retry.ts";

/** ADR 0008: a buy the market refused at its swap is tried again within its window, each time differently, never above its limits. */

const E18 = 10n ** 18n;
const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const PLACES = (usd: number, costPct: number | null, status: Tradability["sizes"][number]["status"] = "TRADABLE") => ({
  usd,
  amountIn: String(usd),
  status,
  reason: null,
  buy: costPct === null ? null : { source: "mock", router: null, executable: true, amountOut: "1", priceImpactBps: 0, error: null },
  sell: null,
  alternatives: [],
  roundTripCostPct: costPct === null ? null : costPct * 2,
  referenceDeviationPct: null,
});
const measured = (sizes: ReturnType<typeof PLACES>[], checkedAt = new Date().toISOString()) =>
  ({ chain: "mock", token: mBTC, symbol: "mBTC", quoteAsset: "musd", checkedAt, sizes, maxTradableUsd: 100, status: "TRADABLE" }) as Tradability;

const SLIPPED = programFailure("custom program error: 0x1771", [`Program ${JUPITER_V6} failed: custom program error: 0x1771`]);
const DLMM = "dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n";
const VENUE_FAILED: ProgramFailure = {
  ...programFailure("custom program error: 0x1784", [`Program ${DLMM} failed: custom program error: 0x1784`]),
  venue: "Meteora DLMM Pro",
};

describe("what the next try changes", () => {
  it("asks for a fresh quote after a first slippage, then leaves the route's venues out, then a smaller slice", () => {
    expect(nextStep(SLIPPED, 1, ["A", "B"], 100)).toMatchObject({ avoid: [], smaller: false, limitHit: { kind: "slippage", measured: null, limit: 1 } });
    expect(nextStep(SLIPPED, 2, ["A", "B"], 100)).toMatchObject({ avoid: ["A", "B"], smaller: false });
    expect(nextStep(SLIPPED, 3, ["A"], 100).smaller).toBe(true);
  });
  it("leaves a venue that failed by itself out at once: only it when known, else the whole route", () => {
    expect(nextStep(VENUE_FAILED, 1, ["BisonFi", "Meteora DLMM Pro"], 100)).toMatchObject({ avoid: ["Meteora DLMM Pro"], limitHit: null });
    expect(nextStep({ kind: "route" }, 1, ["A", "B"], 100).avoid).toEqual(["A", "B"]);
  });
  it("waits longer each time, up to five minutes", () => {
    expect([1, 2, 3, 4, 5, 9].map(retryDelayMs)).toEqual([3_000, 15_000, 60_000, 180_000, 300_000, 300_000]);
  });
  it("takes the largest measured size below the buy that passes, from a fresh measurement only", () => {
    const t = measured([PLACES(10, 0.1), PLACES(100, 1), PLACES(1_000, 9)]);
    expect(smallerSliceUsd(t, 600, 3)).toBe(100);
    expect(smallerSliceUsd(t, 100, 3)).toBe(10);
    expect(smallerSliceUsd(t, 10, 3)).toBeNull();
    expect(smallerSliceUsd({ ...t, checkedAt: new Date(Date.now() - 25 * 3_600_000).toISOString() }, 600, 3)).toBeNull();
  });
});

describe("a buy the market refuses", () => {
  let app: App;
  let server: FastifyInstance;
  let dir = "";
  let seq = 0;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "diversify-swap-retry-"));
    app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
    server = await buildServer(app);
    await call("POST", "/api/vault/init", { password: "correct horse battery staple" });
  });
  afterAll(async () => {
    await server.close();
    app.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-21T16:00:00Z") }));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    app.chains.mock.failNextTxs = 0;
    app.chains.mock.pairDepthUsd.clear();
    for (const s of app.store.listStrategies()) app.store.setStrategyEnabled(s.id, false);
    app.store.db.exec("DELETE FROM asset_status; DELETE FROM settings WHERE key LIKE 'route-avoid:%' OR key LIKE 'tradability:%'");
  });

  async function call<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
    const res = await server.inject({ method, url, payload: body as object });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as T;
  }
  async function setup(patch: Record<string, unknown> = {}, asset = NATIVE, amount = 2n * E18): Promise<{ s: Strategy; w: Wallet; leg: ExecutionRow }> {
    const w = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: `W${++seq}` });
    app.chains.mock.injectDeposit(w.address, NATIVE, E18);
    await app.monitor.tick("mock");
    const basket = await call<{ id: string }>("POST", "/api/baskets", { name: `B${seq}`, chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
    const s = await call<Strategy>("POST", "/api/strategies", {
      name: `S${seq}`,
      enabled: true,
      walletId: w.id,
      percentBps: 5_000,
      triggerAssets: ["*", NATIVE],
      allocation: { mode: "basket", basketId: basket.id },
      ...patch,
    });
    await call("POST", "/api/deposits/simulate", { walletId: w.id, asset, amount: amount.toString() });
    await app.scheduler.tick();
    return { s, w, leg: buys(s)[0]! };
  }
  const buys = (s: Strategy) =>
    app.store
      .listExecutions({ kind: "auto_buy", limit: 100, offset: 0 })
      .items.filter((e) => e.strategyId === s.id)
      .map((e) => app.store.getExecution(e.id)!);
  const refuse = (failure: ProgramFailure, times = Number.POSITIVE_INFINITY) => {
    const real = app.chains.mock.simulate.bind(app.chains.mock);
    let left = times;
    return vi.spyOn(app.chains.mock, "simulate").mockImplementation(async (tx, wallet) => {
      if (tx.label !== "swap" || left-- <= 0) return real(tx, wallet);
      return { ok: false, error: "custom program error", fee: null, amountOut: null, failure };
    });
  };
  /** One try, then the clock moves to the next. */
  const tryOnce = async (id: string) => {
    const e = await app.executor.drive(id, 1);
    if (e.nextAttemptAt > Date.now()) vi.setSystemTime(e.nextAttemptAt);
    return e;
  };

  it("is tried again after our own simulation refuses it for slippage, with a fresh quote and the same slippage", async () => {
    const { leg } = await setup();
    refuse(SLIPPED, 1);
    const quote = vi.spyOn(app.chains.mock, "quote");
    const first = await tryOnce(leg.id);
    expect(first).toMatchObject({ status: "pending", attempts: 0, txs: [] });
    expect(publicExecution(first)).toMatchObject({
      limitHit: { kind: "slippage", measured: null, limit: 1, unit: "pct" },
      retry: { count: 1, nextAt: "2026-12-21T16:00:03.000Z", until: "2026-12-21T16:30:00.000Z" },
      swapFailure: { kind: "slippage", programId: JUPITER_V6, code: 6001, venues: ["mock"], onChain: false },
    });
    const done = await app.executor.drive(leg.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(publicExecution(done)).toMatchObject({ limitHit: null, retry: null, swapFailure: { code: 6001 } });
    expect(new Set(quote.mock.calls.map(([r]) => r.slippageBps))).toEqual(new Set([100]));
  });

  it("leaves the failed venue out of the next quote, and asks with it again when nothing else fills", async () => {
    const { leg } = await setup();
    refuse({ ...VENUE_FAILED, venue: "mock" }, 1);
    const quote = vi.spyOn(app.chains.mock, "quote");
    await tryOnce(leg.id);
    expect(avoidedVenues(app.store, "mock", mBTC)).toEqual(["mock"]);
    quote.mockClear();
    const done = await app.executor.drive(leg.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(quote.mock.calls.map(([r]) => r.excludeVenues)).toEqual([["mock"], undefined]);
  });

  it("goes on past five tries within its window, then gives the money back and sets the token aside, the strategy not paused", async () => {
    const { s, leg } = await setup({ retryMinutes: 30 });
    refuse(SLIPPED);
    let e = leg;
    let tries = 0;
    while (e.status === "pending" && tries < 40) {
      e = await tryOnce(leg.id);
      tries++;
    }
    expect(tries).toBeGreaterThan(5);
    expect(e.status).toBe("skipped");
    expect(e.error).toMatch(/^Deferred: the price kept moving past the quote/);
    expect(Date.now()).toBeLessThanOrEqual(Date.parse("2026-12-21T16:30:00Z"));
    expect(app.store.hasReturnedCredit(leg.id)).toBe(true);
    expect(app.store.getAssetStatus("mock", mBTC)).toMatchObject({ reasonCode: "swap_slippage", detail: { limitHit: { kind: "slippage" } } });
    expect(app.store.getKv(`cooldown:${s.id}`)).toBeNull();
  });

  it("buys a proven smaller size after three refusals, and keeps the rest", async () => {
    const { s, leg } = await setup();
    app.store.setKv(`tradability:mock:${mBTC}`, measured([PLACES(10, 0.1), PLACES(100, 1), PLACES(1_000, 2)]));
    refuse(SLIPPED, 3);
    for (let i = 0; i < 3; i++) await tryOnce(leg.id);
    const done = await app.executor.drive(leg.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(done.usdValue).toBeCloseTo(100, 0);
    expect(app.store.openCredits(s.id).some((c) => BigInt(c.amount) > 0n)).toBe(true);
  });

  it("asks for a proven smaller size at once when the live quote is over the impact limit", async () => {
    const { leg } = await setup({ maxPriceImpactBps: 300 });
    app.store.setKv(`tradability:mock:${mBTC}`, measured([PLACES(10, 0.1), PLACES(100, 1), PLACES(1_000, 2)]));
    app.chains.mock.pairDepthUsd.set(`${NATIVE}>${mBTC}`, 8_000);
    const done = await app.executor.drive(leg.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(done.usdValue).toBeCloseTo(100, 0);
    expect(done.priceImpactBps).toBeLessThanOrEqual(300);
  });

  it("a swap that failed on chain is never signed again: the money returns, the venue is left out, the token waits minutes", async () => {
    const { leg } = await setup();
    app.chains.mock.failNextTxs = 1;
    const real = app.chains.mock.getTxStatus.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "getTxStatus").mockImplementation(async (signed, watch) => {
      const st = await real(signed, watch);
      return st.state === "failed" ? { ...st, failure: { ...VENUE_FAILED, venue: "mock" } } : st;
    });
    const sign = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(leg.id);
    expect(done.status).toBe("failed");
    expect(sign).toHaveBeenCalledTimes(1);
    expect(app.store.hasReturnedCredit(leg.id)).toBe(true);
    expect(avoidedVenues(app.store, "mock", mBTC)).toEqual(["mock"]);
    expect(publicExecution(done).swapFailure).toMatchObject({ programId: DLMM, code: 6020, onChain: true });
    const hold = app.store.getAssetStatus("mock", mBTC)!;
    expect(hold.reasonCode).toBe("swap_route");
    expect(hold.nextCheckAt - Date.now()).toBeLessThan(6 * 60_000);
  });

  it("asks for a fresh quote when the checks took long, and builds that one", async () => {
    const { leg } = await setup({ maxFeePct: 2 });
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 9_000);
      return 1n;
    });
    const build = vi.spyOn(app.chains.mock, "buildSwap");
    await app.executor.drive(leg.id);
    expect(build).toHaveBeenCalled();
    expect(Date.now() - (build.mock.calls[0]![0] as SwapQuote).quotedAt).toBeLessThan(5_000);
  });

  it("sends the same bytes again as a resend, never the first time", async () => {
    const { leg } = await setup();
    const real = app.chains.mock.getTxStatus.bind(app.chains.mock);
    let pending = 2;
    vi.spyOn(app.chains.mock, "getTxStatus").mockImplementation(async (signed, watch) => {
      if (pending-- <= 0) return real(signed, watch);
      vi.setSystemTime(Date.now() + 20_000);
      return { state: "pending" };
    });
    const send = vi.spyOn(app.chains.mock, "broadcast");
    const done = await app.executor.drive(leg.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(send.mock.calls.map((c) => (c as [unknown, { resend?: boolean }?])[1]?.resend)).toEqual([false, true, true]);
    expect(new Set(send.mock.calls.map(([t]) => t.raw)).size).toBe(1);
  });

  it("refused after its approval landed: tried again, with one swap in the end", async () => {
    const { leg } = await setup({ triggerAssets: [mUSD] }, mUSD, 50_000_000n);
    app.store.db.prepare("UPDATE executions SET params = json_remove(params, '$.simulated') WHERE id = ?").run(leg.id);
    const sim = refuse(SLIPPED, 2);
    const done = await app.executor.drive(leg.id);
    vi.setSystemTime(Date.now() + 60_000);
    const last = done.status === "confirmed" ? done : await app.executor.drive(leg.id);
    expect(sim.mock.calls.filter(([tx]) => tx.label === "swap").length).toBeGreaterThanOrEqual(2);
    expect(last.status, last.error ?? "").toBe("confirmed");
    // The simulator keeps no allowance and approves each time; a real chain's driver reads what is already approved.
    expect(last.txs.filter((t) => t.label === "swap")).toHaveLength(1);
  });

  it("plans no more buys of kept money while the wallet can't pay network fees, instead of refusing one every ten minutes", async () => {
    const { s, w, leg } = await setup({ triggerAssets: [mUSD] }, mUSD, 50_000_000n);
    expect((await app.executor.drive(leg.id)).status).toBe("confirmed");
    const balance = vi.spyOn(app.chains.mock, "getBalance").mockImplementation(async (_w, asset) => (asset === NATIVE ? 0n : 10n ** 12n));
    app.store.updateSettings({ gasTopUp: { ...app.store.getSettings().gasTopUp, enabled: false } });
    app.chains.mock.injectDeposit(w.address, mUSD, 50_000_000n);
    await app.monitor.tick("mock");
    for (let i = 0; i < 4; i++) {
      await app.scheduler.tick();
      for (const e of buys(s).filter((b) => b.status === "pending")) await app.executor.drive(e.id);
      vi.setSystemTime(Date.now() + 45 * 60_000);
    }
    // The fresh deposit was planned once and refused; its money is kept for the token.
    expect(buys(s).map((e) => e.status)).toEqual(expect.arrayContaining(["confirmed"]));
    expect(buys(s)).toHaveLength(2);
    balance.mockRestore();
    await app.scheduler.tick();
    expect(buys(s)).toHaveLength(3);
  });

  it("forgets a venue left out after half an hour", () => {
    avoidVenues(app.store, "mock", mBTC, ["A"], 0);
    avoidVenues(app.store, "mock", mBTC, ["B"], 20 * 60_000);
    expect(avoidedVenues(app.store, "mock", mBTC, 29 * 60_000).sort()).toEqual(["A", "B"]);
    expect(avoidedVenues(app.store, "mock", mBTC, 31 * 60_000)).toEqual(["B"]);
  });
});
