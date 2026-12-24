import {
  CHAINS,
  NATIVE,
  ReplanRequest,
  ReplanResult,
  StrategyPlanState,
  type BlockingReason,
  type PlanNextAction,
  type StrategyPlanState as PlanStateT,
} from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import type { StrategyRow } from "../db/store.ts";
import { isRemoteLane, laneViews } from "../engine/lanes.ts";
import { lifecycleOf } from "../engine/lifecycle.ts";
import { stockWindow } from "../engine/pricing-policy.ts";
import { configVersion, isStaleBuy, replanStrategy, staleReservations } from "../engine/replan.ts";
import { potAmount } from "../engine/settlement.ts";
import { HttpError, requireAdmin, type ZodApi } from "./request.ts";

/**
 * A strategy's money and plans, and replanning it on its current configuration:
 *
 *   GET  /api/strategies/:id/plan-state   funds per asset (free, reserved, in unsigned buys, settling), stale plans, whether it
 *                                         can buy now, why not, and what to do (structured codes, not prose)
 *   POST /api/strategies/:id/replan       { dryRun } (default true): what earlier configurations left, and with dryRun false,
 *                                         retire it (engine/replan.ts). Never starts a buy.
 */

const UNSIGNED = ["pending", "quoted", "held"] as const;
const SETTLING = ["simulated", "signed", "submitted"] as const;

/** The scheduler's own waiting messages, as codes. */
function reasonOf(text: string): BlockingReason {
  if (/^The pot is empty/.test(text)) return "POT_EMPTY";
  if (/US market|market session|market closed/i.test(text)) return "MARKET_CLOSED";
  if (/^Next run/.test(text)) return "SCHEDULE";
  if (/^Accumulating/.test(text)) return "BELOW_MINIMUM";
  if (/fee/i.test(text)) return "FEES_TOO_HIGH";
  if (/kept for|can be bought right now|set aside/i.test(text)) return "TOKENS_SET_ASIDE";
  return "WAITING";
}

const ACTION: [BlockingReason, PlanNextAction][] = [
  ["STRATEGY_CLOSED", "NONE"],
  ["STALE_PLAN", "REPLAN"],
  ["KILL_SWITCH", "RESUME_TRADING"],
  ["VAULT_LOCKED", "UNLOCK_VAULT"],
  ["POT_EMPTY", "FUND_STRATEGY"],
  ["MARKET_CLOSED", "WAIT_FOR_MARKET"],
  ["SCHEDULE", "WAIT_FOR_SCHEDULE"],
  ["BELOW_MINIMUM", "WAIT_FOR_DEPOSITS"],
  ["STRATEGY_DISABLED", "ENABLE_STRATEGY"],
];

/** Recent answers per strategy: repeated reads (an agent polling, a read key looping) cost no new quotes or prices for 5 s. */
const STATE_TTL_MS = 5_000;
const recent = new Map<string, { at: number; key: string; state: Promise<PlanStateT> }>();

export function planState(app: App, s: StrategyRow): Promise<PlanStateT> {
  // Keyed on the strategy's row and its pot: any change (an edit, a deposit, a batch, a replan) is a new answer at once.
  const key = `${s.updatedAt}|${s.enabled}|${s.lifecycle}|${app.store
    .openCredits(s.id)
    .map((c) => `${c.id}:${c.reservedFor}:${c.reservedForLane}`)
    .join(",")}`;
  const hit = recent.get(s.id);
  if (hit && hit.key === key && Date.now() - hit.at < STATE_TTL_MS) return hit.state;
  const state = computeStrategyPlanState(app, s);
  recent.set(s.id, { at: Date.now(), key, state });
  if (recent.size > 500) recent.delete(recent.keys().next().value!);
  state.catch(() => recent.delete(s.id));
  return state;
}

/** The strategy's own chain's lane as it always was, and for a strategy with lanes each other chain's lane read on its own wallet. */
async function computeStrategyPlanState(app: App, s: StrategyRow): Promise<PlanStateT> {
  const own = await computePlanState(app, s);
  const remote = laneViews(app.store, s).filter(isRemoteLane);
  if (remote.length === 0) return own;
  const lanes: NonNullable<PlanStateT["lanes"]> = [];
  for (const v of remote) {
    const {
      funds,
      totalUsd,
      availableUsd,
      reservedUsd,
      pendingSettlementUsd,
      stalePlans,
      canExecuteNow,
      blockingReasons,
      waitingReason,
      nextCheckAt,
      nextAction,
    } = await computePlanState(app, v);
    lanes.push({
      chain: v.chain,
      walletId: v.walletId,
      funds,
      totalUsd,
      availableUsd,
      reservedUsd,
      pendingSettlementUsd,
      stalePlans,
      canExecuteNow,
      blockingReasons,
      waitingReason,
      nextCheckAt,
      nextAction,
    });
  }
  return { ...own, lanes };
}

/** One lane of a strategy: a stored strategy is read as its own chain's lane, a lane view as the lane it is. */
async function computePlanState(app: App, s: StrategyRow): Promise<PlanStateT> {
  const { version, fingerprint } = configVersion(app.store, s, { peek: true });
  // A strategy with lanes is read as its own chain's lane here (its pot there, its buys there); the panel shows the others per lane.
  const laned = app.store.lanesOf(s).length > 0;
  const open = (laned ? app.store.spendableCredits(s.id, s.walletId) : app.store.openCredits(s.id)).filter((c) => !c.simulated);
  const stale = new Set(staleReservations(app.store, s, open).map((c) => c.id));
  const rows = app.store
    .executionsByStatus([...UNSIGNED, ...SETTLING])
    .filter(
      (e) => e.strategyId === s.id && (e.kind === "auto_buy" || e.kind === "gas_topup") && e.params.simulated !== true && (!laned || e.chain === s.chain),
    );
  const staleBuys = rows.filter((e) => (UNSIGNED as readonly string[]).includes(e.status) && isStaleBuy(app.store, s, e, fingerprint));

  type Acc = { total: bigint; available: bigint; reserved: bigint; staleReserved: bigint; unsigned: bigint; settling: bigint };
  const acc = new Map<string, Acc>();
  const of = (asset: string) => {
    const found = acc.get(asset);
    if (found) return found;
    const a: Acc = { total: 0n, available: 0n, reserved: 0n, staleReserved: 0n, unsigned: 0n, settling: 0n };
    acc.set(asset, a);
    return a;
  };
  for (const c of open) {
    const a = of(c.asset);
    const amount = BigInt(c.amount);
    a.total += amount;
    if (c.reservedFor !== null && !stale.has(c.id)) a.reserved += amount;
    else a.available += amount;
    if (stale.has(c.id)) a.staleReserved += amount;
  }
  for (const e of rows) {
    const a = of(e.assetIn);
    if ((UNSIGNED as readonly string[]).includes(e.status)) a.unsigned += potAmount(e);
    else a.settling += potAmount(e);
  }

  const usd = async (pick: (a: Acc) => bigint): Promise<number | null> => {
    let sum = 0;
    for (const [asset, a] of acc) {
      const amount = pick(a);
      if (amount === 0n) continue;
      const v = await app.prices.valueUsd(s.chain, asset, amount).catch(() => null);
      if (v === null) return null;
      sum += v;
    }
    return Math.round(sum * 100) / 100;
  };

  const lifecycle = lifecycleOf(app.store, s);
  const closed = lifecycle === "closing" || lifecycle === "settlement_pending" || lifecycle === "archived";
  const settings = app.store.getSettings();
  const wallet = app.store.getWallet(s.walletId);
  const reasons: BlockingReason[] = [];
  if (closed) reasons.push("STRATEGY_CLOSED");
  if (staleBuys.length + stale.size > 0) reasons.push("STALE_PLAN");
  if (settings.killSwitch) reasons.push("KILL_SWITCH");
  if (settings.tradingMode === "live" && wallet?.secret && !app.vault.unlocked) reasons.push("VAULT_LOCKED");
  if (!s.enabled && !closed) reasons.push("STRATEGY_DISABLED");
  // What the scheduler would do on its own now, on the current configuration, whether the strategy is on or off.
  const scheduled = closed ? null : await app.scheduler.scheduledPlan(s).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
  let waitingReason: string | null = null;
  let nextCheckAt: string | null = null;
  if (typeof scheduled === "string") {
    waitingReason = scheduled;
    reasons.push(reasonOf(scheduled));
  } else if (scheduled?.waitForOpen) {
    reasons.push("MARKET_CLOSED");
    waitingReason = `Stock buys wait for the US market session (${scheduled.waitForOpen.tokens.size} token(s))`;
  }
  if (reasons.includes("MARKET_CLOSED"))
    nextCheckAt =
      (scheduled && typeof scheduled !== "string" && scheduled.waitForOpen?.at.toISOString()) ||
      stockWindow(s.pricingPolicy, new Date(), { extendedSource: app.catalog.references.hasExtendedSource() }).nextCheckAt?.toISOString() ||
      null;
  else if (reasons.includes("SCHEDULE")) nextCheckAt = app.scheduler.state(s).nextRunAt;

  const unique = [...new Set(reasons)];
  const blocking = unique.filter((r) => r !== "STALE_PLAN" && !(r === "MARKET_CLOSED" && scheduled && typeof scheduled !== "string"));
  const canExecuteNow = !closed && blocking.length === 0 && scheduled !== null && typeof scheduled !== "string";
  const nextAction = ACTION.find(([r]) => unique.includes(r))?.[1] ?? (canExecuteNow ? "NONE" : "WAIT");
  const symbol = (asset: string) => (asset === NATIVE ? CHAINS[s.chain].nativeSymbol : (app.store.getToken(s.chain, asset)?.symbol ?? null));
  const decimals = (asset: string) => (asset === NATIVE ? CHAINS[s.chain].nativeDecimals : (app.store.getToken(s.chain, asset)?.decimals ?? null));
  return {
    strategyId: s.id,
    checkedAt: new Date().toISOString(),
    configurationVersion: version,
    configFingerprint: fingerprint,
    lifecycle,
    enabled: s.enabled,
    funds: [...acc].map(([asset, a]) => ({
      asset,
      symbol: symbol(asset),
      decimals: decimals(asset),
      total: a.total.toString(),
      available: a.available.toString(),
      reserved: a.reserved.toString(),
      staleReserved: a.staleReserved.toString(),
      unsignedBuys: a.unsigned.toString(),
      pendingSettlement: a.settling.toString(),
    })),
    totalUsd: await usd((a) => a.total),
    availableUsd: await usd((a) => a.available),
    reservedUsd: await usd((a) => a.reserved),
    pendingSettlementUsd: await usd((a) => a.settling),
    stalePlans: staleBuys.length + stale.size,
    requiresReplanning: staleBuys.length + stale.size > 0,
    canExecuteNow,
    blockingReasons: unique,
    waitingReason,
    nextCheckAt,
    nextAction,
  };
}

/** Retires what earlier configurations left, if anything, and says so in the log. Used after every change of configuration. */
export function replanAfterChange(app: App, s: StrategyRow, why: string): ReturnType<typeof replanStrategy> {
  const report = replanStrategy(app.store, s, { dryRun: false });
  app.scheduler.forget(s.id);
  const n = report.staleBuys.length + report.staleReservations.length;
  if (n > 0) {
    app.bus.log(
      "info",
      "strategies.replan",
      `Strategy '${s.name}' replanned after ${why}: ${report.staleBuys.length} unsigned buy(s) cancelled and ${report.staleReservations.length} reservation(s) released; the pot is split by the current configuration from the next batch`,
      { strategyId: s.id, version: report.configurationVersion, cancelled: report.staleBuys.map((b) => b.executionId) },
    );
  }
  return report;
}

export function registerReplanRoutes(r: ZodApi, app: App): void {
  const IdParam = z.object({ id: z.string() });
  const strategyOr404 = (id: string) => {
    const s = app.store.getStrategy(id);
    if (!s) throw new HttpError(404, "not_found", "Strategy not found", "List strategies (list_strategies) for valid ids.");
    return s;
  };

  r.get("/api/strategies/:id/plan-state", { schema: { params: IdParam, response: { 200: StrategyPlanState } } }, async (req) =>
    planState(app, strategyOr404(req.params.id)),
  );

  r.post("/api/strategies/:id/replan", { schema: { params: IdParam, body: ReplanRequest, response: { 200: ReplanResult } } }, async (req) => {
    const s = strategyOr404(req.params.id);
    if (!req.body.dryRun) requireAdmin(req);
    const report = req.body.dryRun ? replanStrategy(app.store, s, { dryRun: true }) : replanAfterChange(app, s, "a request");
    return { ...report, state: await planState(app, app.store.getStrategy(s.id)!) };
  });
}
