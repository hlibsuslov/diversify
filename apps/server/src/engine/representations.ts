import {
  itemChain,
  MAX_ALTERNATIVES,
  type AssetRepresentationGroup,
  type BasketAlternatives,
  type Basket,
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
/** Before an issuer's token is added as a fallback: how it is bought (only what the engine knows for sure). */
const PROVIDER_NOTES: Record<string, string> = {
  ondo: "Ondo tokens are bought with USDC through Jupiter's order venue (venues.jupiterOrder), mostly in US market hours",
  bstocks: "bStocks count min(1, multiplier) shares per token in the premium check",
};

const TRADABLE_FIRST: Record<string, number> = { available: 0, available_from: 1, limited: 2, not_checked: 3 };

/**
 * The other tokens of each basket stock's share on the basket's chain, by ticker (or ISIN), that the item doesn't list yet: what may be
 * added as its fallbacks. Halted ones last; tradable ones (by their last assessment), then deeper pools, first.
 */
export function basketAlternatives(store: Store, basket: Pick<Basket, "id" | "chain" | "items">): BasketAlternatives {
  const items: BasketAlternatives["items"] = [];
  for (const item of basket.items) {
    // An item's alternatives are on its own chain.
    const chain = itemChain(item, basket);
    const token = store.getToken(chain, item.token);
    const stock = token?.stock;
    if (!token || token.assetClass !== "stock" || !stock?.ticker) continue;
    const listed = item.alternatives ?? [];
    const taken = new Set([item.token, ...listed].map((a) => normalizeAsset(chain, a)));
    const suggestions = store
      .sameShareOnChain(chain, stock.ticker, stock.isin)
      .filter((t) => !taken.has(normalizeAsset(chain, t.address)) && t.stock)
      .map((t) => {
        const tradability = representationTradability(lastTradability(store, t.chain, t.address));
        return {
          token: normalizeAsset(t.chain, t.address),
          symbol: t.symbol,
          provider: t.stock!.provider,
          halted: t.stock!.halted,
          liquidityUsd: t.market?.liquidityUsd ?? null,
          tradability,
          note: PROVIDER_NOTES[t.stock!.provider] ?? null,
        };
      })
      .sort(
        (a, b) =>
          Number(a.halted) - Number(b.halted) ||
          (TRADABLE_FIRST[a.tradability?.tradingStatus ?? "not_checked"] ?? 4) - (TRADABLE_FIRST[b.tradability?.tradingStatus ?? "not_checked"] ?? 4) ||
          (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1),
      );
    items.push({
      token: normalizeAsset(chain, item.token),
      symbol: token.symbol,
      ticker: stock.ticker.toUpperCase(),
      provider: stock.provider,
      listed,
      room: Math.max(0, MAX_ALTERNATIVES - listed.length),
      suggestions,
    });
  }
  return { basketId: basket.id, items };
}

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
