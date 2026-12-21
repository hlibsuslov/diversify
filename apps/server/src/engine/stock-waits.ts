import { CASH, type ReferenceCoverage, type StockWait } from "@diversify/shared";
import type { Store, StrategyRow } from "../db/store.ts";
import { activeBasket } from "./allocator.ts";
import { laneBasket } from "./lanes.ts";
import type { AssetHealth } from "./asset-health.ts";
import { stockBuyWindow } from "./pricing-policy.ts";

/**
 * Why a strategy's stock tokens wait right now, one entry per waiting token: a hold that applies to this strategy (a premium over
 * its limit, no share price, a buy too small for the price check), or else its policy waiting for a session. Reads the store and
 * the calendar only (no quotes), so a strategy list can carry it.
 */
export function stockWaits(store: Store, health: AssetHealth | null, s: StrategyRow, coverage: ReferenceCoverage, now = new Date()): StockWait[] {
  let basketId: string | null;
  try {
    basketId = activeBasket(s.allocation, now).basketId;
  } catch {
    return [];
  }
  const items = (basketId ? laneBasket(store, s, basketId)?.items : null) ?? [];
  const stocks = items.filter((i) => i.token !== CASH && i.weightBps > 0 && store.getToken(s.chain, i.token)?.assetClass === "stock");
  if (stocks.length === 0) return [];
  const window = stockBuyWindow(s.pricingPolicy, now, coverage);
  const out: StockWait[] = [];
  for (const item of stocks) {
    const symbol = store.getToken(s.chain, item.token)?.symbol ?? null;
    const hold = health?.blockedFor(s.chain, item.token, s, now.getTime()) ?? null;
    if (hold) {
      const code = hold.reasonCode ?? "unavailable";
      const limitPct =
        code === "premium" ? s.stockRules.maxPremiumPct : code === "last_close_premium" ? (s.stockRules.maxLastClosePremiumPct ?? null) : undefined;
      out.push({
        token: item.token,
        symbol,
        code,
        reason: hold.reason,
        nextCheckAt: new Date(hold.nextCheckAt).toISOString(),
        ...(hold.detail?.premiumPct !== undefined ? { premiumPct: hold.detail.premiumPct } : {}),
        ...(limitPct !== undefined ? { limitPct } : {}),
        ...(hold.detail?.minUsd !== undefined ? { minUsd: hold.detail.minUsd } : {}),
        ...(hold.detail?.limitHit ? { limitHit: hold.detail.limitHit } : {}),
      });
      continue;
    }
    if (window.mode === "waits") out.push({ token: item.token, symbol, code: "session", reason: window.note, nextCheckAt: window.nextAt });
  }
  return out;
}
