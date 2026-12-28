import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, StrategyInput, type Strategy, type Tradability, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { JUPITER_V6, programFailure, type ProgramFailure } from "../src/chains/solana/program-error.ts";
import type { SwapQuote } from "../src/chains/types.ts";
import { loadConfig } from "../src/config.ts";
import { publicExecution, type ExecutionRow } from "../src/db/store.ts";
import { NoRouteError } from "../src/chains/evm/errors.ts";
import { reconcileStrategy } from "../src/engine/reconcile.ts";
import { sliceWaiting } from "../src/engine/liquidity-pace.ts";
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
    app.store.updateSettings({ killSwitch: false });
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

  /** Another venue answers while "mock" is left out: `share` of the best route's output, reading no impact of its own (one thin pool). */
  const otherVenue = (share: number) => {
    const real = app.chains.mock.quote.bind(app.chains.mock);
    const scale = (v: bigint) => (v * BigInt(Math.round(share * 10_000))) / 10_000n;
    return vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => {
      const { excludeVenues, ...rest } = req;
      const q = await real(rest);
      if (!excludeVenues?.includes("mock")) return q;
      return { ...q, dex: "uniswap-v2", venues: ["uniswap-v2"], expectedOut: scale(q.expectedOut), minOut: scale(q.minOut), priceImpactBps: 0 };
    });
  };
  const unpriced = (asset: string) => {
    for (const read of ["limitValueUsd", "lastValueUsd"] as const) {
      const real = app.prices[read].bind(app.prices);
      vi.spyOn(app.prices, read).mockImplementation(async (chain, a, amount) => (a === asset ? null : real(chain, a, amount)));
    }
  };

  it.each([true, false])("buys through another venue that pays about as much (token priced: %s)", async (priced) => {
    const { leg } = await setup();
    if (!priced) unpriced(mBTC);
    refuse({ ...VENUE_FAILED, venue: "mock" }, 1);
    otherVenue(0.998);
    await tryOnce(leg.id);
    const done = await app.executor.drive(leg.id);
    expect(done).toMatchObject({ status: "confirmed", dex: "uniswap-v2" });
  });

  it.each([true, false])("never takes another venue that pays half, whatever impact it reports (token priced: %s)", async (priced) => {
    const { leg } = await setup();
    if (!priced) unpriced(mBTC);
    refuse({ ...VENUE_FAILED, venue: "mock" }, 1);
    otherVenue(0.5);
    await tryOnce(leg.id);
    const done = await app.executor.drive(leg.id);
    expect(done).toMatchObject({ status: "confirmed", dex: "mock" });
  });

  it("never takes another unpriced venue that pays half when a fresh quote is asked before the build", async () => {
    const { leg } = await setup();
    unpriced(mBTC);
    refuse({ ...VENUE_FAILED, venue: "mock" }, 1);
    const good = otherVenue(0.998);
    await tryOnce(leg.id);
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 9_000);
      good.mockRestore();
      otherVenue(0.5);
      return 1n;
    });
    const done = await app.executor.drive(leg.id);
    expect(done).toMatchObject({ status: "confirmed", dex: "mock" });
  });

  /** The strategy's DEX is uniswap-v2, whose only pool pays `share` of what the other DEXes do. */
  const pinned = async (share: number) => {
    // The simulator has no second DEX to pin in the panel: the setting is read as if it had.
    const get = app.store.getStrategy.bind(app.store);
    const list = app.store.listStrategies.bind(app.store);
    vi.spyOn(app.store, "getStrategy").mockImplementation((id) => {
      const s = get(id);
      return s && { ...s, dex: "uniswap-v2" };
    });
    vi.spyOn(app.store, "listStrategies").mockImplementation((...a) => list(...a).map((s) => ({ ...s, dex: "uniswap-v2" as const })));
    const { s, leg } = await setup();
    unpriced(mBTC);
    const real = app.chains.mock.quote.bind(app.chains.mock);
    const scale = (v: bigint) => (v * BigInt(share * 100)) / 100n;
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => {
      const q = await real(req);
      return req.dexes ? { ...q, dex: "uniswap-v2", expectedOut: scale(q.expectedOut), minOut: scale(q.minOut), priceImpactBps: 0 } : q;
    });
    return { s, done: await app.executor.drive(leg.id) };
  };
  it("a pinned DEX paying half waits when we have no price of the token, and never moves to another DEX", async () => {
    const { done } = await pinned(0.5);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/uniswap-v2's quote can't be trusted: no price of ours, and it pays less than the best route; only uniswap-v2 is allowed/);
  });
  it("a pinned DEX paying about as much as the others is bought through without a price of ours", async () => {
    expect((await pinned(1)).done).toMatchObject({ status: "confirmed", dex: "uniswap-v2" });
  });

  it.each([
    ["kyberswap", 0.998, "confirmed"],
    ["kyberswap", 0.5, "skipped"],
    ["jupiter-order", 0.998, "confirmed"],
    ["jupiter-order", 0.5, "skipped"],
  ])("%s's quote with no price of ours to check it: the pools are bought from when they pay as much (%s: %s)", async (venue, share, status) => {
    const { leg } = await setup();
    unpriced(mBTC);
    const real = app.chains.mock.quote.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async ({ excludeVenues, ...req }) => {
      const q = await real(req);
      if (!excludeVenues?.includes(venue)) return { ...q, venue };
      const scale = (v: bigint) => (v * BigInt(share * 1000)) / 1000n;
      return { ...q, expectedOut: scale(q.expectedOut), minOut: scale(q.minOut) };
    });
    const done = await app.executor.drive(leg.id);
    expect(done.status, done.error ?? "").toBe(status);
  });

  it("makes the buy smaller once, however often the market refuses it", async () => {
    const { leg } = await setup();
    app.store.setKv(`tradability:mock:${mBTC}`, measured([PLACES(10, 0.1), PLACES(100, 1), PLACES(1_000, 2)]));
    refuse(SLIPPED, 6);
    const sizes: number[] = [];
    for (let i = 0; i < 6; i++) sizes.push((await tryOnce(leg.id)).usdValue ?? 0);
    const done = await app.executor.drive(leg.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect([...sizes, done.usdValue ?? 0].map(Math.round)).toEqual([600, 600, 600, 100, 100, 100, 100]);
  });

  it("a buy of a shared fee budget is not made so small that its fee passes the owner's cap for one buy", async () => {
    const { leg } = await setup({ feePolicy: "hybrid", maxFeePct: 1, maxLegFeePct: 1 });
    app.store.setKv(`tradability:mock:${mBTC}`, measured([PLACES(10, 0.1), PLACES(1_000, 2)]));
    app.store.db.prepare("UPDATE executions SET params = json_set(params, '$.feeAllowanceUsd', 5) WHERE id = ?").run(leg.id);
    // $0.50 a swap: 1% of $50.
    const fee = await app.prices.valueUsd("mock", NATIVE, E18);
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockResolvedValue(BigInt(Math.round((0.5 / fee!) * 1e18)));
    refuse(SLIPPED, 3);
    for (let i = 0; i < 3; i++) await tryOnce(leg.id);
    const done = await app.executor.drive(leg.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(done.usdValue).toBeCloseTo(50, 0);
  });

  /** A buy of `usd` paid with a token, its approval confirmed, whose fee limit is `fees` network fees. */
  const approvedThenRefused = async (fees: number) => {
    const usdOne = (await app.prices.valueUsd("mock", NATIVE, await app.chains.mock.estimateSwapFee("economy")))!;
    // Half of the $50 deposit is this strategy's.
    const { leg } = await setup({ triggerAssets: [mUSD], maxFeePct: ((usdOne * fees) / 25) * 100 }, mUSD, 50_000_000n);
    refuse(SLIPPED, 1);
    await app.executor.drive(leg.id);
    vi.setSystemTime(Date.now() + 60_000);
    return leg;
  };
  it("counts the fees already paid: a second approval that would pass the fee limit is not sent", async () => {
    const leg = await approvedThenRefused(2.5);
    const sign = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(leg.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/fee ~\$.* is too high/);
    expect(sign).not.toHaveBeenCalled();
  });
  it("does not charge a landed approval twice: the swap alone still fits the limit", async () => {
    const real = app.chains.mock.buildSwap.bind(app.chains.mock);
    let approved = false;
    vi.spyOn(app.chains.mock, "buildSwap").mockImplementation(async (...a) => {
      const txs = await real(...a);
      const out = approved ? txs.filter((t) => t.label === "swap").map(({ dependsOnPrevious: _, ...t }) => t) : txs;
      approved = true;
      return out;
    });
    const leg = await approvedThenRefused(2.5);
    const done = await app.executor.drive(leg.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(done.txs.map((t) => t.label)).toEqual(["approve", "swap"]);
  });

  it("the owner's Retry of a manual buy whose window ran out starts a new window", async () => {
    const { w } = await setup();
    const buy = await call<{ id: string }>("POST", "/api/trade/execute", {
      walletId: w.id,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: (E18 / 10n).toString(),
      confirm: true,
    });
    const sim = refuse(SLIPPED);
    let e = await tryOnce(buy.id);
    for (let i = 0; i < 40 && e.status === "pending"; i++) e = await tryOnce(buy.id);
    expect(e.status).toBe("failed");
    vi.setSystemTime(Date.now() + 60 * 60_000);
    expect(await call<object>("POST", `/api/executions/${buy.id}/retry`)).toMatchObject({ status: "pending" });
    const until = new Date(Date.now() + 10 * 60_000).toISOString(); // a manual buy has no strategy: MANUAL_RETRY_MS
    const again = await tryOnce(buy.id);
    expect(again.status, again.error ?? "").toBe("pending");
    expect(publicExecution(again).retry).toMatchObject({ count: 1, until });
    sim.mockRestore();
    expect((await app.executor.drive(buy.id)).status).toBe("confirmed");
  });

  it("a wait that is not the market's doesn't use the window up: the emergency stop", async () => {
    const { leg } = await setup({ retryMinutes: 30 });
    refuse(SLIPPED);
    await tryOnce(leg.id);
    app.store.updateSettings({ killSwitch: true });
    await app.executor.tick();
    vi.setSystemTime(Date.now() + 60 * 60_000);
    app.store.updateSettings({ killSwitch: false });
    const e = await app.executor.drive(leg.id, 1);
    expect(e.status, e.error ?? "").toBe("pending");
    expect(publicExecution(e).retry).toMatchObject({ count: 2, until: "2026-12-21T17:30:00.000Z" });
  });
  it("a wait that is not the market's doesn't use the window up: coin for fees missing in the middle of a try", async () => {
    const { leg } = await setup({ retryMinutes: 30 });
    const sim = refuse(SLIPPED, 1);
    await tryOnce(leg.id);
    sim.mockRestore();
    const dry = vi.spyOn(app.chains.mock, "simulate").mockResolvedValue({ ok: false, error: "insufficient funds for gas", fee: null, amountOut: null });
    for (let i = 0; i < 12; i++) await tryOnce(leg.id);
    expect(Date.now()).toBeGreaterThan(Date.parse("2026-12-21T16:40:00Z"));
    dry.mockRestore();
    refuse(SLIPPED);
    expect((await app.executor.drive(leg.id, 1)).status).toBe("pending");
  });

  /** A pot of 2 coins, all of a 3-coin wallet but 1.01 of it reserved for gas: 0.01 ($6) of the pot is under the reserve. */
  const reserved = async (patch: Record<string, unknown> = {}) => {
    const { gasReserve } = app.store.getSettings();
    app.store.updateSettings({ gasReserve: { ...gasReserve, mock: ((E18 * 101n) / 100n).toString() } });
    const { s, w } = await setup({ percentBps: 10_000, ...patch });
    const run = async (rounds: number) => {
      for (let i = 0; i < rounds; i++) {
        await app.scheduler.tick();
        for (const e of buys(s).filter((b) => b.status === "pending")) await app.executor.drive(e.id);
        vi.setSystemTime(Date.now() + 11 * 60_000);
      }
    };
    return { s, w, run, restore: () => app.store.updateSettings({ gasReserve }) };
  };
  const open = (s: Strategy) => app.store.openCredits(s.id).reduce((sum, c) => sum + BigInt(c.amount), 0n);

  it("the part of a coin pot under the gas reserve stays open: no batch, no pause, no write-off, and it is bought once more coin arrives", async () => {
    const { s, w, run, restore } = await reserved();
    try {
      await run(8);
      expect(buys(s).map((e) => e.status)).toEqual(["confirmed"]);
      expect(open(s)).toBe(E18 / 100n);
      expect(app.store.getKv(`cooldown:${s.id}`)).toBeNull();
      expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(/within the gas reserve/);
      expect(reconcileStrategy(app.store, s.id)).toMatchObject({ balanced: true, orphans: [] });
      // More coin, not a deposit of this strategy's: what was under the reserve is spendable.
      app.chains.mock.injectDeposit(w.address, NATIVE, E18);
      await run(2);
      expect(buys(s).map((e) => e.status)).toEqual(["confirmed", "confirmed"]);
      expect(open(s)).toBe(0n);
      expect(reconcileStrategy(app.store, s.id)).toMatchObject({ balanced: true, orphans: [] });
    } finally {
      restore();
    }
  });

  it("a stablecoin deposit is bought at once while coin waits under the reserve", async () => {
    const { s, w, run, restore } = await reserved();
    try {
      await run(2);
      app.chains.mock.injectDeposit(w.address, mUSD, 50_000_000n);
      await app.monitor.tick("mock");
      await app.scheduler.tick();
      const [next] = buys(s).filter((e) => e.status === "pending");
      expect(next).toMatchObject({ assetIn: mUSD });
      expect(open(s)).toBe(E18 / 100n);
    } finally {
      restore();
    }
  });

  it("coin a buy that is still waiting will spend is not planned a second time", async () => {
    const { s, w, restore } = await reserved(); // 1.99 planned, not bought yet
    try {
      app.chains.mock.injectDeposit(w.address, NATIVE, E18);
      await app.monitor.tick("mock");
      await app.scheduler.tick();
      expect(
        buys(s)
          .map((e) => BigInt(e.amountIn))
          .sort(),
      ).toEqual([E18, (E18 * 199n) / 100n]);
      expect(open(s)).toBe(E18 / 100n);
    } finally {
      restore();
    }
  });

  it("an old write-off on a buy still waiting at the upgrade is dropped: refused, all of its money goes back", async () => {
    const { leg } = await setup();
    app.store.db.prepare("UPDATE executions SET params = json_set(params, '$.unbackedAmount', '1000') WHERE id = ?").run(leg.id);
    vi.spyOn(app.chains.mock, "quote").mockRejectedValue(new NoRouteError("No route"));
    expect((await app.executor.drive(leg.id)).status).toBe("skipped");
    expect(app.store.openCredits(leg.strategyId!).map((c) => c.amount)).toEqual([leg.amountIn]);
  });

  it("a smaller buy whose fresh quote is refused leaves no pause for the next one", async () => {
    const { s, leg } = await setup();
    app.store.setKv(`tradability:mock:${mBTC}`, measured([PLACES(100, 1), PLACES(1_000, 9)]));
    let estimates = 0;
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 9_000);
      // The first estimate sizes the buy, the second is checked after its quote passed: the pool empties in between.
      if (++estimates === 2) app.chains.mock.pairDepthUsd.set(`${NATIVE}>${mBTC}`, 100);
      return 1n;
    });
    const done = await app.executor.drive(leg.id);
    expect(done.status, done.error ?? "").toBe("skipped");
    expect(done.error).toMatch(/impact|below our own prices/i);
    expect(sliceWaiting(app.store, s.id, "mock", mBTC)).toBe(false);
  });

  it("a slice pauses the next one once it is sent, not while the market keeps refusing it", async () => {
    const { s, leg } = await setup();
    app.store.setKv(`tradability:mock:${mBTC}`, measured([PLACES(100, 1), PLACES(1_000, 9)]));
    refuse(SLIPPED, 2);
    expect(Math.round((await tryOnce(leg.id)).usdValue ?? 0)).toBe(100);
    expect(sliceWaiting(app.store, s.id, "mock", mBTC)).toBe(false);
    await tryOnce(leg.id);
    expect(sliceWaiting(app.store, s.id, "mock", mBTC)).toBe(false);
    expect((await app.executor.drive(leg.id)).status).toBe("confirmed");
    expect(sliceWaiting(app.store, s.id, "mock", mBTC)).toBe(true);
  });

  it("a simulated output below the minimum is the market's: tried again, never signed below it", async () => {
    const { leg } = await setup();
    const real = app.chains.mock.simulate.bind(app.chains.mock);
    const sim = vi.spyOn(app.chains.mock, "simulate").mockImplementation(async (tx, from) => ({ ...(await real(tx, from)), amountOut: 1n }));
    const sign = vi.spyOn(app.chains.mock, "sign");
    const e = await tryOnce(leg.id);
    expect(e.status).toBe("pending");
    expect(e.error).toMatch(/^Simulation returned 1 below the minimum \d+; not signing/);
    expect(publicExecution(e).limitHit?.kind).toBe("slippage");
    expect(sign).not.toHaveBeenCalled();
    sim.mockRestore();
    expect((await app.executor.drive(leg.id)).status).toBe("confirmed");
  });

  it("with refills on, a wallet without coin still refuses kept money once, and is warned about once until the coin is back", async () => {
    const { s, w, leg } = await setup({ triggerAssets: [mUSD] }, mUSD, 50_000_000n);
    await app.executor.drive(leg.id);
    const warned = vi.spyOn(app.bus, "log");
    const warnings = () => warned.mock.calls.filter(([level, type]) => level === "warn" && type === "executor.no_gas").length;
    const dry = () => vi.spyOn(app.chains.mock, "getBalance").mockImplementation(async (_w, asset) => (asset === NATIVE ? 0n : 10n ** 12n));
    const balance = dry();
    app.store.updateSettings({ gasTopUp: { ...app.store.getSettings().gasTopUp, enabled: true } });
    app.chains.mock.injectDeposit(w.address, mUSD, 5_000_000_000n);
    await app.monitor.tick("mock");
    const rounds = async (n: number) => {
      for (let i = 0; i < n; i++) {
        await app.scheduler.tick();
        for (const e of app.store.executionsByStatus(["pending"]).filter((b) => b.strategyId === s.id)) await app.executor.drive(e.id);
        vi.setSystemTime(Date.now() + 45 * 60_000);
      }
    };
    await rounds(8);
    const refused = buys(s).filter((e) => e.status === "skipped").length;
    expect(refused).toBeLessThanOrEqual(2);
    expect(warnings()).toBe(1);
    balance.mockRestore();
    await rounds(1);
    expect(buys(s).filter((e) => e.status === "confirmed").length).toBeGreaterThan(1);
    dry();
    app.chains.mock.injectDeposit(w.address, mUSD, 5_000_000_000n);
    await app.monitor.tick("mock");
    await rounds(3);
    expect(warnings()).toBe(2);
    app.store.updateSettings({ gasTopUp: { ...app.store.getSettings().gasTopUp, enabled: false } });
  });

  it("an edit that doesn't name the retry time keeps it", async () => {
    const { s } = await setup({ retryMinutes: 120 });
    const input = Object.fromEntries(Object.keys(StrategyInput.shape).flatMap((k) => (k in s ? [[k, s[k as keyof Strategy]]] : [])));
    const { retryMinutes: _, ...without } = input;
    const put = async (body: object) => {
      const res = await server.inject({ method: "PUT", url: `/api/strategies/${s.id}`, payload: body });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as Strategy).retryMinutes;
    };
    expect(await put(without)).toBe(120);
    expect(await put({ ...without, retryMinutes: 45 })).toBe(45);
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
