import {
  CASH,
  itemChain,
  type AssetMinimum,
  type AssetReadiness,
  type AssetReadinessState,
  type NeedsGas,
  type ReferenceCoverage,
  type StrategyReadiness,
} from "@diversify/shared";
import type { Store, StrategyRow } from "../db/store.ts";
import type { AssetHealth } from "./asset-health.ts";
import { laneBasket, laneKey } from "./lanes.ts";
import { readOwed } from "./owed.ts";
import { buyableAs } from "./representations.ts";
import { potAmount } from "./settlement.ts";
import type { BatchPlan, TokenMinimums } from "./scheduler.ts";
import { activeBasket } from "./allocator.ts";
import { planFeePct, pooledFees, representations } from "./execution-mode.ts";
import { stockBuyWindow } from "./pricing-policy.ts";

/**
 * Where each basket token of a strategy stands, from the same sources the engine acts on: the plan the scheduler would make now
 * (not forced: the schedule and the US session count), the tokens set aside (asset health), the reference prices kept, the owed
 * amounts and the token's latest buy. Nothing here quotes or writes; it explains what the next batch will do and why.
 */

const ACTIVE = ["pending", "quoted", "simulated", "signed", "submitted", "held"];

/** How a reason a token was set aside reads as a readiness state. */
function stateOfHold(code: string | null, errorClass: string | null): AssetReadinessState {
  if (errorClass === "infrastructure") return "infrastructure_error";
  switch (code) {
    case "no_route":
    case "not_tradable":
    case "quote_rejected":
      return "no_route";
    case "low_liquidity":
    case "price_impact":
      return "low_liquidity";
    case "no_reference_price":
    case "reference_diverged":
      return "no_reference_price";
    case "session_closed":
      return "awaiting_session";
    default:
      return "deferred";
  }
}

interface StoredReference {
  priceUsd: number;
  source: string;
  quoteTime: number | null;
  fetchedAt: number;
}

const usd = (v: number) => `$${v >= 0.1 ? v.toFixed(2) : v.toPrecision(2)}`;

/** Where a token's kept money stands against the smallest buy its strategy's mode plans, from the network fee as it is now. */
function minimumOf(token: string, m: TokenMinimums): AssetMinimum {
  const reservedUsd = m.reservedUsd.get(token) ?? 0;
  const venueUsd = m.venueUsd?.get(token) ?? null;
  const needUsd = m.economicUsd === null ? null : Math.max(m.economicUsd, venueUsd ?? 0);
  const missingUsd = needUsd === null ? null : Math.max(0, needUsd - reservedUsd);
  let reason: string | null;
  if (needUsd === null) reason = m.note ?? "the network fee can't be told right now";
  else if (missingUsd === 0 && reservedUsd > 0) reason = `${usd(reservedUsd)} is kept for it, enough for a buy of ${usd(needUsd)}`;
  else if (reservedUsd > 0) reason = `${usd(reservedUsd)} is kept for it; a buy needs ${usd(needUsd)}, ${usd(missingUsd ?? 0)} more`;
  else reason = `a buy of it needs ${usd(needUsd)} (${needUsd === venueUsd ? "its venue's smallest order" : "network fee within the strategy's limit"})`;
  return { technicalUsd: m.technicalUsd, economicUsd: needUsd, reservedUsd, missingUsd, reason };
}

export function strategyReadiness(
  store: Store,
  health: AssetHealth,
  s: StrategyRow,
  plan: BatchPlan | string,
  minimums: TokenMinimums | null = null,
  coverage: ReferenceCoverage | null = null,
): StrategyReadiness {
  const now = Date.now();
  let basketId: string | null = null;
  try {
    basketId = activeBasket(s.allocation, new Date(now)).basketId;
  } catch {
    basketId = null;
  }
  // A lane (a view of a strategy on one of its chains) lists its chain's items with the weights the basket gives them; the lane's own
  // split of them, scaled back to 100%, is what the batch and its minimum are worked out from.
  const basket = basketId ? store.getBasket(basketId) : null;
  const items = (basket ? (s.lane ? basket.items.filter((i) => itemChain(i, basket) === s.chain) : basket.items) : null) ?? [];
  const laneItems = (basketId ? laneBasket(store, s, basketId)?.items : null) ?? [];
  const owed = s.catchUpBps === 0 ? readOwed(store, laneKey(s)) : new Map<string, number>();
  const potReason = typeof plan === "string" ? plan : null;
  const planned = typeof plan === "string" ? null : plan;

  const open = (s.lane ? store.spendableCredits(s.id, s.walletId) : store.openCredits(s.id)).filter((c) => !c.simulated);
  const keptFor = (token: string) => {
    const byAsset = new Map<string, bigint>();
    for (const c of open) if (c.reservedFor === token) byAsset.set(c.asset, (byAsset.get(c.asset) ?? 0n) + BigInt(c.amount));
    return [...byAsset].map(([asset, amount]) => ({ asset, amount: amount.toString() }));
  };
  const isStock = (token: string) => token !== CASH && store.getToken(s.chain, token)?.assetClass === "stock";
  const hasStocks = items.some((i) => i.weightBps > 0 && isStock(i.token));
  const window = coverage && hasStocks ? stockBuyWindow(s.pricingPolicy, new Date(now), coverage) : null;
  const assets: AssetReadiness[] = items.map((item) => {
    const token = item.token;
    const known = token === CASH ? null : store.getToken(s.chain, token);
    const ref = token === CASH ? null : store.getKv<StoredReference>(`refprice:${s.chain}:${token}`);
    const reps = representations(item);
    const last = store.db
      .prepare(
        `SELECT id, status, error, updated_at FROM executions WHERE strategy_id = ? AND asset_out IN (${reps.map(() => "?").join(",")}) ORDER BY created_at DESC LIMIT 1`,
      )
      .get(s.id, ...reps) as { id: string; status: string; error: string | null; updated_at: string } | undefined;
    const base: Omit<AssetReadiness, "state" | "reason" | "plannedUsd" | "nextCheckAt"> = {
      token,
      symbol: token === CASH ? "cash" : (known?.symbol ?? null),
      weightBps: item.weightBps,
      rentNative: null,
      // Below zero it got more than its share; under a cent there is nothing to show.
      owedUsd: (owed.get(token) ?? 0) >= 0.01 ? owed.get(token)! : null, // read in the condition
      kept: keptFor(token),
      reference: ref
        ? {
            priceUsd: ref.priceUsd,
            source: ref.source,
            quoteTime: ref.quoteTime === null ? null : new Date(ref.quoteTime).toISOString(),
            fetchedAt: new Date(ref.fetchedAt).toISOString(),
          }
        : null,
      lastExecution: last ? { id: last.id, status: last.status, error: last.error, at: last.updated_at } : null,
      ...(minimums && token !== CASH ? { minimum: minimumOf(token, minimums) } : {}),
    };
    // Logical baskets: an item whose own token is set aside is bought as the first alternative that isn't.
    const blocked = token === CASH ? null : health.blockedFor(s.chain, token, s, now);
    const alternative = blocked
      ? buyableAs(store, s.chain, item)
          .slice(1)
          .find((a) => !health.blockedFor(s.chain, a, s, now))
      : undefined;
    const hold = alternative ? null : blocked;
    if (alternative) base.boughtAs = alternative;
    if (hold) {
      const code = hold.reasonCode ?? "unavailable";
      const limitPct =
        code === "premium" ? s.stockRules.maxPremiumPct : code === "last_close_premium" ? (s.stockRules.maxLastClosePremiumPct ?? null) : undefined;
      return {
        ...base,
        hold: {
          code,
          ...(hold.detail?.premiumPct !== undefined ? { premiumPct: hold.detail.premiumPct } : {}),
          ...(limitPct !== undefined ? { limitPct } : {}),
          ...(hold.detail?.minUsd !== undefined ? { minUsd: hold.detail.minUsd } : {}),
          ...(hold.detail?.limitHit ? { limitHit: hold.detail.limitHit } : {}),
        },
        // A buy the price check read as too small is asked again after its hold, with what is kept by then: accumulating, with that size.
        state: hold.detail?.minUsd !== undefined ? "accumulating" : stateOfHold(hold.reasonCode, hold.errorClass),
        reason: hold.reason,
        plannedUsd: null,
        nextCheckAt: new Date(hold.nextCheckAt).toISOString(),
      };
    }
    if (planned?.rentWaits.includes(token)) {
      return { ...base, state: "needs_native", reason: "the wallet needs coin for this token's account rent", plannedUsd: null, nextCheckAt: null };
    }
    const slice = planned?.small?.includes(token) ? planned.minimums?.get(token) : undefined;
    if (slice) {
      const have = slice.haveUsd + (minimums?.reservedUsd.get(token) ?? 0);
      const reason = `${usd(have)} of the ${usd(slice.needUsd)} its venue's smallest order needs: kept in the pot for it until then`;
      return { ...base, state: "accumulating", reason, plannedUsd: null, nextCheckAt: null };
    }
    if (planned?.small?.includes(token)) {
      return {
        ...base,
        state: "accumulating",
        reason: "its share is below the smallest buy worth its network fee: kept in the pot for it until what is kept is worth a buy",
        plannedUsd: null,
        nextCheckAt: null,
      };
    }
    const leg = planned?.legs.find((l) => l.token === token);
    if (leg && planned) {
      const usd = planned.totalUsd === null ? null : (leg.shareBps / 10_000) * planned.totalUsd;
      if (planned.waitForOpen?.tokens.has(token)) {
        return {
          ...base,
          state: "awaiting_session",
          reason: "a stock leg buys during the US session",
          plannedUsd: usd,
          nextCheckAt: planned.waitForOpen.at.toISOString(),
        };
      }
      // A stock bought now without a share price (ANY_TIME_DEX at night) says so: never "waiting for the session".
      const dex = window?.mode === "dex" && isStock(base.boughtAs ?? token);
      return {
        ...base,
        state: "ready",
        reason: dex ? "buys now at the DEX price: no current share price, so slippage, price impact and the aggregator check guard it" : null,
        plannedUsd: usd,
        nextCheckAt: null,
      };
    }
    if (potReason && /US market closed/.test(potReason)) {
      return { ...base, state: "awaiting_session", reason: potReason, plannedUsd: null, nextCheckAt: null };
    }
    return {
      ...base,
      state: "accumulating",
      reason: potReason ?? "waits for a later batch (the batch's token limit or the smallest leg the fees allow)",
      plannedUsd: null,
      nextCheckAt: null,
    };
  });

  // Money a conversion kept for a stock (engine/conversion.ts) is that stock's next buy: said where nothing else is.
  for (const a of assets) {
    const converted = open.find((c) => c.reservedFor === a.token && c.convertedFrom);
    if (a.token !== CASH) a.route = a.boughtAs ? "alternative" : converted ? "via_hub" : "direct";
    if (converted && a.reason === null && (a.state === "ready" || a.state === "accumulating")) {
      const hub = store.getToken(s.chain, converted.asset)?.symbol ?? "the hub asset";
      a.reason = `kept for it in ${hub} by a conversion (the market makers quote it against ${hub}); bought from that next`;
    }
  }

  // Funds: the open credits (real money) and what open buys of the strategy hold, per input asset.
  const funds = new Map<string, { available: bigint; reserved: bigint }>();
  const fund = (asset: string) => {
    const found = funds.get(asset);
    if (found) return found;
    const f = { available: 0n, reserved: 0n };
    funds.set(asset, f);
    return f;
  };
  for (const c of open) fund(c.asset).available += BigInt(c.amount);
  for (const e of store.executionsByStatus(ACTIVE as never)) {
    if (e.strategyId !== s.id || (e.kind !== "auto_buy" && e.kind !== "gas_topup") || e.params.simulated === true) continue;
    if (s.lane && e.chain !== s.chain) continue;
    fund(e.assetIn).reserved += potAmount(e);
  }
  return {
    strategyId: s.id,
    ...(coverage ? { stockWindow: window } : {}),
    potReason,
    funds: [...funds].map(([asset, f]) => ({ asset, available: f.available.toString(), reserved: f.reserved.toString() })),
    assets,
    groups: waitingGroups(assets),
    ...(minimums ? { basketMinimum: basketMinimum(s, s.lane ? laneItems : items, minimums) } : {}),
  };
}

/** See StrategyReadiness.basketMinimum. */
export function basketMinimum(
  s: Pick<StrategyRow, "percentBps" | "maxFeePct" | "executionMode" | "maxAssetsPerBuy" | "feePolicy" | "maxLegFeePct">,
  items: readonly { token: string; weightBps: number }[],
  m: Pick<TokenMinimums, "economicUsd" | "legFeeUsd" | "note">,
): NonNullable<StrategyReadiness["basketMinimum"]> {
  const weighted = items.filter((i) => i.weightBps > 0 && i.token !== CASH);
  const tokens = weighted.length;
  if (m.economicUsd === null || tokens === 0) return { batchUsd: null, depositUsd: null, tokens, note: m.note ?? "no token to buy" };
  // Every token's leg at least its smallest buy: the lightest weight sets the batch.
  const lightest = Math.min(...weighted.map((i) => i.weightBps)) / 10_000;
  let batchUsd = m.economicUsd / lightest;
  // A shared budget also has to pay every buy's fee within the batch limit.
  if (pooledFees(s) && m.legFeeUsd !== undefined) batchUsd = Math.max(batchUsd, (tokens * m.legFeeUsd) / (planFeePct(s) / 100));
  return { batchUsd, depositUsd: batchUsd / (s.percentBps / 10_000), tokens, note: null };
}

/** The same readiness on a wallet that can't pay a network fee: what a batch would plan now is refused, so nothing is ready. */
export function withoutFeeCoin(r: StrategyReadiness, short: NeedsGas | null): StrategyReadiness {
  if (!short) return r;
  const assets = r.assets.map((a) =>
    a.state === "ready" && a.token !== CASH ? { ...a, state: "needs_native" as const, reason: short.message, plannedUsd: null } : a,
  );
  return { ...r, needsGas: [short], assets, groups: waitingGroups(assets) };
}

/** The tokens that wait, grouped by why, in the order the states are declared (the most actionable last). */
export function waitingGroups(assets: StrategyReadiness["assets"]): StrategyReadiness["groups"] {
  const groups = new Map<StrategyReadiness["groups"][number]["state"], StrategyReadiness["groups"][number]>();
  for (const a of assets) {
    if (a.state === "ready") continue;
    const g = groups.get(a.state) ?? { state: a.state, count: 0, symbols: [], kept: false, nextCheckAt: null };
    g.count++;
    g.symbols.push(a.symbol ?? a.token);
    g.kept ||= a.kept.length > 0;
    if (a.nextCheckAt && (g.nextCheckAt === null || a.nextCheckAt < g.nextCheckAt)) g.nextCheckAt = a.nextCheckAt;
    groups.set(a.state, g);
  }
  return [...groups.values()];
}
