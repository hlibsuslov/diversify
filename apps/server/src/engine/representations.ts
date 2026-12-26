import {
  basketHold,
  type BasketItem,
  type ChainKey,
  isLookalike,
  itemChain,
  MAX_ALTERNATIVES,
  type AssetRepresentationGroup,
  type BasketAlternatives,
  type Basket,
  compareIssuerTokens,
  keepsRepresentation,
  otherShare,
  sameShare,
  shareTicker,
  type Token,
  TokenQuery,
  normalizeAsset,
  stockCompany,
  tradabilitySummary,
  isOwnerPicked,
} from "@diversify/shared";
import type { Store } from "../db/store.ts";
import { representations } from "./execution-mode.ts";
import { storedRecord } from "./measurements.ts";
import { lastTradability } from "./tradability.ts";

/** The tokens of one underlying share: never treated as one asset, each keeps its issuer, chain, multiplier and its own last assessment. */
export type RepresentationGroup = AssetRepresentationGroup;

const copyNote = (symbol: string) => `${symbol} is a known copy, not the issuer's token`;

/** Why the engine doesn't buy a saved alternative for its item, though the owner listed it: a known look-alike, or another share. */
function wrongAlternative(store: Store, chain: ChainKey, item: string, alternative: string): string | null {
  const own = store.getToken(chain, item);
  const alt = store.getToken(chain, alternative);
  if (isLookalike(chain, alternative)) return copyNote(alt?.symbol ?? alternative);
  return own && alt && otherShare(own, alt) ? `${alt.symbol} is listed as an alternative of ${own.symbol}, but it is not the share of ${own.symbol}` : null;
}

/** The tokens an item may be bought as (`representations`), without the saved alternatives that are known to be something else. */
export function buyableAs(store: Store, chain: ChainKey, item: Pick<BasketItem, "token" | "alternatives">): string[] {
  return representations(item).filter((t) => t === item.token || wrongAlternative(store, chain, item.token, t) === null);
}

/** What the owner should fix in an item: each alternative left out by `buyableAs`, and the item's own token when it is a look-alike. */
export function wrongTokens(store: Store, chain: ChainKey, item: Pick<BasketItem, "token" | "alternatives">): string[] {
  const own = isLookalike(chain, item.token) ? [copyNote(store.getToken(chain, item.token)?.symbol ?? item.token)] : [];
  return [...own, ...(item.alternatives ?? []).flatMap((a) => wrongAlternative(store, chain, item.token, a) ?? [])];
}

/** A token's last assessment, or its quick check alone, as a representation carries it: the raw status and the catalog's reading of it. */
function representationTradability(store: Store, t: Pick<Token, "chain" | "address">) {
  const last = lastTradability(store, t.chain, t.address) ?? storedRecord(store, t.chain, t.address);
  const summary = tradabilitySummary(last);
  if (!last || !summary) return null;
  const { status: tradingStatus, ...rest } = summary;
  return { status: last.sizes[0]?.status ?? last.quick?.status ?? last.status, tradingStatus, ...rest };
}

/** Before an issuer's token is added as a fallback: how it is bought (only what the engine knows for sure). */
const PROVIDER_NOTES: Record<string, string> = {
  ondo: "Ondo tokens are bought with USDC through Jupiter's order venue (venues.jupiterOrder), mostly in US market hours",
  bstocks: "bStocks count their multiplier as shares per token in the premium check",
};

/**
 * The other tokens of each basket stock's share on the basket's chain, by the share itself (shared sameShare), that the item doesn't list yet: what may be
 * added as its fallbacks; never a token of an issuer the owner picks (ADR 0027). Halted ones last; tradable ones (by their last assessment), then deeper pools, first.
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
      .filter((t) => !taken.has(normalizeAsset(chain, t.address)) && t.stock && basketHold(t) === null && !isOwnerPicked(t))
      .map((t) => {
        const tradability = representationTradability(store, t);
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

/** A ranked coin has exactly this symbol. */
export const isCoinSymbol = (store: Store, symbol: string): boolean =>
  store
    .queryTokens(TokenQuery.parse({ q: symbol, assetClass: "crypto", verified: true, limit: 20 }))
    .items.some((t) => t.rank !== null && t.symbol.toUpperCase() === symbol.toUpperCase());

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
      tradability: representationTradability(store, t),
    });
  }
  return groups.map(({ group }) => group);
}
