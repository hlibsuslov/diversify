import { AssetStatus, ProviderStatus, ReconciliationReport, RepairRequest, RepairResult, StrategyReadiness } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { strategyReadiness } from "../engine/asset-readiness.ts";
import { redactSecrets } from "../lib/redact.ts";
import { reconcile, repairOrphans } from "../engine/reconcile.ts";
import { HttpError, requireOwner, type ZodApi } from "./http.ts";

/**
 * Diagnostics: which tokens the engine has set aside and why, the reconciliation of every pot with its buys (and with the
 * wallets' balances on request), a dry run of returning orphaned money, and the state of the outside providers. Everything here
 * reads, except the repair, which only the owner's own session can run, with the confirmation phrase, on buys picked from a dry run.
 */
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
    return repairOrphans(app.store, app.bus, {
      dryRun: false,
      only: req.body.executionIds,
      ...(req.body.expiredVerified ? { expiredVerified: req.body.expiredVerified } : {}),
    });
  });

  r.get("/api/strategies/:id/readiness", { schema: { params: z.object({ id: z.string() }), response: { 200: StrategyReadiness } } }, async (req) => {
    const s = app.store.getStrategy(req.params.id);
    if (!s) throw new HttpError(404, "not_found", "Strategy not found");
    const plan = await app.scheduler.scheduledPlan(s).catch((err: unknown) => `Waiting: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
    const minimums = await app.scheduler.tokenMinimums(s).catch(() => null);
    return strategyReadiness(app.store, app.executor.health, s, plan, minimums, app.catalog.references.coverage());
  });

  r.get("/api/diagnostics/providers", { schema: { response: { 200: z.array(ProviderStatus) } } }, async () => app.providerStatus());
}
