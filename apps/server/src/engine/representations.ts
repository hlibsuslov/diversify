import { TokenQuery, normalizeAsset } from "@diversify/shared";
import type { Store } from "../db/store.ts";
import { lastTradability } from "./tradability.ts";

export interface Representation {
  chain: string;
  address: string;
  symbol: string;
  provider: string;
  multiplier: number | null;
  halted: boolean;
  liquidityUsd: number | null;
  tradability: { status: string; maxTradableUsd: number | null; checkedAt: string } | null;
}

export interface RepresentationGroup {
  underlying: string;
  isin: string | null;
  representations: Representation[];
}

/**
 * Tokens of one underlying share are grouped by its ticker (and ISIN where the issuer gives it): never treated as one asset, each
 * keeps its issuer, chain, multiplier and its own last assessment.
 */
export function representationsOf(store: Store, query: string): RepresentationGroup[] {
  const q = query.trim().toUpperCase();
  const page = store.queryTokens(TokenQuery.parse({ q: query, assetClass: "stock", limit: 200, relevance: true }));
  const groups = new Map<string, RepresentationGroup>();
  for (const t of page.items) {
    const stock = t.stock;
    if (!stock) continue;
    const ticker = stock.ticker.toUpperCase();
    if (q.length <= 6 && ticker !== q && !t.name.toUpperCase().includes(q)) continue;
    const g = groups.get(ticker) ?? { underlying: ticker, isin: stock.isin, representations: [] };
    g.isin ??= stock.isin;
    const last = lastTradability(store, t.chain, t.address);
    g.representations.push({
      chain: t.chain,
      address: normalizeAsset(t.chain, t.address),
      symbol: t.symbol,
      provider: stock.provider,
      multiplier: stock.multiplier,
      halted: stock.halted,
      liquidityUsd: t.market?.liquidityUsd ?? null,
      tradability: last ? { status: last.status, maxTradableUsd: last.maxTradableUsd, checkedAt: last.checkedAt } : null,
    });
    groups.set(ticker, g);
  }
  return [...groups.values()];
}
