import {
  type Portfolio,
  type PortfolioAsset,
  type PortfolioAssetHistory,
  type PortfolioKind,
  type PortfolioPoint,
  type PortfolioPosition,
  rollup,
  type Rollup,
} from "@diversify/shared";
import { formatUsd } from "@/lib/format";

export const RANGES = ["7", "30", "90", "365", "all"] as const;
export type Range = (typeof RANGES)[number];
export const rangeDays = (r: Range): number | null => (r === "all" ? null : Number(r));

/** The points of a range: its first one is the level it starts from. */
export function inRange<T extends PortfolioPoint>(series: readonly T[], range: Range): T[] {
  const days = rangeDays(range);
  return days === null ? [...series] : series.slice(-(days + 1));
}

/** "+$3.12", "−$0.40": the sign is written out, so colour is never the only cue. A figure that rounds to zero has none. */
export function signedUsd(value: number): string {
  const text = formatUsd(Math.abs(value));
  if (Math.abs(value) < 0.005) return text;
  return `${value > 0 ? "+" : "−"}${text}`;
}

export const toneOf = (value: number): string => (Math.abs(value) < 0.005 ? "text-muted-foreground" : value > 0 ? "text-success" : "text-danger");

export interface AssetRow extends Rollup {
  asset: PortfolioAsset;
  positions: PortfolioPosition[];
  /** Percent of the value of everything in the portfolio, whatever is filtered out of the list. */
  share: number;
  /** Per unit held; null once all of it was converted, and for the stablecoin share. */
  avgUsd: number | null;
  priceUsd: number | null;
}

export function assetRows(p: Pick<Portfolio, "assets" | "positions">): AssetRow[] {
  const total = p.positions.reduce((n, x) => n + x.valueUsd, 0);
  return p.assets.map((asset) => {
    const positions = p.positions.filter((x) => x.assetId === asset.id);
    const sum = rollup(positions);
    const perUnit = asset.kind !== "cash" && sum.quantity > 0;
    return {
      asset,
      positions,
      ...sum,
      share: total > 0 ? (sum.valueUsd / total) * 100 : 0,
      avgUsd: perUnit ? sum.costUsd / sum.quantity : null,
      priceUsd: perUnit ? sum.valueUsd / sum.quantity : null,
    };
  });
}

export const SORTS = ["value", "putIn", "profit", "profitPct"] as const;
export type SortKey = (typeof SORTS)[number];
export interface Sort {
  key: SortKey;
  desc: boolean;
}
const SORT_VALUE: Record<SortKey, (r: AssetRow) => number> = {
  value: (r) => r.valueUsd,
  putIn: (r) => r.investedUsd,
  profit: (r) => r.pnlUsd,
  profitPct: (r) => r.pnlPct ?? 0,
};

export function sortRows(rows: readonly AssetRow[], { key, desc }: Sort): AssetRow[] {
  const of = SORT_VALUE[key];
  return [...rows].sort((a, b) => (desc ? of(b) - of(a) : of(a) - of(b)) || a.asset.symbol.localeCompare(b.asset.symbol));
}

/** The kinds held, in a fixed order, so a filter never moves. */
export function kindsOf(assets: readonly PortfolioAsset[]): PortfolioKind[] {
  const order: PortfolioKind[] = ["crypto", "stock", "etf", "commodity", "cash"];
  return order.filter((k) => assets.some((a) => a.kind === k));
}

/** What added to the result and what took from it: up to `each` of both, the largest first. */
export function movers(rows: readonly AssetRow[], each = 4): AssetRow[] {
  const moved = rows.filter((r) => Math.abs(r.pnlUsd) >= 0.005).sort((a, b) => b.pnlUsd - a.pnlUsd);
  const up = moved.filter((r) => r.pnlUsd > 0).slice(0, each);
  const down = moved.filter((r) => r.pnlUsd < 0).slice(-each);
  return [...up, ...down];
}

export interface PricePoint {
  day: string;
  price: number | null;
  average: number | null;
  /** The average price of that day's buys. */
  paid: number | null;
  spent: number;
}

export function pricePoints(h: PortfolioAssetHistory): PricePoint[] {
  const byDay = new Map<string, { usd: number; quantity: number }>();
  for (const b of h.buys) {
    const day = b.at.slice(0, 10);
    const had = byDay.get(day) ?? { usd: 0, quantity: 0 };
    byDay.set(day, { usd: had.usd + b.usd, quantity: had.quantity + b.quantity });
  }
  return h.series.map((s) => {
    const bought = byDay.get(s.day);
    return {
      day: s.day,
      price: s.quantity > 0 ? s.valueUsd / s.quantity : null,
      average: s.quantity > 0 ? s.costUsd / s.quantity : null,
      paid: bought ? bought.usd / bought.quantity : null,
      spent: bought?.usd ?? 0,
    };
  });
}
