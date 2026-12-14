import {
  type AssetRepresentationGroup,
  type Tradability,
  TokenQuery,
  normalizeAsset,
  stockCompany,
  stockTickersFor,
  tradabilitySummary,
} from "@diversify/shared";
import type { Store } from "../db/store.ts";
import { lastTradability } from "./tradability.ts";

export type RepresentationGroup = AssetRepresentationGroup;

/** A token's last assessment as a representation carries it: the raw status and the catalog's reading of it. */
function representationTradability(last: Tradability | null) {
  const summary = tradabilitySummary(last);
  if (!last || !summary) return null;
  const { status: tradingStatus, ...rest } = summary;
  return { status: last.status, tradingStatus, ...rest };
}

/**
 * Tokens of one underlying share are grouped by its ticker (and ISIN where the issuer gives it): never treated as one asset, each
 * keeps its issuer, chain, multiplier and its own last assessment.
 */
export function representationsOf(store: Store, query: string): AssetRepresentationGroup[] {
  const q = query.trim().toUpperCase();
  // The tickers a company name stands for ("nvidia" is NVDA): their tokens belong to the group whatever a token's own name says.
  const tickers = new Set(stockTickersFor(query));
  const page = store.queryTokens(TokenQuery.parse({ q: query, assetClass: "stock", limit: 200, relevance: true }));
  const groups = new Map<string, AssetRepresentationGroup>();
  for (const t of page.items) {
    const stock = t.stock;
    if (!stock) continue;
    const ticker = stock.ticker.toUpperCase();
    if (!tickers.has(ticker) && q.length <= 6 && ticker !== q && !t.name.toUpperCase().includes(q)) continue;
    const g = groups.get(ticker) ?? { underlying: ticker, name: stockCompany(ticker), isin: stock.isin, representations: [] };
    g.isin ??= stock.isin;
    g.representations.push({
      chain: t.chain,
      address: normalizeAsset(t.chain, t.address),
      symbol: t.symbol,
      provider: stock.provider,
      multiplier: stock.multiplier,
      halted: stock.halted,
      liquidityUsd: t.market?.liquidityUsd ?? null,
      tradability: representationTradability(lastTradability(store, t.chain, t.address)),
    });
    groups.set(ticker, g);
  }
  return [...groups.values()];
}
