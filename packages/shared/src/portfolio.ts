import { z } from "zod";
import type { Token } from "./api.ts";
import { catalogAssets } from "./asset-rows.ts";
import { CASH, ChainKey, normalizeAsset } from "./chains.ts";
import { AssetKind, assetKindOf } from "./placement.ts";

/**
 * Everything ever bought, as a portfolio: what it cost, what it is worth, and how both moved day by day (docs/PORTFOLIO.md). Pure: the
 * server gathers the trades and prices (engine/portfolio.ts), this replays them. The panel sums `positions` itself, so every split
 * (strategy, kind, chain, asset) adds up to the same total.
 *
 * USD figures are for reporting only, so quantities are plain numbers here.
 */

export const PortfolioMode = z.enum(["live", "paper"]);
export type PortfolioMode = z.infer<typeof PortfolioMode>;
/** An asset's kind; `cash` is the share a strategy keeps in stablecoins. */
export const PortfolioKind = z.enum([...AssetKind.options, "cash"]);
export type PortfolioKind = z.infer<typeof PortfolioKind>;

export const PortfolioAsset = z.object({
  id: z.string(),
  kind: PortfolioKind,
  symbol: z.string(),
  name: z.string(),
  /** What was bought of it: one issuer's token on one chain each, the most valuable first. */
  tokens: z.array(z.object({ chain: ChainKey, address: z.string(), symbol: z.string() })),
  /** No price is known now: the value rests on the last one that was. */
  stale: z.boolean(),
  /** Some of it has no DEX price that can be trusted: valued by the share's price, the asset's, or quotes. */
  indirect: z.boolean().optional(),
  /** No daily prices for a token of it: the chart uses what its own buys paid. */
  estimated: z.boolean(),
});
export type PortfolioAsset = z.infer<typeof PortfolioAsset>;

/** What one strategy (null: bought by hand) bought of one token. */
export const PortfolioPosition = z.object({
  assetId: z.string(),
  strategyId: z.string().nullable(),
  chain: ChainKey,
  address: z.string(),
  quantity: z.number(),
  /** What the quantity still held cost. */
  costUsd: z.number(),
  valueUsd: z.number(),
  /** Everything ever paid for it, sold parts included. */
  boughtUsd: z.number(),
  /** Gained or lost on the part that was converted into something else. */
  realizedUsd: z.number(),
  feesUsd: z.number(),
  buys: z.number(),
  firstBuyAt: z.string(),
  lastBuyAt: z.string(),
});
export type PortfolioPosition = z.infer<typeof PortfolioPosition>;

/** The end of one UTC day. Profit is value minus invested. */
export const PortfolioPoint = z.object({
  day: z.string(),
  valueUsd: z.number(),
  /** Money put in minus money taken out by conversions: the cost of what is held less what sales gained. */
  investedUsd: z.number(),
  costUsd: z.number(),
  quantity: z.number(),
});
export type PortfolioPoint = z.infer<typeof PortfolioPoint>;

/** What the result of a period can be split by. */
export const PortfolioGroupBy = z.enum(["asset", "strategy", "kind", "chain"]);
export type PortfolioGroupBy = z.infer<typeof PortfolioGroupBy>;

/** What a period did to one group: its asset id, strategy id (BY_HAND), kind or chain. The groups' gains add up to the whole one. */
export const PortfolioGroupResult = z.object({
  key: z.string(),
  gainUsd: z.number(),
  addedUsd: z.number(),
  gainPct: z.number().nullable(),
});
export type PortfolioGroupResult = z.infer<typeof PortfolioGroupResult>;

export const Portfolio = z.object({
  generatedAt: z.string(),
  /** Real and test trades are never added up. */
  mode: PortfolioMode,
  buys: z.object({ live: z.number(), paper: z.number() }),
  /** Those that bought something. `removed`: no longer in the list of strategies, but what it bought still counts. */
  strategies: z.array(z.object({ id: z.string(), name: z.string(), archived: z.boolean(), removed: z.boolean().optional() })),
  assets: z.array(PortfolioAsset),
  positions: z.array(PortfolioPosition),
  /** One point a day from the first buy to today, oldest first. */
  series: z.array(PortfolioPoint),
  /** Buys left out: neither what they cost nor a price of that day is known. */
  skipped: z.number(),
  /** Only when asked for with `groupBy`: each group over the last `days` days. */
  groups: z.array(PortfolioGroupResult).optional(),
});
export type Portfolio = z.infer<typeof Portfolio>;

export const PortfolioBuy = z.object({
  at: z.string(),
  strategyId: z.string().nullable(),
  chain: ChainKey,
  usd: z.number(),
  quantity: z.number(),
  priceUsd: z.number(),
});
export type PortfolioBuy = z.infer<typeof PortfolioBuy>;
/** One asset over time: price is value / quantity, the average cost is cost / quantity. */
export const PortfolioAssetHistory = z.object({ assetId: z.string(), series: z.array(PortfolioPoint), buys: z.array(PortfolioBuy) });
export type PortfolioAssetHistory = z.infer<typeof PortfolioAssetHistory>;

/** Without a mode: real trades when there are any, else test ones. */
const PortfolioScope = z.object({ mode: PortfolioMode.optional(), strategyId: z.string().max(100).optional() });
/** `groupBy` adds `groups`, over the last `days` days (left out: from the first buy). */
export const PortfolioQuery = PortfolioScope.extend({
  groupBy: PortfolioGroupBy.optional(),
  days: z.coerce.number().int().min(1).max(3_660).optional(),
});
export const PortfolioAssetQuery = PortfolioScope.extend({ id: z.string().min(1).max(300) });

/** `strategyId` that means "bought by hand": those trades belong to no strategy. */
export const BY_HAND = "none";

// ---------- replay ----------

export interface PortfolioTrade {
  at: string;
  strategyId: string | null;
  walletId: string;
  chain: ChainKey;
  /** The token bought, or CASH. Null: turned into a stablecoin, so only the sold side counts. */
  address: string | null;
  quantity: number;
  /** What was paid. Null: not recorded, the price of that day stands in. */
  usd: number | null;
  feeUsd: number;
  /** What was given for it. It counts as a sale as far as this wallet had bought it. A stablecoin also comes out of the kept share. */
  sold: { address: string; quantity: number; stable?: boolean } | null;
}

export interface TokenPrices {
  now: number | null;
  /** `now` could not be renewed lately: the last one known, not today's. */
  old?: boolean;
  /** `now` is not the token's own DEX price but what an independent source says it is worth. */
  indirect?: boolean;
  /** Closing price by UTC day. */
  days: ReadonlyMap<string, number>;
  /** Pinned at $1: needs no history. */
  stable: boolean;
}

export type AssetIdentity = Pick<PortfolioAsset, "id" | "kind" | "symbol" | "name">;

export interface PortfolioInput {
  now: number;
  trades: readonly PortfolioTrade[];
  /** By tokenKey. */
  assets: ReadonlyMap<string, AssetIdentity>;
  symbols: ReadonlyMap<string, string>;
  prices: ReadonlyMap<string, TokenPrices>;
}

export interface PortfolioFilter {
  strategyId?: string | undefined;
  assetId?: string | undefined;
  /** Only what was bought from this moment on. Sales are still shared with what the wallet held from before. */
  since?: string | undefined;
}

const DAY_MS = 86_400_000;
export const utcDayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const addDays = (day: string, n: number): string => utcDayOf(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);
/** Whole days from `a` to `b`. */
export const daysBetween = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
/** The stablecoin share is one thing whatever chain it is on; a token is a chain and an address. */
export const tokenKey = (chain: ChainKey, address: string): string => (address === CASH ? CASH : `${chain}:${normalizeAsset(chain, address)}`);

const CASH_ASSET: AssetIdentity = { id: CASH, kind: "cash", symbol: "Cash", name: "Cash" };

/** Which asset each token is: the catalog's own grouping (every issuer and chain of a share, a coin on every chain), else the token itself. */
export function identifyAssets(tokens: readonly Token[]): Map<string, AssetIdentity> {
  const out = new Map<string, AssetIdentity>();
  for (const kind of AssetKind.options) {
    const own = tokens.filter((t) => assetKindOf(t) === kind);
    for (const a of catalogAssets(kind, own)) {
      for (const t of a.tokens) out.set(tokenKey(t.chain, t.address), { id: a.id, kind, symbol: a.ticker, name: a.name });
    }
    for (const t of own) {
      const key = tokenKey(t.chain, t.address);
      if (!out.has(key)) out.set(key, { id: `token:${key}`, kind, symbol: t.symbol, name: t.name });
    }
  }
  return out;
}

interface Lot extends PortfolioPosition {
  key: string;
  walletId: string;
  /** Bought before `PortfolioFilter.since`. */
  before: boolean;
}

const matches = (lot: Pick<Lot, "strategyId" | "assetId" | "before">, f: PortfolioFilter) =>
  !lot.before && (f.strategyId === undefined || (lot.strategyId ?? BY_HAND) === f.strategyId) && (f.assetId === undefined || lot.assetId === f.assetId);

/**
 * Replays the trades day by day. A sale takes its share of the average cost (the same method the average buy price uses). A day
 * without a price keeps the last one known: a closing price, or what a buy of that token paid.
 */
function replay(input: PortfolioInput, filter: PortfolioFilter, days: number | null = null) {
  const trades = [...input.trades].sort((a, b) => a.at.localeCompare(b.at));
  const lots = new Map<string, Lot>();
  const price = new Map<string, number>();
  const series: PortfolioPoint[] = [];
  const buys: PortfolioBuy[] = [];
  let skipped = 0;

  const priceOf = (key: string, day: string) => (key === CASH || input.prices.get(key)?.stable ? 1 : (input.prices.get(key)?.days.get(day) ?? price.get(key)));

  const sell = (t: PortfolioTrade, day: string) => {
    if (!t.sold || !(t.sold.quantity > 0)) return;
    const key = tokenKey(t.chain, t.sold.address);
    const from = [...lots.values()].filter((l) => (l.key === key || (t.sold?.stable && l.key === CASH)) && l.walletId === t.walletId && l.quantity > 0);
    const held = from.reduce((n, l) => n + l.quantity, 0);
    if (held <= 0) return;
    const share = Math.min(1, t.sold.quantity / held);
    const unit = t.sold.stable ? 1 : t.usd !== null ? t.usd / t.sold.quantity : priceOf(key, day);
    for (const l of from) {
      const before = l.quantity;
      const quantity = before * share;
      const cost = l.costUsd * share;
      l.realizedUsd += (unit === undefined ? cost : quantity * unit) - cost;
      l.quantity = share === 1 ? 0 : l.quantity - quantity;
      l.costUsd = share === 1 ? 0 : l.costUsd - cost;
      // Turned into dollars there is nothing bought to carry the fee.
      if (t.address === null) l.feesUsd += (t.feeUsd * before) / held;
    }
  };

  const buy = (t: PortfolioTrade, day: string) => {
    if (t.address === null) return;
    const before = filter.since !== undefined && t.at < filter.since;
    const key = tokenKey(t.chain, t.address);
    const known = priceOf(key, day);
    const usd = t.usd ?? (known === undefined ? null : known * t.quantity);
    const asset = key === CASH ? CASH_ASSET : input.assets.get(key);
    const assetId = asset?.id ?? `token:${key}`;
    if (usd === null || !(t.quantity > 0)) {
      if (matches({ strategyId: t.strategyId, assetId, before }, filter)) skipped++;
      return;
    }
    price.set(key, usd / t.quantity);
    const id = `${t.strategyId ?? BY_HAND}|${t.walletId}|${key}|${before}`;
    const lot: Lot = lots.get(id) ?? {
      key,
      before,
      walletId: t.walletId,
      assetId,
      strategyId: t.strategyId,
      chain: t.chain,
      address: t.address,
      quantity: 0,
      costUsd: 0,
      valueUsd: 0,
      boughtUsd: 0,
      realizedUsd: 0,
      feesUsd: 0,
      buys: 0,
      firstBuyAt: t.at,
      lastBuyAt: t.at,
    };
    lots.set(id, lot);
    lot.quantity += t.quantity;
    lot.costUsd += usd;
    lot.boughtUsd += usd;
    lot.feesUsd += t.feeUsd;
    lot.buys += 1;
    lot.lastBuyAt = t.at;
    if (matches(lot, filter)) buys.push({ at: t.at, strategyId: t.strategyId, chain: t.chain, usd, quantity: t.quantity, priceUsd: usd / t.quantity });
  };

  const today = utcDayOf(input.now);
  // Where each lot stood on the day a period of `days` starts from; a lot not here began later, from nothing.
  const start = new Map<Lot, Standing>();
  const startDay = days === null ? null : addDays(today, -days);
  let next = 0;
  for (let day = trades[0]?.at.slice(0, 10) ?? addDays(today, 1); day <= today; day = addDays(day, 1)) {
    for (let t = trades[next]; t && t.at.slice(0, 10) <= day; t = trades[++next]) {
      sell(t, day);
      buy(t, day);
    }
    const point: PortfolioPoint = { day, valueUsd: 0, investedUsd: 0, costUsd: 0, quantity: 0 };
    for (const lot of lots.values()) {
      const close = (day === today ? input.prices.get(lot.key)?.now : null) ?? priceOf(lot.key, day) ?? 0;
      price.set(lot.key, close);
      lot.valueUsd = lot.quantity * close;
      if (!matches(lot, filter)) continue;
      if (day === startDay) start.set(lot, { valueUsd: lot.valueUsd, investedUsd: lot.costUsd - lot.realizedUsd });
      point.valueUsd += lot.valueUsd;
      point.costUsd += lot.costUsd;
      point.investedUsd += lot.costUsd - lot.realizedUsd;
      point.quantity += lot.quantity;
    }
    // The days before the first matching buy say nothing.
    if (series.length > 0 || [...lots.values()].some((l) => matches(l, filter))) series.push(point);
  }
  return { lots: [...lots.values()].filter((l) => matches(l, filter)), series, buys, skipped, start };
}

/** The portfolio of the trades that pass the filter. Strategies, mode and counts are the caller's to add. */
export function buildPortfolio(
  input: PortfolioInput,
  filter: PortfolioFilter = {},
  split: { groupBy: PortfolioGroupBy; days: number | null } | null = null,
): Pick<Portfolio, "assets" | "positions" | "series" | "skipped" | "groups"> {
  const { lots, series, skipped, start } = replay(input, filter, split?.days);
  const merged = new Map<string, PortfolioPosition>();
  for (const { key, walletId: _, before: __, ...lot } of lots) {
    const id = `${lot.strategyId ?? BY_HAND}|${lot.chain}|${key}`;
    const had = merged.get(id);
    if (!had) {
      merged.set(id, { ...lot });
      continue;
    }
    for (const f of ["quantity", "costUsd", "valueUsd", "boughtUsd", "realizedUsd", "feesUsd", "buys"] as const) had[f] += lot[f];
    if (lot.firstBuyAt < had.firstBuyAt) had.firstBuyAt = lot.firstBuyAt;
    if (lot.lastBuyAt > had.lastBuyAt) had.lastBuyAt = lot.lastBuyAt;
  }
  const positions = [...merged.values()].sort((a, b) => b.valueUsd - a.valueUsd);
  const today = utcDayOf(input.now);
  const assets = new Map<string, PortfolioAsset>();
  for (const p of positions) {
    const key = tokenKey(p.chain, p.address);
    const symbol = input.symbols.get(key) ?? p.address.slice(0, 6);
    const identity = key === CASH ? CASH_ASSET : (input.assets.get(key) ?? { id: p.assetId, kind: "crypto" as const, symbol, name: symbol });
    const asset = assets.get(p.assetId) ?? { ...identity, tokens: [], stale: false, estimated: false };
    assets.set(p.assetId, asset);
    if (!asset.tokens.some((t) => tokenKey(t.chain, t.address) === key)) asset.tokens.push({ chain: p.chain, address: p.address, symbol });
    const prices = input.prices.get(key);
    if (key === CASH || prices?.stable) continue;
    // What is sold needs no price now; the days it was held still do.
    if (p.quantity > 0) {
      if (prices?.now == null || prices.old) asset.stale = true;
      else if (prices.indirect) asset.indirect = true;
    }
    // Fewer than half of the days since the first buy have a price of their own; a buy of today needs none yet.
    const since = p.firstBuyAt.slice(0, 10);
    const known = [...(prices?.days.keys() ?? [])].filter((day) => day >= since && day < today).length;
    if (known * 2 < daysBetween(since, today)) asset.estimated = true;
  }
  if (!split) return { assets: [...assets.values()], positions, series, skipped };
  const groups = new Map<string, { from: Standing; to: Standing }>();
  for (const lot of lots) {
    const key = groupKeyOf(split.groupBy, lot, assets.get(lot.assetId)?.kind);
    const g = groups.get(key) ?? { from: { valueUsd: 0, investedUsd: 0 }, to: { valueUsd: 0, investedUsd: 0 } };
    groups.set(key, g);
    const from = start.get(lot);
    g.from.valueUsd += from?.valueUsd ?? 0;
    g.from.investedUsd += from?.investedUsd ?? 0;
    g.to.valueUsd += lot.valueUsd;
    g.to.investedUsd += lot.costUsd - lot.realizedUsd;
  }
  return { assets: [...assets.values()], positions, series, skipped, groups: [...groups].map(([key, g]) => ({ key, ...between(g.from, g.to) })) };
}

/** The group a position belongs to, by the same keys as `Portfolio.groups`. */
export const groupKeyOf = (
  by: PortfolioGroupBy,
  p: Pick<PortfolioPosition, "assetId" | "strategyId" | "chain">,
  kind: PortfolioAsset["kind"] | undefined,
): string => (by === "asset" ? p.assetId : by === "strategy" ? (p.strategyId ?? BY_HAND) : by === "chain" ? p.chain : (kind ?? "crypto"));

export function assetHistory(input: PortfolioInput, assetId: string, strategyId?: string): PortfolioAssetHistory {
  const { series, buys } = replay(input, { assetId, strategyId });
  return { assetId, series, buys };
}

// ---------- sums ----------

export interface Rollup {
  costUsd: number;
  investedUsd: number;
  valueUsd: number;
  boughtUsd: number;
  realizedUsd: number;
  feesUsd: number;
  quantity: number;
  buys: number;
  /** Assets still held. */
  assets: number;
  pnlUsd: number;
  /** Of everything paid; null when nothing was. */
  pnlPct: number | null;
}

export function rollup(positions: readonly PortfolioPosition[]): Rollup {
  const sum = (f: "costUsd" | "valueUsd" | "boughtUsd" | "realizedUsd" | "feesUsd" | "quantity" | "buys") => positions.reduce((n, p) => n + p[f], 0);
  const [costUsd, valueUsd, boughtUsd, realizedUsd] = [sum("costUsd"), sum("valueUsd"), sum("boughtUsd"), sum("realizedUsd")];
  const pnlUsd = valueUsd - costUsd + realizedUsd;
  return {
    costUsd,
    investedUsd: costUsd - realizedUsd,
    valueUsd,
    boughtUsd,
    realizedUsd,
    feesUsd: sum("feesUsd"),
    quantity: sum("quantity"),
    buys: sum("buys"),
    assets: new Set(positions.filter((p) => p.quantity > 0).map((p) => p.assetId)).size,
    pnlUsd,
    pnlPct: boughtUsd > 0 ? (pnlUsd / boughtUsd) * 100 : null,
  };
}

/** One rollup per key, the most valuable first. `share`: percent of the value of all of them. */
export function rollupBy<K extends string>(
  positions: readonly PortfolioPosition[],
  keyOf: (p: PortfolioPosition) => K,
): (Rollup & { key: K; share: number })[] {
  const groups = new Map<K, PortfolioPosition[]>();
  for (const p of positions) groups.set(keyOf(p), [...(groups.get(keyOf(p)) ?? []), p]);
  const total = positions.reduce((n, p) => n + p.valueUsd, 0);
  return [...groups]
    .map(([key, own]) => ({ key, ...rollup(own) }))
    .map((r) => ({ ...r, share: total > 0 ? (r.valueUsd / total) * 100 : 0 }))
    .sort((a, b) => b.valueUsd - a.valueUsd || b.boughtUsd - a.boughtUsd);
}

export interface PeriodResult {
  /** What prices did: the change of profit, so money added in the period is not a gain. */
  gainUsd: number;
  addedUsd: number;
  /** The gain of the money that was at work: the value at the start plus what was added. */
  gainPct: number | null;
}

type Standing = Pick<PortfolioPoint, "valueUsd" | "investedUsd">;

/** What adding and taking away leaves of nothing. */
const noDust = (usd: number) => (Math.abs(usd) < 1e-9 ? 0 : usd);

function between(from: Standing, to: Standing): PeriodResult {
  const addedUsd = noDust(to.investedUsd - from.investedUsd);
  const gainUsd = noDust(to.valueUsd - from.valueUsd - addedUsd);
  const atWork = noDust(from.valueUsd + Math.max(0, addedUsd));
  return { gainUsd, addedUsd, gainPct: atWork > 0 ? (gainUsd / atWork) * 100 : null };
}

/** The last `days` days of a series; null: all of it. */
export function periodResult(series: readonly PortfolioPoint[], days: number | null): PeriodResult {
  const last = series.at(-1);
  const base = days === null ? undefined : series[series.length - 1 - days];
  if (!last) return { gainUsd: 0, addedUsd: 0, gainPct: null };
  return between(base ?? { valueUsd: 0, investedUsd: 0 }, last);
}

/** Under this many days a yearly rate is noise. */
export const YEARLY_FROM_DAYS = 180;

export const YearlyReturn = z.object({
  /** Money-weighted (XIRR): the yearly rate at which what was put in, each part from its own day, grows to what it is worth. */
  pct: z.number().nullable(),
  /** Why there is none. `no_single_rate`: more was taken out than put in on the way, or everything was lost. */
  missing: z.enum(["short_history", "no_single_rate"]).nullable(),
});
export type YearlyReturn = z.infer<typeof YearlyReturn>;

/** The yearly return of a series of consecutive days that starts with the first buy. */
export function yearlyReturn(series: readonly PortfolioPoint[]): YearlyReturn {
  const span = series.length - 1;
  if (span < YEARLY_FROM_DAYS) return { pct: null, missing: "short_history" };
  const flows = series.flatMap((p, i) => {
    const usd = p.investedUsd - (series[i - 1]?.investedUsd ?? 0);
    return usd === 0 ? [] : [{ years: (span - i) / 365, usd }];
  });
  const end = series[span]!.valueUsd;
  // In g = ln(1 + rate): from losing all but e^-12 a year to e^12 times a year.
  const off = (g: number) => flows.reduce((n, f) => n + f.usd * Math.exp(g * f.years), 0) - end;
  const brackets: [number, number][] = [];
  for (let g = -12; g < 12; g += 0.05) if (off(g) <= 0 !== off(g + 0.05) <= 0) brackets.push([g, g + 0.05]);
  if (brackets.length !== 1) return { pct: null, missing: "no_single_rate" };
  let [low, high] = brackets[0]!;
  const below = off(low) <= 0;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (off(mid) <= 0 === below) low = mid;
    else high = mid;
  }
  return { pct: Math.expm1((low + high) / 2) * 100, missing: null };
}

/** At most `points` days of a series, in order: always the last and the first, then the highest and the lowest value, the rest evenly spread. */
export function thinSeries<P extends { valueUsd: number }>(series: readonly P[], points: number): P[] {
  if (series.length <= points) return [...series];
  if (points <= 0) return [];
  const end = series.length - 1;
  let [top, bottom] = [0, 0];
  series.forEach((p, i) => {
    if (p.valueUsd > series[top]!.valueUsd) top = i;
    if (p.valueUsd < series[bottom]!.valueUsd) bottom = i;
  });
  const keep = new Set<number>();
  for (const i of [end, 0, top, bottom]) if (keep.size < points) keep.add(i);
  // The widest gap is halved until there are enough: even without disturbing the days that have to stay.
  while (keep.size < points) {
    const at = [...keep].sort((a, b) => a - b);
    let widest = 1;
    for (let i = 2; i < at.length; i++) if (at[i]! - at[i - 1]! > at[widest]! - at[widest - 1]!) widest = i;
    keep.add(Math.floor((at[widest]! + at[widest - 1]!) / 2));
  }
  return [...keep].sort((a, b) => a - b).map((i) => series[i]!);
}
