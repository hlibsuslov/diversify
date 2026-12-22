import {
  itemChain,
  MAX_ALTERNATIVES,
  type AssetRepresentationGroup,
  type BasketAlternatives,
  type Basket,
  compareIssuerTokens,
  keepsRepresentation,
  listingHold,
  sameShare,
  shareTicker,
  type Token,
  type Tradability,
  TokenQuery,
  normalizeAsset,
  stockCompany,
  tradabilitySummary,
} from "@diversify/shared";
import type { Store } from "../db/store.ts";
import { lastTradability } from "./tradability.ts";

/** The tokens of one underlying share: never treated as one asset, each keeps its issuer, chain, multiplier and its own last assessment. */
export type RepresentationGroup = AssetRepresentationGroup;

/** A token's last assessment as a representation carries it: the raw status and the catalog's reading of it. */
function representationTradability(last: Tradability | null) {
  const summary = tradabilitySummary(last);
  if (!last || !summary) return null;
  const { status: tradingStatus, ...rest } = summary;
  return { status: last.status, tradingStatus, ...rest };
}

/** Before an issuer's token is added as a fallback: how it is bought (only what the engine knows for sure). */
const PROVIDER_NOTES: Record<string, string> = {
  ondo: "Ondo tokens are bought with USDC through Jupiter's order venue (venues.jupiterOrder), mostly in US market hours",
  bstocks: "bStocks count their multiplier as shares per token in the premium check",
};

/**
 * The other tokens of each basket stock's share on the basket's chain, by the share itself (shared sameShare), that the item doesn't list yet: what may be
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
      .sameShare(token, chain)
      .filter((t) => !taken.has(normalizeAsset(chain, t.address)) && t.stock && listingHold(t) === null)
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
      .sort(compareIssuerTokens);
    items.push({
      token: normalizeAsset(chain, item.token),
      symbol: token.symbol,
      ticker: shareTicker(token),
      provider: stock.provider,
      listed,
      room: Math.max(0, MAX_ALTERNATIVES - listed.length),
      suggestions,
    });
  }
  return { basketId: basket.id, items };
}

/**
 * The shares a search names, in search order, each with every issuer's token. A share is kept when the search reaches it by more than
 * a substring (keepsRepresentation): "apple" is Apple, not Pineapple's look-alike stock.
 */
export function representationsOf(store: Store, query: string): AssetRepresentationGroup[] {
  const page = store.queryTokens(TokenQuery.parse({ q: query, assetClass: "stock", limit: 200 }));
  // By share, not by ticker: two companies whose tokens carry one ticker are two groups.
  const groups: { first: Token; group: AssetRepresentationGroup }[] = [];
  for (const t of page.items) {
    const stock = t.stock;
    if (!stock) continue;
    if (!keepsRepresentation(t, query)) continue;
    let g = groups.find(({ first }) => sameShare(first, t))?.group;
    if (!g) {
      const ticker = shareTicker(t);
      g = { underlying: ticker, name: stockCompany(ticker), isin: stock.isin, representations: [] };
      groups.push({ first: t, group: g });
    }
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
  }
  return groups.map(({ group }) => group);
}
