import { describe, expect, it, vi } from "vitest";
import type { Strategy } from "@diversify/shared";
import { MOCK_NATIVE_PRICE_USD } from "../src/chains/mock/driver.ts";
import { fastClock } from "./fast-clock.ts";
import {
  mUSD,
  DEPOSIT,
  TICKERS,
  NO_REFERENCE,
  THIN,
  tokenOf,
  INTU,
  app,
  server,
  call,
  setupWallet,
  techFuture20,
  depositUsdt,
  driveAll,
  books,
  quoteCalls,
} from "./incident-tech-future-20.setup.ts";

// The incident of incident-tech-future-20.setup.ts, continued: files of their own run side by side.

describe("replanning after the strategy changes (Tech Future 20 → Liquid 12, 3.80 USDT kept for four tokens)", () => {
  type PlanState = import("@diversify/shared").StrategyPlanState;
  type Preview = import("zod").infer<typeof import("@diversify/shared").BatchPreview>;
  const SATURDAY_NOON = new Date("2026-12-19T15:00:00Z");
  const MONDAY_OPEN = new Date("2026-12-21T15:00:00Z");

  async function put<T>(url: string, body: unknown): Promise<{ status: number; body: T }> {
    const res = await server.inject({ method: "PUT", url, payload: body as object });
    return { status: res.statusCode, body: res.json() as T };
  }
  const inputOf = (s: Strategy) => {
    const { id: _i, lifecycle: _l, closedAt: _c, state: _s, chain: _ch, createdAt: _ca, updatedAt: _u, rebalance: _r, ...input } = s;
    return input;
  };
  const pot = (id: string) => app.store.openCredits(id).reduce((sum, c) => sum + BigInt(c.amount), 0n);

  /** Wednesday: a batch of four buys; Saturday: each is deferred (no current share price) and its money kept for its token. */
  async function keptForFour() {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { maxAssetsPerBuy: 4 });
    const legs = await depositUsdt(w, DEPOSIT);
    expect(legs.filter((e) => e.kind === "auto_buy")).toHaveLength(4);
    vi.setSystemTime(SATURDAY_NOON);
    await driveAll(legs);
    const kept = app.store.openCredits(s.id);
    expect(kept.every((c) => c.reservedFor !== null)).toBe(true);
    expect(pot(s.id)).toBe(DEPOSIT);
    const four = [...new Set(kept.map((c) => c.reservedFor!))];
    expect(four).toHaveLength(4);
    return { w, s, four };
  }

  /** Liquid 12: the four kept tokens and eight others that can be bought. */
  async function liquid12(four: string[]): Promise<string> {
    const others = TICKERS.map(tokenOf).filter((t) => !four.includes(t) && t !== INTU && ![...NO_REFERENCE, ...THIN].map(tokenOf).includes(t));
    const items = [...four, ...others.slice(0, 8)].map((token, i) => ({ token, weightBps: i < 4 ? 834 : 833 }));
    const res = await call<{ id: string }>("POST", "/api/baskets", { name: "Solana xStocks | Liquid 12", chain: "mock", items });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.id;
  }

  it("the original problem: after the basket change the money is free again, the preview plans the new basket, nothing is bought", async () => {
    const { s, four } = await keptForFour();
    const before = (await call<PlanState>("GET", `/api/strategies/${s.id}/plan-state`)).body;
    expect(before).toMatchObject({ configurationVersion: 1, reservedUsd: 3.8, availableUsd: 0, requiresReplanning: false });

    expect((await server.inject({ method: "PATCH", url: `/api/strategies/${s.id}`, payload: { enabled: false } })).statusCode).toBe(200);
    const basketId = await liquid12(four);
    const executionsBefore = app.store.listExecutions({ limit: 1000, offset: 0 }).total;
    const creditsBefore = app.store.db.prepare("SELECT COUNT(*) n FROM credits WHERE strategy_id = ?").get(s.id);
    const edited = await put<Strategy>(`/api/strategies/${s.id}`, {
      ...inputOf(s),
      enabled: false,
      allocation: { mode: "basket", basketId },
      maxAssetsPerBuy: "auto",
      stockRules: { tradingHours: "market_hours", maxPremiumPct: 2 },
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);

    // The reservations of the old plan are released, not re-credited: same rows, same total, nothing new.
    expect(app.store.openCredits(s.id).every((c) => c.reservedFor === null)).toBe(true);
    expect(pot(s.id)).toBe(DEPOSIT);
    expect(app.store.db.prepare("SELECT COUNT(*) n FROM credits WHERE strategy_id = ?").get(s.id)).toEqual(creditsBefore);
    expect(edited.body.state.waitingReason).toBeNull(); // the old "kept for MSFTx, ..." is gone

    const state = (await call<PlanState>("GET", `/api/strategies/${s.id}/plan-state`)).body;
    expect(state).toMatchObject({
      configurationVersion: 2,
      totalUsd: 3.8,
      availableUsd: 3.8,
      reservedUsd: 0,
      pendingSettlementUsd: 0,
      stalePlans: 0,
      requiresReplanning: false,
      canExecuteNow: false,
      nextAction: "WAIT_FOR_MARKET",
    });
    expect(state.blockingReasons).toEqual(expect.arrayContaining(["MARKET_CLOSED", "STRATEGY_DISABLED"]));
    // Monday 9:30 New York (the scheduler checks on a 15-minute grid from now).
    const open = Date.parse(state.nextCheckAt!) - (MONDAY_OPEN.getTime() - 30 * 60_000);
    expect(open >= 0 && open < 15 * 60_000).toBe(true);

    // The preview is a plan of the new basket with why it waits, not a 409.
    const preview = await call<Preview>("POST", `/api/strategies/${s.id}/preview`);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({ basketId, status: "waiting", configurationVersion: 2 });
    expect(preview.body.legs).toHaveLength(12);
    expect(preview.body.legs.reduce((sum, l) => sum + BigInt(l.amountIn), 0n)).toBe(DEPOSIT);
    expect(preview.body.blockingReasons).toContain("MARKET_CLOSED");
    // Nothing was bought or planned for real, and the books still balance.
    expect(app.store.listExecutions({ limit: 1000, offset: 0 }).total).toBe(executionsBefore);
    expect(books(s.id).report.balanced).toBe(true);

    // Monday, in the session: switched on, the next batch spends the pot on the new basket.
    vi.setSystemTime(MONDAY_OPEN);
    expect((await server.inject({ method: "PATCH", url: `/api/strategies/${s.id}`, payload: { enabled: true } })).statusCode).toBe(200);
    await app.scheduler.tick();
    const batch = app.store.db.prepare("SELECT basket_id, plan FROM batches WHERE strategy_id = ? ORDER BY created_at DESC LIMIT 1").get(s.id) as {
      basket_id: string;
      plan: string;
    };
    expect(batch.basket_id).toBe(basketId);
    expect(JSON.parse(batch.plan).legs).toHaveLength(12);
    expect(pot(s.id)).toBe(0n);
  });

  it("finds the same stale reservations in data written by an older version (batches without a fingerprint), dry run first", async () => {
    const { s, four } = await keptForFour();
    app.store.db.exec("UPDATE batches SET plan = json_remove(plan, '$.configFingerprint')");
    const basketId = await liquid12(four);
    // Changed underneath the API, as an older version would have left it: nothing was replanned yet.
    app.store.saveStrategy(s.id, "mock", { ...inputOf(s), allocation: { mode: "basket", basketId } } as never);
    const dry = (await call<import("@diversify/shared").ReplanResult>("POST", `/api/strategies/${s.id}/replan`, { dryRun: true })).body;
    expect(dry.staleReservations).toHaveLength(4);
    expect(app.store.getKv("planver:" + s.id)).toBeNull(); // a dry run writes nothing, not even the version
    expect(dry.state).toMatchObject({ requiresReplanning: true, stalePlans: 4, nextAction: "REPLAN", availableUsd: 3.8, reservedUsd: 0 });
    expect(app.store.openCredits(s.id).every((c) => c.reservedFor !== null)).toBe(true); // a dry run writes nothing

    const done = (await call<import("@diversify/shared").ReplanResult>("POST", `/api/strategies/${s.id}/replan`, { dryRun: false })).body;
    expect(done.staleReservations).toHaveLength(4);
    expect(done.state.requiresReplanning).toBe(false);
    const journal = app.store.db.prepare("SELECT value FROM settings WHERE key LIKE ?").all(`replan:${s.id}:%`) as { value: string }[];
    expect(JSON.parse(journal[0]!.value).released).toHaveLength(4);
    // Again: nothing left to do.
    const again = (await call<import("@diversify/shared").ReplanResult>("POST", `/api/strategies/${s.id}/replan`, { dryRun: false })).body;
    expect(again.staleReservations).toHaveLength(0);
    expect(pot(s.id)).toBe(DEPOSIT);
  });

  it("cancels unsigned buys of the old plan with their money back free, and leaves a sent one to settle", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { maxAssetsPerBuy: 4 });
    const legs = (await depositUsdt(w, DEPOSIT)).filter((e) => e.kind === "auto_buy");
    await app.executor.drive(legs[0]!.id, 1); // signed and sent
    expect(app.store.getExecution(legs[0]!.id)!.status).toBe("submitted");
    const basketId = await liquid12(legs.map((e) => e.assetOut!));

    expect((await put(`/api/strategies/${s.id}`, { ...inputOf(s), allocation: { mode: "basket", basketId } })).status).toBe(200);
    expect(legs.slice(1).map((e) => app.store.getExecution(e.id)!.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(app.store.getExecution(legs[0]!.id)!.status).toBe("submitted");
    const state = (await call<PlanState>("GET", `/api/strategies/${s.id}/plan-state`)).body;
    expect(BigInt(state.funds[0]!.pendingSettlement)).toBe(BigInt(legs[0]!.amountIn));
    expect(BigInt(state.funds[0]!.available)).toBe(DEPOSIT - BigInt(legs[0]!.amountIn));
    expect(app.store.openCredits(s.id).every((c) => c.reservedFor === null)).toBe(true);
    expect(books(s.id).report.balanced).toBe(true);
  });

  it("a buy reconfigured while it waited is not signed: the executor retires it before signing", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { maxAssetsPerBuy: 4 });
    const [leg] = (await depositUsdt(w, DEPOSIT)).filter((e) => e.kind === "auto_buy");
    // A change that reached the database without the API's replan (another process, an older version).
    app.store.saveStrategy(s.id, "mock", { ...inputOf(s), maxPriceImpactBps: 50 } as never);
    const after = await app.executor.drive(leg!.id, 2);
    expect(after).toMatchObject({ status: "cancelled", error: expect.stringMatching(/superseded/) });
    expect(after.txs).toHaveLength(0);
    // How buys are made changed, not what the token is owed: its money stays kept for it, never spread over the basket.
    expect(app.store.db.prepare("SELECT reserved_for FROM credits WHERE source_execution_id = ?").get(leg!.id)).toEqual({
      reserved_for: leg!.params.legToken ?? leg!.assetOut,
    });
  });

  it("money kept by batches planned before allocation fingerprints: kept while the configuration is unchanged, freed once it changes", async () => {
    const { s } = await keptForFour();
    app.store.db.exec("UPDATE batches SET plan = json_remove(plan, '$.allocationFingerprint')");
    await app.scheduler.tick();
    expect(app.store.openCredits(s.id).filter((c) => c.reservedFor !== null)).toHaveLength(4);
    // Which part of an older configuration changed can't be told: such money is freed, as it always was.
    const edited = await put(`/api/strategies/${s.id}`, { ...inputOf(s), feeLevel: "standard" });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(app.store.openCredits(s.id).filter((c) => c.reservedFor !== null)).toHaveLength(0);
  });

  it("a new fee level, fee limit, slippage or price-impact limit keeps what each token is owed", async () => {
    const { s, four } = await keptForFour();
    const edited = await put(`/api/strategies/${s.id}`, { ...inputOf(s), feeLevel: "standard", maxFeePct: 3, slippageBps: 150, maxPriceImpactBps: 300 });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const kept = app.store.openCredits(s.id).filter((c) => c.reservedFor !== null);
    expect(kept).toHaveLength(4);
    expect(new Set(kept.map((c) => c.reservedFor))).toEqual(new Set(four));
  });

  it("a new name or schedule replans nothing; new weights of the same basket do", async () => {
    const { s, four } = await keptForFour();
    const renamed = await put(`/api/strategies/${s.id}`, { ...inputOf(s), name: "Renamed", schedule: { mode: "threshold", minBatchUsd: 5 } });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(app.store.openCredits(s.id).filter((c) => c.reservedFor !== null)).toHaveLength(4);
    expect((await call<PlanState>("GET", `/api/strategies/${s.id}/plan-state`)).body.configurationVersion).toBe(1);

    const basket = app.store.getBasket(s.allocation.mode === "basket" ? s.allocation.basketId : "")!;
    const items = basket.items.map((i, n) => ({ token: i.token, weightBps: n === 0 ? 600 : n === 1 ? 400 : i.weightBps }));
    expect((await put(`/api/baskets/${basket.id}`, { name: basket.name, chain: "mock", items })).status).toBe(200);
    expect(app.store.openCredits(s.id).every((c) => c.reservedFor === null)).toBe(true);
    expect(four).toHaveLength(4);
  });

  it("a read-only key may look (dry run) but not retire plans", async () => {
    const { s } = await keptForFour();
    const key = await call<{ secret: string }>("POST", "/api/api-keys", { name: "watcher", scope: "read" });
    const auth = { authorization: `Bearer ${key.body.secret}` };
    expect((await call("POST", `/api/strategies/${s.id}/replan`, { dryRun: true }, auth)).status).toBe(200);
    expect((await call("GET", `/api/strategies/${s.id}/plan-state`, undefined, auth)).status).toBe(200);
    expect((await call("POST", `/api/strategies/${s.id}/replan`, { dryRun: false }, auth)).status).toBe(403);
  });

  it("a strategy switched off forgets why it waited", async () => {
    const { s } = await keptForFour();
    await app.scheduler.tick();
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(/kept for/);
    expect((await server.inject({ method: "PATCH", url: `/api/strategies/${s.id}`, payload: { enabled: false } })).statusCode).toBe(200);
    await app.scheduler.tick();
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toBeNull();
  });
});

describe("gas status under a slow or failing RPC", () => {
  it("an unreadable balance is 503, never zero; a fee estimate stuck behind the venue's queue is reported unknown in time", async () => {
    const w = await setupWallet();
    vi.spyOn(app.chains.mock, "getBalance").mockRejectedValueOnce(new Error("HTTP 429 Too Many Requests"));
    const failed = await call<{ error: string }>("GET", `/api/wallets/${w.id}/gas`);
    expect(failed.status).toBe(503);
    expect(failed.body).toMatchObject({ error: "balances_unavailable" });

    vi.spyOn(app.chains.mock, "estimateSwapFee").mockImplementation(() => new Promise(() => {}));
    fastClock({ now: Date.now() });
    const started = Date.now();
    const slow = await call<{ native: string; swapFee: { economy: string | null }; runway: number | null }>("GET", `/api/wallets/${w.id}/gas`);
    expect(slow.status).toBe(200);
    expect(slow.body).toMatchObject({ swapFee: { economy: null }, runway: null });
    expect(BigInt(slow.body.native)).toBeGreaterThan(0n);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 20_000);
});

describe("coverage benchmark", () => {
  type Op = import("@diversify/shared").Operation;
  type Report = import("@diversify/shared").BenchmarkReport;
  async function runOnce(body: Record<string, unknown>): Promise<Report> {
    const started = await call<Op>("POST", "/api/benchmarks", body);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    let op = started.body;
    for (let i = 0; i < 400 && op.status === "running"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      op = (await call<Op>("GET", `/api/operations/${op.id}`)).body;
    }
    expect(op.status, op.error ?? "").toBe("done");
    return op.result as Report;
  }

  it("counts the whole catalog per issuer, quotes a seeded sample both ways, and repeats on the same tokens", async () => {
    const first = await runOnce({ chain: "mock", sample: 8, sizesUsd: [1, 10] });
    expect(first.catalog).toEqual([expect.objectContaining({ provider: "xstocks", tokens: TICKERS.length })]);
    expect(first.sampled).toBe(8);
    for (const s of first.bySize) expect(Object.values(s.counts).reduce((a, b) => a + b, 0)).toBe(8);
    expect(first.errors).toBe(0);
    // The reports are listed by when they finished: two runs can finish within one step of the clock.
    vi.setSystemTime(Date.now() + 1_000);
    const again = await runOnce({ chain: "mock", sample: 8, sizesUsd: [1, 10] });
    expect(again.usable.map((u) => u.token).sort()).toEqual(first.usable.map((u) => u.token).sort());
    const reports = (await call<Report[]>("GET", "/api/benchmarks/mock")).body;
    expect(reports.map((r) => r.id)).toEqual([again.id, first.id]);
  });

  it("starting one takes the admin scope; reading the reports doesn't", async () => {
    const key = await call<{ secret: string }>("POST", "/api/api-keys", { name: "reader", scope: "read" });
    const auth = { authorization: `Bearer ${key.body.secret}` };
    expect((await call("POST", "/api/benchmarks", { chain: "mock", sample: 1 }, auth)).status).toBe(403);
    expect((await call("GET", "/api/benchmarks/mock", undefined, auth)).status).toBe(200);
  });
});

describe('Tech Future 20 with maxAssetsPerBuy "all": every token keeps its share, the unaffordable ones are kept per token', () => {
  /** Ten tokens at 7% and ten at 3%. The light ones with a thin pool or no route are the ones that can't be bought at all. */
  const HEAVY = ["AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "TSLA", "AVGO", "ADBE", "AMD"];
  const LIGHT = ["ORCL", "CRM", "INTC", "CSCO", "QCOM", "TXN", "INTU", "NOW", "IBM", "NFLX"];
  const cheap = ["INTC", "CSCO", "QCOM", "TXN", "NOW", "IBM", "NFLX"];

  /** A buy costs $0.002 in fees: at a 1% fee share the smallest buy is $0.20 (economy, half of it: $0.40). */
  const cheapFees = () => {
    const coin = (usd: number) => BigInt(Math.round((usd / MOCK_NATIVE_PRICE_USD) * 1e18));
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockResolvedValue(coin(0.0016));
    vi.spyOn(app.chains.mock, "estimateApprovalFee").mockResolvedValue(coin(0.0004));
  };

  async function strategyOf(walletId: string, patch: Record<string, unknown>): Promise<Strategy> {
    for (const ticker of TICKERS)
      app.store.db.prepare("UPDATE tokens SET asset_class = 'crypto', stock = NULL WHERE chain = 'mock' AND address = ?").run(tokenOf(ticker));
    const basket = await call<{ id: string }>("POST", "/api/baskets", {
      name: "Tech Future 20, 7% and 3%",
      chain: "mock",
      items: [...HEAVY.map((t) => ({ token: tokenOf(t), weightBps: 700 })), ...LIGHT.map((t) => ({ token: tokenOf(t), weightBps: 300 }))],
    });
    expect(basket.status, JSON.stringify(basket.body)).toBe(200);
    const res = await call<Strategy>("POST", "/api/strategies", {
      name: "TF20 all",
      enabled: true,
      walletId,
      percentBps: 10_000,
      triggerAssets: [mUSD],
      allocation: { mode: "basket", basketId: basket.body.id },
      maxAssetsPerBuy: "all",
      maxPriceImpactBps: 100,
      maxFeePct: 1,
      catchUpBps: 0,
      ...patch,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  }
  const kept = (strategyId: string, ticker: string) =>
    app.store
      .openCredits(strategyId)
      .filter((c) => c.reservedFor === tokenOf(ticker))
      .reduce((sum, c) => sum + BigInt(c.amount), 0n);

  it("plans all 20 legs of 3.80, buys the 10 that are worth their fee, keeps the other 10 per token, and buys them once what is kept is", async () => {
    cheapFees();
    const w = await setupWallet();
    const s = await strategyOf(w.id, { executionMode: "adaptive" });
    expect(s.maxAssetsPerBuy).toBe("all");

    const first = await depositUsdt(w, DEPOSIT);
    const buys = first.filter((e) => e.kind === "auto_buy");
    expect(app.store.getBatch(buys[0]!.batchId!)!.plan.legs).toHaveLength(20);
    // 7% of 3.80 is 0.266, worth a buy at a $0.20 minimum; 3% is 0.114, not.
    expect(buys.map((e) => e.assetOut).sort()).toEqual(HEAVY.map(tokenOf).sort());
    for (const e of buys) expect(e.amountIn).toBe("266000");
    for (const t of LIGHT) expect(kept(s.id, t)).toBe(114_000n);
    await driveAll(buys);
    let b = books(s.id);
    expect(b.spent + b.available + b.inFlight).toBe(DEPOSIT);
    expect(b.unexplained).toBe(0n);
    expect(b.orphaned).toBe(0n);
    expect(b.report.balanced).toBe(true);

    // A second deposit: the heavy ones again; the light ones are kept again, 0.228 for each, and the next tick buys them.
    const second = await depositUsdt(w, DEPOSIT);
    expect(second.filter((e) => e.kind === "auto_buy").map((e) => e.amountIn)).toEqual(Array(10).fill("266000"));
    for (const t of LIGHT) expect(kept(s.id, t)).toBe(228_000n);
    await app.scheduler.tick();
    const accumulated = app.store
      .listExecutions({ kind: "auto_buy", status: "pending", limit: 100, offset: 0 })
      .items.map((e) => app.store.getExecution(e.id)!)
      .filter((e) => LIGHT.some((t) => e.assetOut === tokenOf(t)));
    expect(accumulated).toHaveLength(10);
    for (const e of accumulated) expect(e.amountIn).toBe("228000");
    await driveAll(second);
    const done = await driveAll(accumulated);
    // The seven that can be bought are bought with everything kept for them; the other three (no route, a thin pool) go back to
    // being kept for their token, set aside, and nothing was asked of Jupiter twice for INTUx.
    expect(
      done
        .filter((e) => e.status === "confirmed")
        .map((e) => e.assetOut)
        .sort(),
    ).toEqual(cheap.map(tokenOf).sort());
    for (const t of ["INTU", "ORCL", "CRM"]) expect(kept(s.id, t)).toBe(228_000n);
    for (const t of cheap) expect(kept(s.id, t)).toBe(0n);
    expect(quoteCalls.filter((a) => a === INTU)).toHaveLength(1);
    b = books(s.id);
    expect(b.spent + b.available + b.inFlight).toBe(DEPOSIT * 2n);
    expect(b.unexplained).toBe(0n);
    expect(b.orphaned).toBe(0n);
    expect(b.report.balanced).toBe(true);
    expect(b.available).toBe(3n * 228_000n); // what is left is exactly what is kept for the three

    // Third deposit: the tokens set aside keep their share too (342,000 each), and are not asked about again.
    await driveAll(await depositUsdt(w, DEPOSIT));
    for (const t of ["INTU", "ORCL", "CRM"]) expect(kept(s.id, t)).toBe(342_000n);
    expect(quoteCalls.filter((a) => a === INTU)).toHaveLength(1);
    expect(books(s.id).unexplained).toBe(0n);
    expect(books(s.id).report.balanced).toBe(true);
  });

  it("economy waits where adaptive buys: at half the fee share nothing of 3.80 is worth a buy, and the pot stays whole", async () => {
    cheapFees();
    const w = await setupWallet();
    const s = await strategyOf(w.id, { executionMode: "economy" });
    expect(await depositUsdt(w, DEPOSIT)).toEqual([]);
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(
      /Accumulating: \$3\.80 in the pot, the share of each token is below the smallest buy \(\$0\.40/,
    );
    expect(app.store.openCredits(s.id).map((c) => c.amount)).toEqual([DEPOSIT.toString()]);
    // Twice the money: 7% is 0.532, worth a buy at $0.40; 3% is 0.228, not.
    const legs = (await depositUsdt(w, DEPOSIT)).filter((e) => e.kind === "auto_buy");
    expect(legs.map((e) => e.assetOut).sort()).toEqual(HEAVY.map(tokenOf).sort());
    for (const e of legs) expect(e.amountIn).toBe("532000");
    for (const t of LIGHT) expect(kept(s.id, t)).toBe(228_000n);
    await driveAll(legs);
    expect(books(s.id).report.balanced).toBe(true);
  });
});
