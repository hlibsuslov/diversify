import {
  Analytics,
  AnalyticsQuery,
  CASH,
  type ChainKey,
  ExecutionStatus,
  itemChain,
  normalizeAsset,
  toFloat,
  type PortfolioMode,
  type PriceBasis,
  rollup,
} from "@diversify/shared";
import { boughtSince, portfolioModes } from "../engine/portfolio.ts";
import type { App } from "../app.ts";
import { CONFIRMED_BUYS, NOT_CONVERSION, type StrategyRow } from "../db/store.ts";
import type { ZodApi } from "./request.ts";
import { basketKeepsCash, basketTokens } from "../engine/planner.ts";

const NOT_CONFIRMED = ExecutionStatus.options.filter((s) => s !== "confirmed").map((s) => `'${s}'`);

/**
 * What each day bought and paid: the confirmed buys from their own index, the few others by status. Together and in one order they go into
 * the same sums: added up apart, the last digits of a fee would depend on which half it was in.
 */
function boughtByDay(app: App, since: string, modeFilter: string): Analytics["daily"] {
  return app.store.db
    .prepare(
      `SELECT substr(created_at, 1, 10) day, SUM(bought) buys, COALESCE(SUM(CASE WHEN bought THEN usd_value END), 0) volumeUsd,
         COALESCE(SUM(fee_usd), 0) feesUsd, SUM(failed) failed
       FROM (
         SELECT kind, created_at, rowid AS n, usd_value, fee_usd, ${NOT_CONVERSION} AS bought, 0 AS failed
         FROM ${CONFIRMED_BUYS} AND created_at >= ?1 ${modeFilter}
         UNION ALL
         SELECT kind, created_at, rowid, usd_value, fee_usd, 0, status = 'failed'
         FROM executions INDEXED BY executions_status
         WHERE status IN (${NOT_CONFIRMED.join(",")}) AND kind IN ('auto_buy','manual_buy') AND created_at >= ?1 ${modeFilter}
         ORDER BY kind, created_at DESC, n
       ) GROUP BY day ORDER BY day`,
    )
    .all(since) as { day: string; buys: number; volumeUsd: number; feesUsd: number; failed: number }[];
}

type BoughtRow = {
  strategy_id: string;
  mode: string;
  chain: ChainKey;
  asset_out: string;
  actual_out: string | null;
  usd_value: number | null;
  fee_usd: number | null;
  cash: number;
};

/**
 * A strategy's rows are read from what was bought (the executions), never from the basket as it is today: a token that left the
 * basket keeps its row, and one that comes back continues it. `cash` marks the conversions of the "keep in stablecoins" share.
 * Newest first: a strategy's tokens are listed in the order they turn up here.
 */
function boughtRows(app: App, since: string, modeFilter: string): BoughtRow[] {
  return app.store.db
    .prepare(
      `SELECT strategy_id, mode, chain, asset_out, actual_out, usd_value, fee_usd, COALESCE(json_extract(params, '$.cash'), 0) AS cash
       FROM ${CONFIRMED_BUYS} AND kind = 'auto_buy' AND strategy_id IS NOT NULL AND ${NOT_CONVERSION} AND created_at >= ? ${modeFilter}
       ORDER BY created_at DESC, rowid`,
    )
    .all(since) as BoughtRow[];
}

/** Rows by key, keys and rows in the order they come: every strategy and every token would otherwise look through all of them again. */
function grouped(rows: readonly BoughtRow[], keyOf: (r: BoughtRow) => string): Map<string, BoughtRow[]> {
  const out = new Map<string, BoughtRow[]>();
  for (const r of rows) {
    const key = keyOf(r);
    const known = out.get(key);
    if (known) known.push(r);
    else out.set(key, [r]);
  }
  return out;
}

/** One strategy: what it bought token by token, worth what the portfolio says, beside the targets of the basket it buys now. */
async function breakdown(app: App, s: StrategyRow, mode: PortfolioMode, own: readonly BoughtRow[], since: string) {
  const mine = own.filter((r) => (r.mode === "live") === (mode === "live"));
  const active = app.scheduler.state(s).activeBasketId;
  const activeBasket = active ? app.store.getBasket(active) : null;
  // Targets are the CURRENT basket's weights; anything bought that is not in it has a target of 0. Without a basket there is nothing to compare with.
  // A token is a chain and an address (a basket may span chains): the same address on two chains is two positions.
  const keyOf = (chain: ChainKey, token: string) => `${chain}:${normalizeAsset(chain, token)}`;
  const targets = activeBasket ? new Map(activeBasket.items.map((i) => [keyOf(itemChain(i, activeBasket), i.token), i.weightBps])) : null;
  const listedOn = new Map<ChainKey, Set<string>>();
  const isListed = (chain: ChainKey, token: string) => {
    const known = listedOn.get(chain) ?? basketTokens(app.store, s, chain);
    listedOn.set(chain, known);
    return known.has(token);
  };
  const keepsCash = basketKeepsCash(app.store, s);
  const targetOf = (key: string) => (targets ? (targets.get(key) ?? 0) : null);

  // The stablecoin share is one bucket: what stayed in stablecoins plus what was converted into them. Its conversions are
  // left out of the token rows, or the same dollars would count twice.
  const keptUsd = app.store.cashKeptUsdSince(s.id, since, mode === "live");
  const cashUsd = keptUsd + mine.filter((r) => r.cash).reduce((sum, r) => sum + (r.usd_value ?? 0), 0);
  const bought = grouped(
    mine.filter((r) => !r.cash),
    (r) => keyOf(r.chain, r.asset_out),
  );
  const tokens = new Set([...bought.keys(), ...(targets?.keys() ?? [])]);
  for (const key of tokens) if (key.slice(key.indexOf(":") + 1) === CASH) tokens.delete(key);

  const holdings = await Promise.all(
    [...tokens].map(async (key) => {
      const chain = key.slice(0, key.indexOf(":")) as ChainKey;
      const token = key.slice(key.indexOf(":") + 1);
      const legs = bought.get(key) ?? [];
      const acquired = legs.reduce((sum, r) => sum + BigInt(r.actual_out ?? "0"), 0n);
      const meta = app.store.getToken(chain, token);
      // Asked for when it is due, then valued as the portfolio values it.
      await app.prices.priceUsd(chain, token).catch(() => null);
      const price = app.prices.storedPrice(chain, token);
      const valueUsd = meta && price ? toFloat(acquired, meta.decimals) * price.usd : null;
      return {
        chain: chain as ChainKey | undefined,
        token,
        symbol: meta?.symbol ?? null,
        decimals: meta?.decimals ?? null,
        acquired: acquired.toString(),
        investedUsd: legs.reduce((sum, r) => sum + (r.usd_value ?? 0), 0),
        valueUsd,
        priceBasis: (price ? (price.old ? "last" : price.basis) : null) as PriceBasis | null | undefined,
        weightBps: null as number | null,
        targetWeightBps: targetOf(key),
        inBasket: isListed(chain, token),
      };
    }),
  );
  if (cashUsd > 0 || targets?.has(keyOf(s.chain, CASH))) {
    holdings.push({
      chain: undefined,
      token: CASH,
      symbol: "Cash",
      decimals: null,
      acquired: "0",
      investedUsd: cashUsd,
      valueUsd: cashUsd,
      priceBasis: undefined,
      weightBps: null,
      targetWeightBps: targetOf(keyOf(s.chain, CASH)),
      inBasket: keepsCash,
    });
  }
  return { s, mode, buys: mine.length, feesUsd: mine.reduce((sum, r) => sum + (r.fee_usd ?? 0), 0), holdings };
}

type Breakdown = Awaited<ReturnType<typeof breakdown>>;
type Positions = ReturnType<typeof boughtSince>["positions"];

/**
 * A token's row counts what is left of it: a part converted by hand is not held any more. The kept stablecoins are one row,
 * whatever chain they are on. Says whether every row's worth is known.
 */
function countLeft(holdings: Breakdown["holdings"], own: Positions): boolean {
  let known = true;
  for (const h of holdings) {
    const held = own.filter((p) => (h.token === CASH ? p.address === CASH : p.chain === h.chain && normalizeAsset(p.chain, p.address) === h.token));
    if (held.length > 0) {
      const left = rollup(held);
      h.investedUsd = left.costUsd;
      if (left.quantity === 0) h.valueUsd = 0;
      else if (h.valueUsd !== null) h.valueUsd = left.valueUsd;
    }
    // Never priced, or bought at a cost nobody knows: the strategy's own value and profit are unknown, not a guess.
    if (h.valueUsd === null ? h.acquired !== "0" : held.length === 0 && h.acquired !== "0") known = false;
  }
  return known;
}

/** What a strategy's tokens cost and are worth now. */
function strategyTotals(b: Breakdown, positions: Positions): Analytics["strategies"][number] {
  const { s, mode, buys, feesUsd, holdings } = b;
  const own = positions.filter((p) => p.strategyId === s.id);
  const r = rollup(own);
  const known = countLeft(holdings, own);
  const priced = known ? holdings.reduce((sum, h) => sum + (h.valueUsd ?? 0), 0) : 0;
  if (priced > 0) for (const h of holdings) h.weightBps = h.valueUsd !== null ? Math.round((h.valueUsd / priced) * 10_000) : null;
  return {
    strategyId: s.id,
    name: s.name,
    ...(s.removedAt ? { removed: true } : {}),
    chain: s.chain,
    mode,
    buys,
    investedUsd: r.investedUsd,
    currentValueUsd: known ? r.valueUsd : null,
    pnlUsd: known && own.length > 0 ? r.pnlUsd : null,
    pnlPct: known ? r.pnlPct : null,
    feesUsd,
    holdings,
  };
}

export async function analytics(app: App, range: "7d" | "30d" | "90d" | "all", includePaper: boolean): Promise<Analytics> {
  const days = { "7d": 7, "30d": 30, "90d": 90, all: 36_500 }[range];
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const modeFilter = includePaper ? "" : "AND mode = 'live'";

  const daily = boughtByDay(app, since, modeFilter);

  // Real and test trades are never added up: each strategy counts in its own mode, the totals in the portfolio's.
  const modes = includePaper ? portfolioModes(app.store) : null;
  const totalsMode = modes?.usual ?? "live";
  const modeOfStrategy = (id: string): PortfolioMode => modes?.of.get(id) ?? totalsMode;

  const rows = grouped(boughtRows(app, since, modeFilter), (r) => r.strategy_id);

  const breakdowns = await Promise.all(app.store.strategyRecords().map((s) => breakdown(app, s, modeOfStrategy(s.id), rows.get(s.id) ?? [], since)));

  // Read after the prices above were asked for. What it cost, what it is worth and the profit come from the portfolio's model alone.
  const booked = new Map<PortfolioMode, ReturnType<typeof boughtSince>>();
  const bookedIn = (mode: PortfolioMode) => {
    const known = booked.get(mode) ?? boughtSince(app, mode, since);
    booked.set(mode, known);
    return known;
  };
  // A removed strategy is still here for what it bought.
  const strategies = breakdowns.map((b) => strategyTotals(b, bookedIn(b.mode).positions)).filter((s) => !s.removed || s.buys > 0 || s.investedUsd > 0);
  const everything = bookedIn(totalsMode);
  const total = rollup(everything.positions);
  const nothing = everything.positions.length === 0;
  const totalBuys = daily.reduce((sum, d) => sum + d.buys, 0);
  const totalFailed = daily.reduce((sum, d) => sum + d.failed, 0);
  return {
    range,
    includePaper,
    daily,
    strategies,
    totals: {
      mode: totalsMode,
      investedUsd: total.investedUsd,
      currentValueUsd: nothing ? null : total.valueUsd,
      pnlUsd: nothing ? null : total.pnlUsd,
      stale: everything.assets.filter((a) => a.stale).map((a) => a.symbol),
      skippedBuys: everything.skipped,
      feesUsd: daily.reduce((sum, d) => sum + d.feesUsd, 0),
      successRate: totalBuys + totalFailed > 0 ? totalBuys / (totalBuys + totalFailed) : null,
    },
  };
}

/** What was bought, day by day and strategy by strategy, and what it is worth. */
export function registerAnalyticsRoutes(r: ZodApi, app: App): void {
  r.get("/api/analytics", { schema: { querystring: AnalyticsQuery, response: { 200: Analytics } } }, async (req) =>
    analytics(app, req.query.range, req.query.includePaper),
  );
}
