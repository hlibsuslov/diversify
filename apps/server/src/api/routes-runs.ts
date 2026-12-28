import { coinText } from "../engine/coin-text.ts";
import { createHash, randomUUID } from "node:crypto";
import { isClosed } from "../engine/lifecycle.ts";
import { NATIVE, normalizeAsset, Preflight, Run, RunConfirmRequest, RunPrepareRequest, type Blocker, type RunBounds } from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.ts";
import type { CreditRow, ExecutionRow, RunRow, StrategyRow } from "../db/store.ts";
import { isRemoteLane, laneBasket, laneOfWallet, laneViews, triggerAssetsOn } from "../engine/lanes.ts";
import { batchBuys, type BatchPlan } from "../engine/scheduler.ts";
import { potAmount } from "../engine/settlement.ts";
import { redactSecrets } from "../lib/redact.ts";
import { assertRead, assertStillFree, auditKeyFunding, fundingSources, keyBuyer, keyBuyUsd, walletTurn } from "./funding.ts";
import { countKeyFunding, KeyBuyLimitError } from "../engine/key-buys.ts";
import { readinessOf } from "./routes-diagnostics.ts";
import { keyTransaction } from "./key-reach.ts";
import { HttpError, isOwner, requireAdmin, type ZodApi } from "./request.ts";
import { checkBuys } from "./buy-preview.ts";
import { batchCosts } from "../engine/costs.ts";
import { takeFromScanGap } from "../engine/scan-gaps.ts";

/**
 * One-time runs: one batch of a strategy's basket from money already on its wallet, without switching the strategy on.
 *
 *   GET  /api/strategies/:id/preflight   everything that decides whether a run can go (mode, switches, vault, chain, free balances,
 *                                         each token's readiness), with what to do about each blocker; ?walletId= reads it for
 *                                         the wallet of another lane of a strategy with a basket on several chains
 *   POST /api/runs                       prepare: the plan, quoted, with its bounds (amount, tokens, fees, mode, expiry) and a hash;
 *                                         walletId picks the lane it pays from (the strategy's own wallet when left out)
 *   POST /api/runs/:id/confirm           the owner's intent for exactly that plan (its hash), once; live mode must say so
 *   POST /api/runs/:id/execute           within the confirmed bounds only; a material change needs a new plan and confirmation
 *   GET  /api/runs/:id                   status and the report: each buy, its transaction, why one was skipped, what went back
 *
 * Inside a confirmed run nothing asks again: approvals, account creation and the transactions of each buy are the run's own steps
 * and never widen it. The engine's guards (fee limit, price impact, premium, slippage) still hold for every buy.
 */

const RUN_TTL_MS = 10 * 60_000;
const ACTIVE = new Set(["pending", "quoted", "simulated", "signed", "submitted", "held"]);
/** A run's network fees may come out this much over the estimate before it needs a new confirmation. */
const FEE_HEADROOM = 1.25;

const IdParam = z.object({ id: z.string().min(1) });

function modeOf(app: App): "paper" | "live" {
  return app.config.allowLive && app.store.getSettings().tradingMode === "live" ? "live" : "paper";
}

/**
 * The lane a run pays from: the strategy's own wallet (as a run always did), or the wallet of another of its lanes, planned as that
 * lane (its chain's tokens, its own fees and pot). A wallet that is no lane of the strategy is refused.
 */
function runLane(app: App, s: StrategyRow, walletId: string | undefined): StrategyRow {
  if (walletId === undefined || walletId === s.walletId) return s;
  const lane = laneOfWallet(app.store, s, walletId);
  if (!lane) {
    throw new HttpError(
      400,
      "not_a_lane_wallet",
      "This wallet is not one of the strategy's lanes: a run can only pay from the wallet of a chain the strategy buys on",
      "Pick a wallet from preflight.lanes, or leave walletId out for the strategy's own wallet.",
    );
  }
  return lane;
}

/** `lane` is the lane the run pays from: the strategy itself for its own wallet. */
async function preflight(app: App, s: StrategyRow, lane: StrategyRow = s): Promise<Preflight> {
  const w = app.store.getWallet(lane.walletId);
  if (!w) throw new HttpError(404, "not_found", "The strategy's wallet no longer exists");
  const settings = app.store.getSettings();
  const mode = modeOf(app);
  const signs = lane.chain === "mock" || mode === "live";
  const chain = app.chains.status().find((c) => c.key === lane.chain);
  const blockers: Blocker[] = [];
  if (settings.killSwitch) {
    blockers.push({
      code: "kill_switch",
      message: "The emergency stop is on: no buy starts",
      nextAction: "Ask the owner to turn the emergency stop off (panel or Telegram; no API key can), then preflight again.",
    });
  }
  if (signs && !app.vault.unlocked) {
    blockers.push({
      code: "vault_locked",
      message: "The vault is locked: the run's buys can't be signed",
      nextAction: "The owner unlocks the vault in the panel; preflight again afterwards.",
    });
  }
  if (isClosed(s)) blockers.push({ code: "strategy_closed", message: "The strategy is closed", nextAction: "Create a new strategy to run this basket." });
  if (!w.enabled) blockers.push({ code: "wallet_disabled", message: "The strategy's wallet is disabled", nextAction: "The owner enables the wallet." });
  let funding: Preflight["funding"] = [];
  try {
    funding = await fundingSources(app, lane);
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    blockers.push({
      code: err.code,
      message: err.message,
      nextAction: err.code === "watch_only" ? "Import the wallet's key in the panel, or use another strategy." : "Retry the preflight in a few seconds.",
    });
  }
  if (chain?.lastError && !chain.healthy) {
    blockers.push({
      code: "chain_unhealthy",
      message: `The ${chain.name} RPC is failing: ${redactSecrets(chain.lastError)}`,
      nextAction: "Check get_provider_status; retry when an endpoint answers.",
    });
  }
  const plan = await app.scheduler.scheduledPlan(lane).catch((err: unknown) => `Waiting: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
  // The books against the chain: what the pots of this wallet claim must be on it. Less means money left another way (or was
  // counted twice): no run should plan on it before the owner looks.
  const { reconcile } = await import("../engine/reconcile.ts");
  const books = await reconcile(app.store, app.chains).catch(() => null);
  for (const c of books?.wallets.filter((x) => x.walletId === w.id) ?? []) {
    if (c.shortfall !== null && c.shortfall !== "0") {
      blockers.push({
        code: "pot_exceeds_balance",
        message: `The pots on this wallet claim ${coinText(app.store, w.chain, c.asset, c.claimed)} but it holds ${coinText(app.store, w.chain, c.asset, c.balance ?? "0")}`,
        nextAction: "Run get_reconciliation and let the owner decide before spending; no run should plan on money that isn't there.",
      });
    }
  }
  const readiness = await readinessOf(app, s, lane === s ? plan : undefined);
  const noCoin = readiness.needsGas?.find((n) => n.walletId === w.id);
  if (noCoin) blockers.push({ code: "needs_gas", message: noCoin.message, nextAction: noCoin.nextAction });
  return {
    strategyId: s.id,
    chain: lane.chain,
    tradingMode: mode,
    signs,
    killSwitch: settings.killSwitch,
    vaultUnlocked: app.vault.unlocked,
    chainHealthy: chain?.healthy ?? false,
    chainError: chain?.lastError ? redactSecrets(chain.lastError) : null,
    wallet: { id: w.id, address: w.address },
    ...(app.store.lanesOf(s).length
      ? { lanes: app.store.lanesOf(s).map((l) => ({ chain: l.chain, walletId: l.walletId, address: app.store.getWallet(l.walletId)?.address ?? "" })) }
      : {}),
    funding,
    readiness,
    allocation: await allocationOf(app, lane, funding),
    blockers,
  };
}

/**
 * Buys the money pays for: as many smallest buys as fit and, for "auto", only those worth making (`worth`), or one token when it pays for
 * a smallest buy and none of those (ADR 0024). Null: the fee or the money isn't known.
 */
function buysWithin(forUsd: number | null, smallest: number | null, worth: number | null): number | null {
  if (!smallest || !forUsd) return null;
  const within = Math.max(0, Math.floor(forUsd / smallest));
  return worth && within ? Math.max(1, Math.floor(forUsd / worth)) : within;
}

const moreTokens = (worth: number | null): string =>
  worth
    ? `"auto" counts buys of $${worth.toFixed(4)} or more, the smallest worth making at this fee; the tokens left out go first in the next batches.`
    : "More money, or a higher fee limit, buys more tokens per batch.";

/**
 * How many of the basket's tokens one batch can buy, and what limits that: the strategy's maxAssetsPerBuy, or the fee limit for
 * the money at hand (the smallest buy is one buy's network fee over maxFeePct), or the basket itself. Advice, not a decision:
 * the setting is the owner's.
 */
async function allocationOf(app: App, s: StrategyRow, funding: Preflight["funding"]): Promise<NonNullable<Preflight["allocation"]>> {
  const { activeBasket } = await import("../engine/allocator.ts");
  const { buyFee, minBuyUsd } = await import("../engine/fees.ts");
  const { holdsSmallLegs, planFeePct, worthFeePct } = await import("../engine/execution-mode.ts");
  let items = 0;
  try {
    // A run is one lane's: the tokens of that lane's chain (the strategy's own, unless it pays from another lane's wallet).
    const view = s.lane ? s : (laneViews(app.store, s)[0] ?? s);
    items = laneBasket(app.store, view, activeBasket(s.allocation, new Date()).basketId)?.items.length ?? 0;
  } catch {
    items = 0;
  }
  const potUsd = (await app.scheduler.potUsd(s)) ?? 0;
  // On another lane's chain the strategy's trigger list means that chain's stablecoins.
  const triggers = isRemoteLane(s) ? triggerAssetsOn(s, s.chain) : s.triggerAssets;
  const paying = funding.filter((f) => (triggers.includes("*") ? f.asset !== NATIVE : triggers.includes(f.asset)));
  const forUsd = potUsd > 0 ? potUsd : paying.reduce((sum, f) => sum + (f.availableUsd ?? 0), 0) || null;
  const asset = paying[0]?.asset ?? triggers.find((t) => t !== "*") ?? NATIVE;
  const fee = await buyFee(app.chains.get(s.chain), s.feeLevel, asset, { vault: app.store.getWallet(s.walletId)?.keySource === "contract" }).catch(() => null);
  const feeUsd = fee === null ? null : await app.prices.valueUsd(s.chain, NATIVE, fee).catch(() => null);
  const feePct = planFeePct(s);
  const smallest = feeUsd === null ? null : minBuyUsd(feeUsd, feePct);
  const worth = s.maxAssetsPerBuy === "auto" && s.catchUpBps === 0 && feeUsd !== null ? minBuyUsd(feeUsd, worthFeePct(s, feeUsd)) : null;
  const byFees = buysWithin(forUsd, smallest, worth);
  const setting = typeof s.maxAssetsPerBuy === "number" ? s.maxAssetsPerBuy : items;
  const feasible = byFees === null ? null : Math.min(items, byFees);
  const limitedBy: NonNullable<Preflight["allocation"]>["limitedBy"] =
    feasible === null ? "unknown" : setting < Math.min(items, feasible) ? "setting" : feasible < items ? "fees" : "basket";
  const money = forUsd === null ? "the money at hand" : `$${forUsd.toFixed(2)}`;
  const note =
    limitedBy === "setting"
      ? `maxAssetsPerBuy ${setting} limits each batch to ${setting} of the basket's ${items} tokens; the fee limit would allow ${feasible} with ${money} (smallest buy $${smallest!.toFixed(4)}). "auto" buys as many as are worth making; otherwise the others go first in the next batches.`
      : limitedBy === "fees"
        ? `The fee limit (${feePct}%) allows ${feasible} of the basket's ${items} tokens with ${money}: the smallest buy is $${smallest!.toFixed(4)}. ${
            holdsSmallLegs(s)
              ? "The tokens whose share is below it are kept in the pot for them and bought once what is kept for each is worth a buy."
              : moreTokens(worth)
          }`
        : limitedBy === "basket"
          ? `One batch can buy all ${items} tokens of the basket with ${money}.`
          : "The fee of a buy, or the money at hand, can't be told right now.";
  return { basketTokens: items, maxAssetsPerBuy: s.maxAssetsPerBuy, smallestBuyUsd: smallest, forUsd, feasibleTokens: feasible, limitedBy, note };
}

/** Blockers no run can go ahead with (a failing RPC or an unreadable balance only fails a step later, with its own error). */
const FATAL = new Set(["kill_switch", "vault_locked", "wallet_disabled", "watch_only", "strategy_closed"]);

function hashPlan(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** `s` is the lane the run pays from (a view of the strategy), so the credit sits on that lane's wallet. */
function virtualCredit(runId: string, s: StrategyRow, asset: string, amount: bigint): CreditRow {
  return {
    id: `run:${runId}`,
    strategyId: s.id,
    walletId: s.walletId,
    depositId: null,
    asset,
    amount: amount.toString(),
    simulated: false,
    reservedFor: null,
    createdAt: new Date().toISOString(),
  };
}

interface StoredRunPlan {
  bounds: RunBounds;
  legs: Run["legs"];
  costs?: Run["costs"];
  feeEstimateUsd: number | null;
  preflight: Preflight;
  ownerForced: boolean;
  /** What the plan was made from: a change of either after the confirmation needs a new plan (the money would go elsewhere). */
  strategyUpdatedAt: string;
  basketItems: string;
}

function report(app: App, batchId: string): NonNullable<Run["report"]> {
  const legs = app.store.batchExecutions(batchId).filter((e) => e.kind === "auto_buy" || e.kind === "gas_topup");
  let spent = 0n;
  let returned = 0n;
  let inFlight = 0n;
  let feesUsd = 0;
  for (const e of legs) {
    if (e.status === "confirmed") spent += BigInt(e.amountIn);
    if (ACTIVE.has(e.status)) inFlight += potAmount(e);
    returned += BigInt(app.store.returnedCredit(e.id)?.amount ?? "0");
    feesUsd += e.feeUsd ?? 0;
  }
  return {
    done: legs.every((e) => !ACTIVE.has(e.status)),
    legs: legs.map((e: ExecutionRow) => ({
      executionId: e.id,
      token: e.assetOut,
      symbol: e.assetOut && e.assetOut !== NATIVE ? (app.store.getToken(e.chain, e.assetOut)?.symbol ?? null) : null,
      status: e.status,
      amountIn: e.amountIn,
      actualOut: e.actualOut,
      txHash: e.txHash,
      feeUsd: e.feeUsd,
      error: e.error === null ? null : redactSecrets(e.error),
    })),
    confirmed: legs.filter((e) => e.status === "confirmed").length,
    spent: spent.toString(),
    returnedToPot: returned.toString(),
    inFlight: inFlight.toString(),
    feesUsd,
  };
}

function runView(app: App, row: RunRow): Run {
  // Expiry is checked when a run is read: an unconfirmed or unexecuted plan older than its bounds is no longer valid.
  if ((row.status === "planned" || row.status === "confirmed") && row.expiresAt <= Date.now()) {
    app.store.transitionRun(row.id, [row.status], { status: "expired", error: "The plan expired before it was executed" });
    row = app.store.getRun(row.id)!;
  }
  const plan = row.plan as unknown as StoredRunPlan;
  let rep: Run["report"] = null;
  if (row.batchId) {
    rep = report(app, row.batchId);
    if (rep.done && row.status === "executing") {
      app.store.transitionRun(row.id, ["executing"], { status: "done" });
      row = app.store.getRun(row.id)!;
    }
  }
  return {
    id: row.id,
    strategyId: row.strategyId,
    status: row.status,
    planHash: row.planHash,
    bounds: plan.bounds,
    legs: plan.legs,
    costs: plan.costs ?? null,
    feeEstimateUsd: plan.feeEstimateUsd,
    preflight: plan.preflight,
    batchId: row.batchId,
    error: row.error,
    report: rep,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** What, if anything, makes a fresh plan different from the one confirmed: a new confirmation is needed then. */
function materialChange(bounds: RunBounds, plan: BatchPlan): string | null {
  const tokens = batchBuys(plan)
    .filter((b) => !b.kept)
    .map((b) => b.token);
  const extra = tokens.filter((t) => !bounds.tokens.includes(t));
  if (extra.length) return `the plan would now also buy ${extra.join(", ")}`;
  if (bounds.maxFeesUsd !== null && plan.feeEstimateUsd !== null && plan.feeEstimateUsd > bounds.maxFeesUsd) {
    return `network fees are now ~$${plan.feeEstimateUsd.toFixed(4)}, over the confirmed $${bounds.maxFeesUsd.toFixed(4)}`;
  }
  return null;
}

/** Whether each token still gets exactly the amount (and the buy or keep) the owner confirmed. */
function splitChange(confirmed: Run["legs"], plan: BatchPlan): string | null {
  const now = new Map<string, { amount: bigint; kept: boolean }>();
  for (const b of batchBuys(plan)) {
    const cur = now.get(b.token);
    now.set(b.token, { amount: (cur?.amount ?? 0n) + b.amount, kept: b.kept });
  }
  const was = new Map<string, { amount: bigint; kept: boolean }>();
  for (const l of confirmed) {
    const cur = was.get(l.token);
    was.set(l.token, { amount: (cur?.amount ?? 0n) + BigInt(l.amountIn), kept: l.action === "kept" });
  }
  for (const [token, w] of was) {
    const n = now.get(token);
    if (!n) return `${token} would no longer be bought or kept`;
    if (n.amount !== w.amount) return `${token} would now get a different amount than the one confirmed`;
    if (n.kept !== w.kept) return `${token} would now be ${n.kept ? "kept" : "bought"} instead of ${w.kept ? "kept" : "bought"}`;
  }
  for (const token of now.keys()) if (!was.has(token)) return `the plan would now also include ${token}`;
  return null;
}

export function registerRunRoutes(r: ZodApi, app: App): void {
  const strategyOr404 = (id: string): StrategyRow => {
    const s = app.store.getStrategy(id);
    if (!s) throw new HttpError(404, "not_found", "Strategy not found", "List strategies (list_strategies) for valid ids.");
    return s;
  };
  const runOr404 = (id: string): RunRow => {
    const row = app.store.getRun(id);
    if (!row) throw new HttpError(404, "not_found", "Run not found", "Prepare a run first (prepare_run).");
    return row;
  };
  const who = (req: FastifyRequest) => (req.principal?.kind === "apikey" ? "api-key" : "owner");

  // `walletId`: a lane's wallet of a strategy with lanes, to read what a run from that wallet would meet (default: the strategy's own).
  r.get(
    "/api/strategies/:id/preflight",
    { schema: { params: IdParam, querystring: z.object({ walletId: z.string().min(1).optional() }), response: { 200: Preflight } } },
    async (req) => {
      const s = strategyOr404(req.params.id);
      return preflight(app, s, runLane(app, s, req.query.walletId));
    },
  );

  r.post("/api/runs", { schema: { body: RunPrepareRequest, response: { 200: Run } } }, async (req) => {
    requireAdmin(req);
    const s = strategyOr404(req.body.strategyId);
    const lane = runLane(app, s, req.body.walletId);
    const check = await preflight(app, s, lane);
    const fatal = check.blockers.find((b) => FATAL.has(b.code));
    if (fatal) throw new HttpError(409, fatal.code, fatal.message, fatal.nextAction);
    const w = app.store.getWallet(lane.walletId)!;
    const asset = req.body.asset === NATIVE ? NATIVE : normalizeAsset(w.chain, req.body.asset);
    const unread = check.blockers.find((b) => b.code === "balances_unavailable");
    if (unread) throw new HttpError(503, unread.code, unread.message, unread.nextAction);
    const source = check.funding.find((f) => f.asset === asset);
    assertRead(source);
    if (!source || BigInt(source.available) === 0n) {
      throw new HttpError(
        409,
        "nothing_free",
        "Nothing of this asset is free on the wallet for this strategy",
        "Pick an asset from preflight.funding with something available.",
      );
    }
    const amount = req.body.amount === "max" ? BigInt(source.available) : BigInt(req.body.amount);
    if (amount <= 0n || amount > BigInt(source.available)) {
      throw new HttpError(
        400,
        "bad_amount",
        `The amount must be above 0 and at most ${source.available} (free on the wallet)`,
        'Use a smaller amount, or "max".',
      );
    }
    const id = randomUUID();
    const ownerForced = isOwner(req);
    const plan = await app.scheduler.planRun(lane, virtualCredit(id, lane, asset, amount), ownerForced);
    if (typeof plan === "string")
      throw new HttpError(
        409,
        "nothing_to_run",
        plan,
        "Read the reason: add money, wait for the tokens or the session it names, or change the strategy's limits.",
      );
    // Each buy quoted and run through the executor's own checks (buy-checks.ts): the plan says what the executor would do with it.
    const checked = await checkBuys(app, lane, w, plan);
    const legs: Run["legs"] = checked.map((b) => ({
      token: b.token,
      symbol: app.store.getToken(lane.chain, b.token)?.symbol ?? null,
      amountIn: b.amount.toString(),
      usdValue: b.usdValue,
      action: b.kept ? ("kept" as const) : ("buy" as const),
      reason: b.check.ok ? (b.quote?.warnings.length ? b.quote.warnings.join("; ") : null) : (b.check.reason ?? null),
      expectedOut: b.quote?.expectedOut ?? null,
      priceImpactBps: b.quote?.priceImpactBps ?? null,
      check: b.check,
    }));
    const costs = await batchCosts(
      app,
      lane,
      checked.filter((b) => !b.kept).map((b) => ({ assetIn: b.assetIn, token: b.token })),
    ).catch(() => null);
    const expiresAt = Date.now() + RUN_TTL_MS;
    const bounds: RunBounds = {
      asset,
      amount: amount.toString(),
      tokens: [...new Set(legs.filter((l) => l.action === "buy").map((l) => l.token))].sort(),
      maxFeesUsd: plan.feeEstimateUsd === null ? null : Math.ceil(plan.feeEstimateUsd * FEE_HEADROOM * 10_000 + 1) / 10_000,
      mode: check.tradingMode,
      expiresAt: new Date(expiresAt).toISOString(),
      // Only a run that pays from another lane's wallet says so: a run on the strategy's own wallet reads as it always did.
      ...(lane === s ? {} : { walletId: lane.walletId }),
    };
    const planHash = hashPlan({ id, strategyId: s.id, bounds, legs: legs.map((l) => [l.token, l.amountIn, l.action]) });
    const stored: StoredRunPlan = {
      bounds,
      legs,
      costs,
      feeEstimateUsd: plan.feeEstimateUsd,
      preflight: check,
      ownerForced,
      strategyUpdatedAt: s.updatedAt,
      basketItems: plan.basketItems,
    };
    app.store.insertRun({ id, strategyId: s.id, plan: stored, planHash, expiresAt, createdBy: who(req) });
    app.bus.log("info", "run.planned", `${s.name}: one-time run planned (${legs.filter((l) => l.action === "buy").length} buys)`, {
      runId: id,
      strategyId: s.id,
    });
    return runView(app, app.store.getRun(id)!);
  });

  r.post("/api/runs/:id/confirm", { schema: { params: IdParam, body: RunConfirmRequest, response: { 200: Run } } }, async (req) => {
    requireAdmin(req);
    const view = runView(app, runOr404(req.params.id));
    if (view.status === "confirmed") return view; // confirming twice changes nothing
    if (view.status !== "planned") throw new HttpError(409, `run_${view.status}`, `The run is ${view.status}`, "Prepare a new run (prepare_run).");
    if (req.body.planHash !== view.planHash) {
      throw new HttpError(409, "plan_mismatch", "The confirmation is for a different plan", "Show the owner this run's plan and confirm its planHash.");
    }
    if (view.bounds.mode === "live" && req.body.acknowledgeLive !== true) {
      throw new HttpError(
        409,
        "live_not_acknowledged",
        "This run moves real funds (live mode)",
        "Confirm again with acknowledgeLive: true once the owner agreed to a live run.",
      );
    }
    if (!app.store.transitionRun(view.id, ["planned"], { status: "confirmed", confirmedBy: who(req) })) {
      throw new HttpError(409, "run_changed", "The run changed while it was being confirmed", "Read it again (get_run_status).");
    }
    app.bus.log("info", "run.confirmed", `One-time run ${view.id} confirmed (${view.bounds.mode})`, { runId: view.id, strategyId: view.strategyId });
    return runView(app, app.store.getRun(view.id)!);
  });

  r.post("/api/runs/:id/execute", { schema: { params: IdParam, response: { 200: Run } } }, async (req) => {
    requireAdmin(req);
    const view = runView(app, runOr404(req.params.id));
    if (view.status === "executing" || view.status === "done") return view; // executing twice starts nothing new
    if (view.status !== "confirmed") {
      throw new HttpError(
        409,
        `run_${view.status}`,
        `The run is ${view.status}, not confirmed`,
        view.status === "planned" ? "Confirm it first (confirm_run)." : "Prepare a new run (prepare_run).",
      );
    }
    const s = strategyOr404(view.strategyId);
    const stored = app.store.getRun(view.id)!.plan as unknown as StoredRunPlan;
    const settings = app.store.getSettings();
    if (settings.killSwitch)
      throw new HttpError(409, "kill_switch", "The emergency stop is on", "Ask the owner to turn it off; the confirmation stays valid until it expires.");
    const supersede = (why: string): never => {
      app.store.transitionRun(view.id, ["confirmed"], { status: "superseded", error: why });
      throw new HttpError(
        409,
        "plan_changed",
        `The confirmed plan no longer holds: ${why}`,
        "Prepare a new run (prepare_run) and ask the owner to confirm it.",
      );
    };
    if (modeOf(app) !== view.bounds.mode) supersede(`trading mode is now ${modeOf(app)}, the run was confirmed for ${view.bounds.mode}`);
    // The lane the run was confirmed for; a wallet that has since stopped being one of the strategy's lanes ends the run.
    const lane =
      stored.bounds.walletId === undefined
        ? s
        : (laneOfWallet(app.store, s, stored.bounds.walletId) ?? supersede("the wallet is no longer one of the strategy's lanes"));
    if ((lane.chain === "mock" || view.bounds.mode === "live") && !app.vault.unlocked) {
      throw new HttpError(
        423,
        "vault_locked",
        "The vault is locked: the run's buys can't be signed",
        "The owner unlocks the vault; the confirmation stays valid until it expires.",
      );
    }
    const w = app.store.getWallet(lane.walletId)!;
    const amount = BigInt(view.bounds.amount);
    const batch = await walletTurn(w.id, async () => {
      // A second execute that waited for this turn behind the first finds the run started: nothing more to do, the same answer.
      if (app.store.getRun(view.id)?.status !== "confirmed") return null;
      // The wallet's free balance is read inside its turn, like a funding: what another request credited is already counted.
      const source = (await fundingSources(app, lane, view.bounds.asset)).find((f) => f.asset === view.bounds.asset);
      if (!source || BigInt(source.available) < amount) supersede(`only ${source?.available ?? "0"} of the asset is free on the wallet now`);
      const plan = await app.scheduler.planRun(lane, virtualCredit(view.id, lane, view.bounds.asset, amount), stored.ownerForced);
      if (typeof plan === "string") supersede(plan);
      const p = plan as BatchPlan;
      // The confirmation covers exactly this plan: the same strategy settings (slippage, impact, DEX, destination, weights), the same
      // basket, and the same amount for each token. Anything else is a different plan.
      if (s.updatedAt !== stored.strategyUpdatedAt) supersede("the strategy's settings changed since the confirmation");
      if (p.basketItems !== stored.basketItems) supersede("the basket changed since the confirmation");
      const changed = materialChange(view.bounds, p) ?? splitChange(stored.legs, p);
      if (changed) supersede(changed);
      // A basket edit or a pot change that lands while this plan was made rolls the whole commit back (nothing credited, the run
      // still confirmed): the caller is told to plan again rather than given a server error.
      const key = keyBuyer(app, req);
      const usd = key ? await keyBuyUsd(app, w.chain, view.bounds.asset, amount) : 0;
      const commit = () =>
        keyTransaction(app, req, () => {
          // Still confirmed (a second execute that got here first has moved it): then nothing is credited or planned twice.
          if (!app.store.transitionRun(view.id, ["confirmed"], { status: "executing" })) return null;
          assertStillFree(app, w, source!);
          const creditId = `run-${view.id}`;
          app.store.addCredit({
            id: creditId,
            strategyId: s.id,
            walletId: w.id,
            depositId: null,
            asset: view.bounds.asset,
            amount: amount.toString(),
            note: `One-time run ${view.id}`,
          });
          takeFromScanGap(app.store, w.id, view.bounds.asset, amount);
          // All of it, as a funding: what the run doesn't buy stays in the pot. Its buys are this money, so they don't count again.
          if (key) countKeyFunding(app.store, creditId, { keyId: key.keyId, mode: view.bounds.mode, usd });
          auditKeyFunding(app, req, s, { walletId: w.id, asset: view.bounds.asset, amount, runId: view.id });
          p.credits = app.store.openCredits(s.id).filter((c) => c.id === creditId);
          const committed = app.scheduler.commitRun(lane, p, view.id, stored.ownerForced, view.bounds.mode);
          app.store.transitionRun(view.id, ["executing"], { status: "executing", batchId: committed.batchId });
          return committed;
        });
      try {
        return commit();
      } catch (err) {
        if (err instanceof HttpError || err instanceof KeyBuyLimitError) throw err;
        return supersede(err instanceof Error ? err.message : String(err));
      }
    });
    if (batch) {
      app.bus.log("info", "run.executing", `${s.name}: one-time run ${view.id} started (${batch.ids.length} executions)`, {
        runId: view.id,
        batchId: batch.batchId,
      });
      void app.executor.tick();
    }
    return runView(app, app.store.getRun(view.id)!);
  });

  r.get("/api/runs/:id", { schema: { params: IdParam, response: { 200: Run } } }, async (req) => runView(app, runOr404(req.params.id)));

  r.get(
    "/api/runs",
    {
      schema: {
        querystring: z.object({ strategyId: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(20) }),
        response: { 200: z.array(Run) },
      },
    },
    async (req) => app.store.listRuns(req.query.strategyId ?? null, req.query.limit).map((row) => runView(app, row)),
  );
}
