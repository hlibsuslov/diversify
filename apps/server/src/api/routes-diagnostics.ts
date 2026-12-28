import {
  AssetStatus,
  BooksReport,
  cashBps,
  laneShares,
  ProviderStatus,
  ReconciliationReport,
  RepairRequest,
  RepairResult,
  StrategyReadiness,
} from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import type { StrategyRow } from "../db/store.ts";
import { strategyReadiness, waitingGroups, withoutFeeCoin } from "../engine/asset-readiness.ts";
import { missingFeeCoin } from "../engine/fee-coin.ts";
import { gasAdvice } from "../engine/gas-history.ts";
import { laneViews } from "../engine/lanes.ts";
import type { BatchPlan } from "../engine/scheduler.ts";
import { redactSecrets } from "../lib/redact.ts";
import { reconcile, repairOrphans } from "../engine/reconcile.ts";
import { dismissScanGap } from "../engine/scan-gaps.ts";
import { dismissUndelivered } from "../engine/undelivered.ts";
import { HttpError, requireOwner, type ZodApi } from "./request.ts";

/**
 * What each token of a strategy waits for. A strategy with lanes is read lane by lane (each on its own chain, with its own pot, fees
 * and split) and put together: the tokens of every lane, the money of every lane, and the deposit that makes every lane buy.
 * `primaryPlan` is the plan of the strategy's own chain's lane, when the caller has it already.
 */
export async function readinessOf(app: App, s: StrategyRow, primaryPlan?: BatchPlan | string): Promise<StrategyReadiness> {
  const read = await lanesReadiness(app, s, primaryPlan);
  const views = laneViews(app.store, s);
  const advice = gasAdvice(app.store, views.length ? views.map((v) => v.chain) : [s.chain], s.schedule.mode === "calendar");
  return advice.length ? { ...read, gasAdvice: advice } : read;
}

async function lanesReadiness(app: App, s: StrategyRow, primaryPlan?: BatchPlan | string): Promise<StrategyReadiness> {
  const coverage = app.catalog.references.coverage();
  const one = async (v: StrategyRow, plan?: BatchPlan | string) => {
    const read = strategyReadiness(
      app.store,
      app.executor.health,
      v,
      plan ?? (await app.scheduler.scheduledPlan(v).catch((err: unknown) => `Waiting: ${redactSecrets(err instanceof Error ? err.message : String(err))}`)),
      await app.scheduler.tokenMinimums(v).catch(() => null),
      coverage,
    );
    // A batch that could be planned still waits out the pause after a round that got nowhere.
    const potReason = read.potReason ?? app.scheduler.cooldown(v)?.reason ?? null;
    return withoutFeeCoin({ ...read, potReason }, await missingFeeCoin(app.store, app.chains, v));
  };
  const views = laneViews(app.store, s);
  if (views.length === 0) return one(s, primaryPlan);

  const parts: StrategyReadiness[] = [];
  for (const [i, v] of views.entries()) parts.push(await one(v, i === 0 ? primaryPlan : undefined));
  const [first] = parts;
  if (!first) return one(s, primaryPlan);
  // Each lane's part keeps its chain: the same asset string ("native") is another coin there.
  const funds = parts.flatMap((p, i) => p.funds.map((f) => ({ chain: views[i]!.chain, ...f })));
  const assets = parts.flatMap((p, i) => p.assets.map((a) => ({ ...a, chain: views[i]!.chain })));
  // A pot waits as a whole only when every lane waits.
  const reasons = parts.map((p, i) => (p.potReason === null ? null : i === 0 ? p.potReason : `${views[i]?.chain}: ${p.potReason}`));
  // A lane's batch is its share of a deposit: the deposit that makes every lane buy is the largest of them.
  const activeId = app.scheduler.state(s).activeBasketId;
  const active = activeId ? app.store.getBasket(activeId) : null;
  // With moves between chains off a lane's deposits are its own, less the stablecoin share (ADR 0011).
  const shares = !active ? [] : s.laneTransfers ? laneShares(active) : views.map((v) => ({ chain: v.chain, bps: 10_000 - cashBps(active) }));
  const minimums = parts.flatMap((p, i) => {
    const m = p.basketMinimum;
    const share = shares.find((x) => x.chain === views[i]?.chain)?.bps ?? 10_000;
    // A chain it only takes deposits on buys nothing, so it asks for no minimum.
    return m && m.tokens > 0 ? [{ ...m, depositUsd: m.depositUsd === null ? null : m.depositUsd / (share / 10_000) }] : [];
  });
  const known = minimums.every((m) => m.batchUsd !== null && m.depositUsd !== null);
  return {
    ...first,
    ...(parts.some((p) => p.needsGas) ? { needsGas: parts.flatMap((p) => p.needsGas ?? []) } : {}),
    strategyId: s.id,
    potReason: reasons.every((r) => r !== null) ? reasons.join("; ") : null,
    funds,
    assets,
    groups: waitingGroups(assets),
    ...(minimums.length
      ? {
          basketMinimum: {
            batchUsd: known ? Math.max(...minimums.map((m) => m.batchUsd ?? 0)) : null,
            depositUsd: known ? Math.max(...minimums.map((m) => m.depositUsd ?? 0)) : null,
            tokens: minimums.reduce((n, m) => n + m.tokens, 0),
            note: minimums.find((m) => m.note)?.note ?? null,
          },
        }
      : {}),
  };
}

/**
 * Diagnostics: which tokens the engine has set aside and why, the reconciliation of every pot with its buys (and with the
 * wallets' balances on request), a dry run of returning orphaned money, and the state of the outside providers. Everything here
 * reads, except the repair, which only the owner's own session can run, with the confirmation phrase, on buys picked from a dry run.
 */
const Ok = z.object({ ok: z.literal(true) });

export function registerDiagnosticsRoutes(r: ZodApi, app: App): void {
  r.get("/api/diagnostics/assets", { schema: { response: { 200: z.array(AssetStatus) } } }, async () =>
    app.store.listAssetStatus().map((s) => ({
      chain: s.chain,
      asset: s.asset,
      symbol: app.store.getToken(s.chain, s.asset)?.symbol ?? null,
      state: s.state === "unavailable" && s.nextCheckAt <= Date.now() ? ("available" as const) : s.state,
      reasonCode: s.reasonCode,
      reason: s.reason,
      errorClass: s.errorClass,
      failures: s.failures,
      nextCheckAt: s.state === "unavailable" && s.nextCheckAt > Date.now() ? new Date(s.nextCheckAt).toISOString() : null,
      lastFailureAt: s.lastFailureAt,
      lastSuccessAt: s.lastSuccessAt,
    })),
  );

  r.get("/api/diagnostics/books", { schema: { response: { 200: BooksReport } } }, async () => ({ ...app.books.last(), loops: app.loops() }));

  r.get(
    "/api/diagnostics/reconciliation",
    { schema: { querystring: z.object({ onchain: z.enum(["true", "false"]).optional() }), response: { 200: ReconciliationReport } } },
    async (req) => reconcile(app.store, req.query.onchain === "true" ? app.chains : undefined),
  );

  r.get(
    "/api/diagnostics/reconciliation/repair-plan",
    { schema: { querystring: z.object({ strategyId: z.string().optional() }), response: { 200: RepairResult } } },
    async (req) => repairOrphans(app.store, null, { dryRun: true, ...(req.query.strategyId ? { strategyId: req.query.strategyId } : {}) }),
  );

  r.post("/api/diagnostics/reconciliation/repair", { schema: { body: RepairRequest, response: { 200: RepairResult } } }, async (req) => {
    requireOwner(req, "returning money to the pots");
    const result = repairOrphans(app.store, app.bus, {
      dryRun: false,
      only: req.body.executionIds,
      ...(req.body.expiredVerified ? { expiredVerified: req.body.expiredVerified } : {}),
      ...(req.body.sentVerified ? { sentVerified: req.body.sentVerified } : {}),
    });
    // The report the panel shows is of before the repair: checked again now, so what was just settled is gone from it.
    await app.books.tick().catch(() => undefined);
    return result;
  });

  r.post("/api/diagnostics/scan-gaps/:id/dismiss", { schema: { params: z.object({ id: z.string() }), response: { 200: Ok } } }, async (req) => {
    requireOwner(req, "dismissing unread blocks");
    // Or a bought token that was not sent on: both are rows of the same list with nothing left to do.
    if (!dismissScanGap(app.store, req.params.id) && !dismissUndelivered(app.store, req.params.id))
      throw new HttpError(404, "not_found", "This is already settled, or more blocks were added to it. Look again.");
    await app.books.tick().catch(() => undefined);
    return { ok: true as const };
  });

  r.get("/api/strategies/:id/readiness", { schema: { params: z.object({ id: z.string() }), response: { 200: StrategyReadiness } } }, async (req) => {
    const s = app.store.getStrategy(req.params.id);
    if (!s) throw new HttpError(404, "not_found", "Strategy not found");
    return readinessOf(app, s);
  });

  r.get("/api/diagnostics/providers", { schema: { response: { 200: z.array(ProviderStatus) } } }, async () => app.providerStatus());
}
