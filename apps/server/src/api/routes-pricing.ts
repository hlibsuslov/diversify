import { CASH, itemChain, PricingPolicyApply, PricingPolicyApplyResult, StrategyInput, needsPremiumLimit, type ChainKey } from "@diversify/shared";
import type { App } from "../app.ts";
import type { StrategyRow } from "../db/store.ts";
import { REFERENCE_HOLDS } from "../engine/asset-health.ts";
import { representations } from "../engine/execution-mode.ts";
import { isClosed } from "../engine/lifecycle.ts";
import { configFingerprint } from "../engine/replan.ts";
import { keyReach } from "./key-reach.ts";
import { requireAdmin, type ZodApi } from "./request.ts";
import { replanAfterChange } from "./routes-replan.ts";

/**
 * The pricing policy across strategies:
 *
 *   POST /api/strategies/pricing-policy   { policy, strategyIds?, dryRun } (dryRun by default): which strategies a policy would
 *                                         change, and with dryRun false, set it on them (the admin scope, as an edit of one
 *                                         strategy's policy is: this is that edit, many at once). Each change replans the strategy's
 *                                         unsigned buys.
 */

const UNSIGNED = ["pending", "quoted", "held"] as const;

const basketIdsOf = (a: StrategyRow["allocation"]): string[] => (a.mode === "basket" ? [a.basketId] : a.basketIds);

/** Every token a strategy can buy: the items of all its baskets and their alternatives, per chain (a basket may span several). */
function strategyTokens(app: App, s: StrategyRow): Map<ChainKey, string[]> {
  const out = new Map<ChainKey, string[]>();
  for (const id of basketIdsOf(s.allocation)) {
    const basket = app.store.getBasket(id);
    if (!basket) continue;
    for (const item of basket.items) {
      if (item.token === CASH) continue;
      const chain = itemChain(item, basket);
      out.set(chain, [...(out.get(chain) ?? []), ...representations(item)]);
    }
  }
  return out;
}

function holdsStocks(app: App, s: StrategyRow): boolean {
  return [...strategyTokens(app, s)].some(([chain, tokens]) => tokens.some((t) => app.store.getToken(chain, t)?.assetClass === "stock"));
}

/**
 * After a strategy's pricing rules changed, its tokens set aside under the old rules are looked at again at once: holds for no share
 * price or a closed session (a policy change), for a premium (the premium limit), for a premium over the last close (that limit or
 * the policy). Returns how many were released; the scheduler is woken when any was.
 */
export function releaseStaleHolds(app: App, before: StrategyRow, after: StrategyRow): number {
  const codes = new Set<string>();
  if (before.pricingPolicy !== after.pricingPolicy) for (const c of [...REFERENCE_HOLDS, "last_close_premium"]) codes.add(c);
  if (before.stockRules.maxPremiumPct !== after.stockRules.maxPremiumPct) codes.add("premium");
  if ((before.stockRules.maxLastClosePremiumPct ?? null) !== (after.stockRules.maxLastClosePremiumPct ?? null)) codes.add("last_close_premium");
  if (codes.size === 0) return 0;
  const released: { chain: ChainKey; token: string }[] = [];
  for (const [chain, tokens] of strategyTokens(app, after)) {
    for (const token of app.executor.health.release(chain, tokens, codes)) released.push({ chain, token });
  }
  if (released.length > 0) {
    const names = released.map((r) => app.store.getToken(r.chain, r.token)?.symbol ?? r.token.slice(0, 6));
    app.bus.log("info", "strategies.pricing", `Strategy '${after.name}': ${names.join(", ")} looked at again after a change of its stock pricing rules`, {
      strategyId: after.id,
      tokens: released.map((r) => r.token),
      reasons: [...codes],
    });
    void app.scheduler.tick();
  }
  return released.length;
}

export function registerPricingRoutes(r: ZodApi, app: App): void {
  r.post("/api/strategies/pricing-policy", { schema: { body: PricingPolicyApply, response: { 200: PricingPolicyApplyResult } } }, async (req) => {
    const { policy, strategyIds, dryRun } = req.body;
    if (!dryRun) requireAdmin(req);
    const reach = keyReach(app, req);
    const wanted = strategyIds ? new Set(strategyIds) : null;
    const targets = app.store
      .listStrategies()
      .filter((s) => !isClosed(s) && (reach?.strategy(s.id) ?? true) && (wanted ? wanted.has(s.id) : holdsStocks(app, s)));
    const unsigned = app.store.executionsByStatus([...UNSIGNED]).filter((e) => e.kind === "auto_buy");
    const unsignedOf = (s: StrategyRow) => unsigned.filter((e) => e.strategyId === s.id).length;
    const rows = targets.map((s) => ({
      id: s.id,
      name: s.name,
      from: s.pricingPolicy,
      changes: s.pricingPolicy !== policy,
      hasStocks: holdsStocks(app, s),
      unsignedBuys: unsignedOf(s),
      needsPremiumLimit: needsPremiumLimit(policy) && s.stockRules.maxPremiumPct === null,
    }));
    if (dryRun) return { policy, applied: false, strategies: rows };
    for (const row of rows) {
      if (!row.changes || row.needsPremiumLimit) continue;
      const before = app.store.getStrategy(row.id);
      if (!before) continue;
      const fingerprint = configFingerprint(app.store, before);
      const after = app.store.saveStrategy(before.id, before.chain, StrategyInput.parse({ ...before, pricingPolicy: policy }));
      app.bus.log("info", "strategies", `Strategy '${after.name}' pricing policy ${before.pricingPolicy} → ${policy}`, {
        strategyId: after.id,
        by: req.principal?.kind ?? "unknown",
      });
      if (configFingerprint(app.store, after) !== fingerprint) replanAfterChange(app, after, "a change of its pricing policy");
      releaseStaleHolds(app, before, after);
    }
    return { policy, applied: true, strategies: rows };
  });
}
