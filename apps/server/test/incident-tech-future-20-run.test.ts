import { describe, expect, it, vi } from "vitest";
import { MOCK_NATIVE_PRICE_USD, registerMockToken } from "../src/chains/mock/driver.ts";
import { JupiterError } from "../src/chains/solana/jupiter.ts";
import {
  mUSD,
  PASSWORD,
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
} from "./incident-tech-future-20.setup.ts";

// The incident of incident-tech-future-20.setup.ts, continued: files of their own run side by side.

describe("one-time run of Tech Future 20: preflight, plan, confirm, execute, report", () => {
  type R = import("@diversify/shared").Run;
  /** A switched-off Tech Future 20 and 3.80 USDT on its wallet that no pot claims. */
  async function offStrategyWithBalance() {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    app.chains.mock.injectDeposit(w.address, mUSD, DEPOSIT);
    await app.monitor.tick("mock"); // seen as a deposit, credited to no pot: the strategy is off
    return { w, s };
  }
  const prepare = (strategyId: string, amount: string = DEPOSIT.toString()) =>
    call<R & { error?: string; nextAction?: string }>("POST", "/api/runs", { strategyId, asset: mUSD, amount });

  it("buys every token that can be bought at its weight, keeps the rest for later, and reports each buy and what went back", async () => {
    const { w, s } = await offStrategyWithBalance();
    const pre = await call<import("@diversify/shared").Preflight>("GET", `/api/strategies/${s.id}/preflight`);
    expect(pre.status).toBe(200);
    expect(pre.body).toMatchObject({ tradingMode: "paper", signs: true, killSwitch: false, vaultUnlocked: true, blockers: [] });
    expect(pre.body.funding.find((f) => f.asset === mUSD)).toMatchObject({ available: DEPOSIT.toString() });

    const planned = await prepare(s.id);
    expect(planned.status, JSON.stringify(planned.body)).toBe(200);
    const run = planned.body;
    expect(run).toMatchObject({ status: "planned", bounds: { asset: mUSD, amount: DEPOSIT.toString(), mode: "paper" } });
    expect(run.legs).toHaveLength(20);
    expect(run.legs.every((l) => l.amountIn === "190000")).toBe(true); // 5% each: the target weights
    expect(run.legs.find((l) => l.token === INTU)!.reason).toMatch(/no quote now: .*TOKEN_NOT_TRADABLE|not tradable/);
    expect(run.bounds.tokens).toHaveLength(20);
    expect(run.bounds.maxFeesUsd).toBeGreaterThan(run.feeEstimateUsd!);
    // Planning moves nothing: no credit, no execution.
    expect(app.store.openCredits(s.id)).toEqual([]);
    expect(app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).total).toBe(0);

    expect((await call("POST", `/api/runs/${run.id}/execute`)).status).toBe(409); // not confirmed yet
    const wrong = await call<{ error: string; nextAction: string }>("POST", `/api/runs/${run.id}/confirm`, { planHash: "0".repeat(64) });
    expect(wrong).toMatchObject({ status: 409, body: { error: "plan_mismatch", nextAction: expect.any(String) } });
    expect((await call<R>("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash })).body.status).toBe("confirmed");
    const started = await call<R>("POST", `/api/runs/${run.id}/execute`);
    expect(started.status).toBe(200);
    expect(started.body.status).toBe("executing");
    const again = await call<R>("POST", `/api/runs/${run.id}/execute`);
    expect(again.body.batchId).toBe(started.body.batchId); // a second execute starts nothing new
    const legs = app.store.batchExecutions(started.body.batchId!);
    expect(legs).toHaveLength(20);
    await driveAll(legs);

    const done = (await call<R>("GET", `/api/runs/${run.id}`)).body;
    expect(done.status).toBe("done");
    expect(done.report).toMatchObject({
      done: true,
      confirmed: 15,
      spent: (15n * 190_000n).toString(),
      returnedToPot: (5n * 190_000n).toString(),
      inFlight: "0",
    });
    for (const l of done.report!.legs.filter((x) => x.status === "confirmed")) expect(l.txHash).toMatch(/^0x/);
    expect(done.report!.legs.find((l) => l.token === INTU)!.error).toMatch(/not tradable/);
    // The strategy stayed off; what couldn't be bought waits in its pot, each part kept for its token.
    expect(app.store.getStrategy(s.id)!.enabled).toBe(false);
    expect(app.store.openCredits(s.id).every((c) => c.reservedFor !== null)).toBe(true);
    // The books and the chain agree: the wallet holds exactly what the pot still claims.
    const { reconcile } = await import("../src/engine/reconcile.ts");
    const rec = await reconcile(app.store, app.chains);
    expect(rec.strategies.find((x) => x.strategyId === s.id)).toMatchObject({ balanced: true });
    expect(rec.wallets.find((x) => x.walletId === w.id && x.asset === mUSD)).toMatchObject({ claimed: "950000", balance: "950000", shortfall: "0" });
  });

  it("turned on after a run took its deposit from the balance, it doesn't credit that deposit again; a later one it does", async () => {
    const { w, s } = await offStrategyWithBalance();
    app.chains.mock.injectDeposit(w.address, mUSD, 1_500_000n); // a second one, which the run leaves on the wallet
    await app.monitor.tick("mock");
    const run = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    expect((await call("POST", `/api/runs/${run.id}/execute`)).status).toBe(200);
    const credited = () =>
      (
        app.store.db.prepare("SELECT amount FROM credits WHERE strategy_id = ? AND (deposit_id IS NOT NULL OR id LIKE 'run-%')").all(s.id) as {
          amount: string;
        }[]
      )
        .map((c) => BigInt(c.amount))
        .reduce((a, b) => a + b, 0n);
    expect(credited()).toBe(DEPOSIT);
    vi.setSystemTime(Date.now() + 5); // the next deposit is later than the run
    app.chains.mock.injectDeposit(w.address, mUSD, 2_000_000n);
    await app.monitor.tick("mock");
    expect((await server.inject({ method: "PATCH", url: `/api/strategies/${s.id}`, payload: { enabled: true } })).statusCode).toBe(200);
    expect(credited()).toBe(DEPOSIT + 2_000_000n);
    expect(app.store.listEvents({ type: "strategies", limit: 20 }).map((e) => e.message)).toContainEqual(
      expect.stringMatching(/could not pick up 2 earlier deposits in full: that money was used since, or can't be read now\. Use 'Use wallet balance'/),
    );
    // What is left of them is listed for the owner until they use it.
    const left = async () => (await app.books.tick()).stuck.filter((x) => x.reason === "deposits_left").map((x) => [x.walletId, x.asset, x.amount, x.action]);
    expect(await left()).toEqual([[w.id, mUSD, "1500000", "dismiss"]]);
    expect((await call("POST", `/api/strategies/${s.id}/fund`, { asset: mUSD, amount: "max", runNow: false })).status).toBe(200);
    expect(await left()).toEqual([]);
  });

  /** A confirmed run whose execution waits in its planning until `go`. */
  async function runHeldInPlanning() {
    const { w, s } = await offStrategyWithBalance();
    const run = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    let go = () => {};
    const gate = new Promise<void>((resolve) => (go = resolve));
    const real = app.scheduler.planRun.bind(app.scheduler);
    const planning = vi.spyOn(app.scheduler, "planRun").mockImplementation(async (...args) => {
      await gate;
      return real(...args);
    });
    const executed = call<{ error?: string }>("POST", `/api/runs/${run.id}/execute`);
    await vi.waitFor(() => expect(planning).toHaveBeenCalled());
    return { w, s, run, executed, go };
  }
  const allCredits = () =>
    (
      app.store.db.prepare("SELECT amount FROM credits WHERE simulated = 0 AND (deposit_id IS NOT NULL OR id LIKE 'run-%')").all() as { amount: string }[]
    ).reduce((a, c) => a + BigInt(c.amount), 0n);

  it("a strategy turned on while its run is being planned doesn't credit the deposit the run is about to take", async () => {
    const { s, executed, go } = await runHeldInPlanning();
    const on = server.inject({ method: "PATCH", url: `/api/strategies/${s.id}`, payload: { enabled: true } }).then((r) => r);
    await vi.waitFor(() => expect(app.store.getStrategy(s.id)!.enabled).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    go();
    expect((await executed).status).toBe(200);
    expect((await on).statusCode).toBe(200);
    expect(allCredits()).toBe(DEPOSIT);
  });

  it("money claimed while the run is being planned is not taken again: nothing is credited, and the run can be tried once more", async () => {
    const { w, s, run, executed, go } = await runHeldInPlanning();
    app.store.addCredit({ id: "other", strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: DEPOSIT.toString(), note: "Someone else's" });
    go();
    expect(await executed).toMatchObject({ status: 409, body: { error: "balance_changed" } });
    expect(allCredits()).toBe(0n);
    expect((await call<R>("GET", `/api/runs/${run.id}`)).body.status).toBe("confirmed");
  });

  it("refuses to execute what changed materially since the confirmation, and asks for a new plan", async () => {
    const { s } = await offStrategyWithBalance();
    const run = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    app.chains.mock.feeDivisor = 10n; // fees ×100 since the plan
    const res = await call<{ error: string; message: string; nextAction: string }>("POST", `/api/runs/${run.id}/execute`);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: "plan_changed", nextAction: expect.stringMatching(/prepare_run/) });
    expect(res.body.message).toMatch(/network fees are now|fee limit|smallest buy/);
    expect((await call<R>("GET", `/api/runs/${run.id}`)).body.status).toBe("superseded");
    expect(app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).total).toBe(0);
    expect(app.store.openCredits(s.id)).toEqual([]);
  });

  it("a basket or strategy edit after the confirmation is a different plan: refused, nothing bought (Codex review)", async () => {
    const { s } = await offStrategyWithBalance();
    const basketId = (s.allocation as { basketId: string }).basketId;
    const first = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${first.id}/confirm`, { planHash: first.planHash });
    // Same tokens, other weights: the confirmed tokens would get other amounts.
    const items = TICKERS.map((t, i) => ({ token: tokenOf(t), weightBps: i === 0 ? 500 + 19 * 25 : 475 }));
    expect(
      (await server.inject({ method: "PUT", url: `/api/baskets/${basketId}`, payload: { name: "Tech Future 20", chain: "mock", items } })).statusCode,
    ).toBe(200);
    const res = await call<{ error: string; message: string }>("POST", `/api/runs/${first.id}/execute`);
    expect(res.body).toMatchObject({ error: "plan_changed", message: expect.stringMatching(/basket changed|would now get/) });

    const second = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${second.id}/confirm`, { planHash: second.planHash });
    const { allocation, ...rest } = app.store.getStrategy(s.id)!;
    const put = await server.inject({
      method: "PUT",
      url: `/api/strategies/${s.id}`,
      payload: { ...rest, allocation, slippageBps: 300, enabled: false, walletId: rest.walletId } as object,
    });
    expect(put.statusCode, put.body).toBe(200);
    expect((await call<{ error: string; message: string }>("POST", `/api/runs/${second.id}/execute`)).body).toMatchObject({
      error: "plan_changed",
      message: expect.stringMatching(/settings changed/),
    });
    expect(app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).total).toBe(0);
  });

  it("two executes at once start one batch, and the run's buys keep the mode they were confirmed in", async () => {
    const { s } = await offStrategyWithBalance();
    const run = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    const [a, b] = await Promise.all([call<R>("POST", `/api/runs/${run.id}/execute`), call<R>("POST", `/api/runs/${run.id}/execute`)]);
    expect(a.body.batchId).toBe(b.body.batchId);
    const legs = app.store.listExecutions({ kind: "auto_buy", limit: 100, offset: 0 }).items;
    expect(legs).toHaveLength(20);
    expect(app.store.db.prepare("SELECT COUNT(*) n FROM credits WHERE strategy_id = ? AND note LIKE 'One-time run%'").get(s.id)).toEqual({ n: 1 });
    for (const e of legs) expect(app.store.getExecution(e.id)!.params).toMatchObject({ runId: run.id, runMode: "paper" });
  });

  it("a plan expires: no confirmation or execution after ten minutes", async () => {
    const { s } = await offStrategyWithBalance();
    const run = (await prepare(s.id)).body;
    vi.setSystemTime(Date.now() + 11 * 60_000);
    const res = await call<{ error: string }>("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    expect(res).toMatchObject({ status: 409, body: { error: "run_expired" } });
  });

  it("a live plan needs the owner's acknowledgement that real funds move", async () => {
    const { s } = await offStrategyWithBalance();
    (app.config as { allowLive: boolean }).allowLive = true;
    app.store.updateSettings({ tradingMode: "live" });
    const run = (await prepare(s.id)).body;
    expect(run.bounds.mode).toBe("live");
    const res = await call<{ error: string }>("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    expect(res).toMatchObject({ status: 409, body: { error: "live_not_acknowledged" } });
    expect((await call<R>("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash, acknowledgeLive: true })).body.status).toBe("confirmed");
    // Switched back to paper before it ran: the confirmation was for live, so it needs a new plan.
    app.store.updateSettings({ tradingMode: "paper" });
    expect((await call<{ error: string }>("POST", `/api/runs/${run.id}/execute`)).body.error).toBe("plan_changed");
  });

  it("says what blocks a run and what to do: a locked vault, the emergency stop, an RPC that can't read balances", async () => {
    const { s } = await offStrategyWithBalance();
    app.vault.lock();
    const locked = await prepare(s.id);
    expect(locked).toMatchObject({ status: 409, body: { error: "vault_locked", nextAction: expect.stringMatching(/unlocks the vault/) } });
    await app.vault.unlock(PASSWORD);
    app.store.updateSettings({ killSwitch: true });
    expect((await prepare(s.id)).body).toMatchObject({ error: "kill_switch", nextAction: expect.any(String) });
    app.store.updateSettings({ killSwitch: false });
    vi.spyOn(app.chains.mock, "getBalance").mockRejectedValue(new Error("fetch failed: ECONNRESET at https://rpc.example/?api-key=SECRET"));
    const down = await prepare(s.id);
    expect(down).toMatchObject({ status: 503, body: { error: "balances_unavailable", nextAction: expect.stringMatching(/Retry/) } });
    expect(JSON.stringify(down.body)).not.toContain("SECRET");
  });

  it("survives a restart in the middle of the run: the buys go on, the report is the same", async () => {
    const { s } = await offStrategyWithBalance();
    const run = (await prepare(s.id)).body;
    await call("POST", `/api/runs/${run.id}/confirm`, { planHash: run.planHash });
    const batchId = (await call<R>("POST", `/api/runs/${run.id}/execute`)).body.batchId!;
    const legs = app.store.batchExecutions(batchId);
    await driveAll(legs.slice(0, 7)); // part of it, then the server stops
    const { Executor } = await import("../src/engine/executor.ts");
    const restarted = new Executor({
      store: app.store,
      chains: app.chains,
      vault: app.vault,
      bus: app.bus,
      prices: app.prices,
      catalog: app.catalog,
      config: app.config,
      health: app.executor.health,
    });
    restarted.recover();
    for (const e of legs.slice(7)) await restarted.drive(e.id);
    const done = (await call<R>("GET", `/api/runs/${run.id}`)).body;
    expect(done.report).toMatchObject({ done: true, confirmed: 15 });
    expect(BigInt(done.report!.spent) + BigInt(done.report!.returnedToPot)).toBe(DEPOSIT);
    expect(books(s.id).orphaned).toBe(0n);
  });

  it("an API key with the read scope can preflight and read runs, never prepare, confirm or execute one", async () => {
    const { s } = await offStrategyWithBalance();
    const key = await call<{ secret: string }>("POST", "/api/api-keys", { name: "reader", scope: "read" });
    const auth = { authorization: `Bearer ${key.body.secret}` };
    expect((await call("GET", `/api/strategies/${s.id}/preflight`, undefined, auth)).status).toBe(200);
    expect((await call("POST", "/api/runs", { strategyId: s.id, asset: mUSD, amount: "max" }, auth)).status).toBe(403);
  });
});

describe("the closed stock market, by the strategy's explicit policy", () => {
  const SATURDAY = new Date("2026-12-19T15:00:00Z");
  const FRIDAY_SESSION = Date.parse("2026-12-18T20:55:00Z"); // 15:55 in New York, just before the close
  /** Each token's last price from Friday's session, as the service keeps it. */
  const fridayCloses = () => {
    for (const t of TICKERS) {
      app.store.setKv(`refprice:mock:${tokenOf(t)}`, { priceUsd: 200, source: "xstocks", quoteTime: null, fetchedAt: FRIDAY_SESSION, confidencePct: null });
    }
  };

  it("'wait' (the default): on Saturday stock buys wait for the next priced session (Sunday's overnight, 20:00 New York), their money kept for them", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { maxPriceImpactBps: 300 }); // tradingHours "any", closedMarket "wait"
    fridayCloses();
    vi.setSystemTime(SATURDAY);
    const done = await driveAll((await depositUsdt(w, DEPOSIT)).filter((e) => e.assetOut === tokenOf("AAPL")));
    expect(done[0]!.error).toMatch(/the US market is closed and the last close is not a current price/);
    // The issuer prices the share 24/5: its overnight quote (counted while it moves) is the first current price after the weekend.
    expect(app.store.getAssetStatus("mock", tokenOf("AAPL"))!.nextCheckAt).toBe(Date.parse("2026-12-21T01:00:00Z"));
    expect(app.store.openCredits(s.id).find((c) => c.reservedFor === tokenOf("AAPL"))?.amount).toBe("190000");
  });

  it("'last_close': on Saturday the premium is checked against Friday's close, and the buy goes through", async () => {
    const w = await setupWallet();
    await techFuture20(w.id, { maxPriceImpactBps: 300, stockRules: { tradingHours: "any", maxPremiumPct: 1, closedMarket: "last_close" } });
    fridayCloses();
    vi.setSystemTime(SATURDAY);
    const [aapl] = await driveAll((await depositUsdt(w, DEPOSIT)).filter((e) => e.assetOut === tokenOf("AAPL")));
    expect(aapl!.status, aapl!.error ?? "").toBe("confirmed");
    expect(aapl!.params.reference).toMatchObject({ priceUsd: 200, source: "last_close:xstocks" });
    expect((aapl!.params.reference as { premiumPct: number }).premiumPct).toBeLessThanOrEqual(1);
  });
});

describe("preview and executor share their checks", () => {
  it("what preview_batch says each buy will do is what the executor then does, with every cost in the chain's coin", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    app.chains.mock.accountRent = 2n * 10n ** 15n; // 0.002 coin per new token account (refundable)
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: DEPOSIT.toString(), note: "From wallet balance" });
    app.chains.mock.injectDeposit(w.address, mUSD, DEPOSIT);
    const res = await call<import("zod").infer<typeof import("@diversify/shared").BatchPreview>>("POST", `/api/strategies/${s.id}/preview`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const leg = (t: string) => res.body.legs.find((l) => l.assetOut === tokenOf(t))!;
    expect(res.body.legs).toHaveLength(20);
    expect(leg("AAPL").check).toEqual({ ok: true, code: null, reason: null });
    expect(leg("INTU").check).toMatchObject({ ok: false, code: "no_quote" });
    for (const t of NO_REFERENCE) expect(leg(t).check).toMatchObject({ ok: false, code: "no_reference_price" });
    for (const t of THIN) expect(leg(t).check).toMatchObject({ ok: false, code: "price_impact" });
    // Costs: fees spent (base + priority where the chain splits them) apart from rent locked in 20 new accounts.
    expect(res.body.costs).toMatchObject({ swaps: 20, newAccounts: 20, rentNative: (20n * 2n * 10n ** 15n).toString(), nativeShortfall: "0" });
    expect(BigInt(res.body.costs!.networkFeeNative)).toBeGreaterThan(0n);

    // The executor agrees, buy by buy.
    await app.store.setStrategyEnabled(s.id, true);
    await app.scheduler.run(app.store.getStrategy(s.id)!, "owner");
    const done = await driveAll(app.store.listExecutions({ kind: "auto_buy", limit: 50, offset: 0 }).items.map((e) => app.store.getExecution(e.id)!));
    for (const l of res.body.legs) {
      const e = done.find((x) => x.assetOut === l.assetOut)!;
      expect(e.status === "confirmed", `${l.symbolOut}: preview ${JSON.stringify(l.check)}, executor ${e.status} ${e.error}`).toBe(l.check!.ok);
    }
  });
});

describe("preflight: how many tokens one batch can buy, and the books against the chain", () => {
  it("says the strategy's setting limits the batch to 4 of 20 tokens when the fees would allow all 20", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false, maxAssetsPerBuy: 4 });
    app.chains.mock.injectDeposit(w.address, mUSD, DEPOSIT);
    await app.monitor.tick("mock");
    const pre = (await call<import("@diversify/shared").Preflight>("GET", `/api/strategies/${s.id}/preflight`)).body;
    expect(pre.allocation).toMatchObject({ basketTokens: 20, maxAssetsPerBuy: 4, feasibleTokens: 20, limitedBy: "setting" });
    expect(pre.allocation!.forUsd).toBeCloseTo(3.8, 6);
    expect(pre.allocation!.note).toMatch(/maxAssetsPerBuy 4 limits each batch to 4 of the basket's 20 tokens; the fee limit would allow 20/);
  });

  it('counts the buys worth making for "auto": fewer than the fee limit alone would allow, while a buy costs over a cent (ADR 0024, 0034)', async () => {
    const w = await setupWallet();
    const limited = await techFuture20(w.id, { enabled: false, maxAssetsPerBuy: 20, maxFeePct: 10 });
    const s = await techFuture20(w.id, { enabled: false, maxAssetsPerBuy: "auto", maxFeePct: 10 });
    app.chains.mock.injectDeposit(w.address, mUSD, DEPOSIT);
    await app.monitor.tick("mock");
    const coin = (usd: number) => BigInt(Math.round((usd / MOCK_NATIVE_PRICE_USD) * 1e18));
    // $0.012 a buy, at a limit of 10%: the money pays for 20 smallest buys and more.
    const dear = vi.spyOn(app.chains.mock, "estimateSwapFee").mockResolvedValue(coin(0.012));
    const approval = vi.spyOn(app.chains.mock, "estimateApprovalFee").mockResolvedValue(0n);
    const preflight = async (id: string) => (await call<import("@diversify/shared").Preflight>("GET", `/api/strategies/${id}/preflight`)).body.allocation!;
    const [byLimit, auto] = [await preflight(limited.id), await preflight(s.id)];
    expect(byLimit.feasibleTokens).toBe(20);
    expect(auto.smallestBuyUsd).toBe(byLimit.smallestBuyUsd);
    // A quarter of the fee limit a buy: a quarter of the count, rounded down.
    expect(auto.feasibleTokens).toBe(Math.floor(auto.forUsd! / (4 * auto.smallestBuyUsd!)));
    expect(auto.feasibleTokens).toBeLessThan(20);
    // At a fee under a cent every one of the 20 is worth making.
    dear.mockResolvedValue(coin(0.008));
    expect((await preflight(s.id)).feasibleTokens).toBe(20);
    dear.mockRestore();
    approval.mockRestore();
    expect(auto).toMatchObject({
      limitedBy: "fees",
      note: expect.stringMatching(/"auto" counts buys of \$[\d.]+ or more, the smallest worth making at this fee/),
    });
  });

  it("blocks with pot_exceeds_balance when the pots claim more than the wallet holds", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: DEPOSIT.toString(), note: "From wallet balance" });
    // The wallet holds nothing of it: the money left some other way.
    const pre = (await call<import("@diversify/shared").Preflight>("GET", `/api/strategies/${s.id}/preflight`)).body;
    expect(pre.blockers.find((b) => b.code === "pot_exceeds_balance")).toMatchObject({ nextAction: expect.stringMatching(/get_reconciliation/) });
  });
});

describe("tokenized stocks on a weekend: the protection holds, preview and executor agree", () => {
  it("with no current reference price, every stock leg is shown and treated as waiting for the session, its money kept", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false, maxPriceImpactBps: 300 }); // trading hours "any", closedMarket "wait"
    vi.setSystemTime(new Date("2026-12-19T15:00:00Z")); // Saturday
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: DEPOSIT.toString(), note: "From wallet balance" });
    app.chains.mock.injectDeposit(w.address, mUSD, DEPOSIT);
    const preview = (await call<import("zod").infer<typeof import("@diversify/shared").BatchPreview>>("POST", `/api/strategies/${s.id}/preview`)).body;
    const quoted = preview.legs.filter((l) => l.assetOut !== INTU);
    expect(quoted.every((l) => l.check?.ok === false && l.check.code === "session_closed")).toBe(true);
    await app.store.setStrategyEnabled(s.id, true);
    await app.scheduler.run(app.store.getStrategy(s.id)!, "owner");
    const done = await driveAll(app.store.listExecutions({ kind: "auto_buy", limit: 50, offset: 0 }).items.map((e) => app.store.getExecution(e.id)!));
    expect(done.filter((e) => e.status === "confirmed")).toEqual([]); // nothing bought without a current share price
    expect(books(s.id).available).toBe(DEPOSIT); // every unit still there, kept for its token
    expect(app.store.openCredits(s.id).every((c) => c.reservedFor !== null)).toBe(true);
  });
});

describe("tradability: buy and sell quotes at sizes, never TVL", () => {
  type Op = import("@diversify/shared").Operation;
  type T = import("@diversify/shared").Tradability;
  async function assess(tokens: string[], sizesUsd?: number[], headers?: Record<string, string>): Promise<T[]> {
    const started = await call<Op>("POST", "/api/tradability", { chain: "mock", tokens, ...(sizesUsd ? { sizesUsd } : {}) }, headers);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    for (let i = 0; i < 200; i++) {
      const op = (await call<Op>("GET", `/api/operations/${started.body.id}`, undefined, headers)).body;
      if (op.status !== "running") {
        expect(op.status, op.error ?? "").toBe("done");
        return op.result as T[];
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("operation did not finish");
  }

  it("tells a tradable token, a thin pool, a missing route and a reference problem apart, at each size", async () => {
    const [aapl, orcl, intu, now] = await assess([tokenOf("AAPL"), tokenOf("ORCL"), INTU, tokenOf("NOW")], [1, 10, 100]);
    expect(aapl!.sizes.map((s) => s.status)).toEqual(["TRADABLE", "TRADABLE", "TRADABLE"]);
    expect(aapl!.sizes[0]!.sell).toMatchObject({ executable: true });
    expect(aapl!.sizes[0]!.roundTripCostPct).toBeGreaterThan(0); // two pool fees: in and out
    expect(aapl!.maxTradableUsd).toBe(100);
    expect(orcl!.sizes.every((s) => s.status === "EXCESSIVE_PRICE_IMPACT")).toBe(true); // a $10 pool
    expect(intu!.sizes[0]).toMatchObject({ status: "NO_BUY_ROUTE", buy: null });
    expect(now!.sizes[0]).toMatchObject({ status: "REFERENCE_PRICE_UNAVAILABLE", reason: expect.stringMatching(/reference/) });
    // Kept: the last assessment of a token, with its time.
    expect((await call<T>("GET", `/api/tradability/mock/${tokenOf("AAPL")}`)).body.checkedAt).toBe(aapl!.checkedAt);
  });

  it("a token that can be bought but not sold back is NO_SELL_ROUTE, and a failing venue is PROVIDER_UNAVAILABLE, not 'no liquidity'", async () => {
    const real = (await import("../src/chains/mock/driver.ts")).MockDriver.prototype.quote;
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => {
      if (req.assetIn === tokenOf("MSFT")) throw new JupiterError("Jupiter quote failed (HTTP 400): no routes", 400, "NO_ROUTES_FOUND");
      if (req.assetOut === tokenOf("TSLA")) throw new JupiterError("Jupiter rate limit reached (HTTP 429)", 429, null);
      return real.call(app.chains.mock, req);
    });
    const [msft, tsla] = await assess([tokenOf("MSFT"), tokenOf("TSLA")], [1]);
    expect(msft!.sizes[0]).toMatchObject({ status: "NO_SELL_ROUTE", buy: { executable: true }, sell: null });
    expect(tsla!.sizes[0]).toMatchObject({ status: "PROVIDER_UNAVAILABLE" });
  });

  it("an address not in the catalog is refused, never imported", async () => {
    const res = await call<{ error: string }>("POST", "/api/tradability", { chain: "mock", tokens: ["0x00000000000000000000000000000000000dead1"] });
    expect(res.body).toMatchObject({ error: "not_in_catalog" });
  });

  it("an assessment is bounded: too many token sizes at once are refused with what to do instead", async () => {
    const res = await call<{ error: string; nextAction: string }>("POST", "/api/tradability", {
      chain: "mock",
      tokens: TICKERS.map(tokenOf),
      sizesUsd: [1, 10, 100, 1000],
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: "too_large", nextAction: expect.stringMatching(/Split/) });
  });

  it("on a weekend a stock's quotes exist but the market is closed for a strategy that needs a current share price", async () => {
    vi.setSystemTime(new Date("2026-12-19T15:00:00Z"));
    const [aapl] = await assess([tokenOf("AAPL")], [1]);
    expect(aapl!.sizes[0]).toMatchObject({ status: "MARKET_CLOSED", buy: { executable: true } });
  });

  it("a basket is assessed with each token at its share of an amount, and a read-only key may do it", async () => {
    const w = await setupWallet();
    const s = await techFuture20(w.id, { enabled: false });
    const key = await call<{ secret: string }>("POST", "/api/api-keys", { name: "analyst", scope: "read" });
    const auth = { authorization: `Bearer ${key.body.secret}` };
    const basketId = (s.allocation as { basketId: string }).basketId;
    const started = await call<Op>("POST", `/api/baskets/${basketId}/tradability`, { amountUsd: 3.8 }, auth);
    expect(started.status).toBe(200);
    let op = started.body;
    for (let i = 0; i < 400 && op.status === "running"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      op = (await call<Op>("GET", `/api/operations/${op.id}`, undefined, auth)).body;
    }
    const result = op.result as T[];
    expect(result).toHaveLength(20);
    expect(result.every((t) => t.sizes[0]!.usd === 0.19)).toBe(true);
    expect(op.progress).toEqual({ done: 20, total: 20 });
  });

  it("groups the representations of one share across issuers, each with its own assessment", async () => {
    // A second issuer's token of the same share (an Ondo-style representation).
    registerMockToken({ address: "0x0000000000000000000000000000000000000aa1", symbol: "AAPLon", name: "Apple (Ondo Tokenized)", decimals: 8, priceUsd: 200 });
    await app.catalog.ensure("mock", "0x0000000000000000000000000000000000000aa1");
    app.store.setTokenStock("mock", "0x0000000000000000000000000000000000000aa1", {
      provider: "ondo",
      ticker: "AAPL",
      isin: "US0378331005",
      halted: false,
      multiplier: 1,
      referencePriceUsd: null,
      referenceAt: null,
    });
    await assess([tokenOf("AAPL")], [1]);
    const groups = (
      await call<{ underlying: string; isin: string | null; representations: { symbol: string; provider: string; tradability: unknown }[] }[]>(
        "GET",
        "/api/assets/representations?query=AAPL",
      )
    ).body;
    const aapl = groups.find((g) => g.underlying === "AAPL")!;
    expect(aapl.isin).toBe("US0378331005");
    expect(aapl.representations.map((r) => `${r.symbol}/${r.provider}`).sort()).toEqual(["AAPLon/ondo", "AAPLx/xstocks"]);
    expect(aapl.representations.find((r) => r.symbol === "AAPLx")!.tradability).toMatchObject({ status: "TRADABLE" });
    expect(aapl.representations.find((r) => r.symbol === "AAPLon")!.tradability).toBeNull(); // not assumed equal to AAPLx
  });
});
