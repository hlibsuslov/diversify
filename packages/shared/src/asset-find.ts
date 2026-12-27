import type { AssetCatalogRow, AssetCatalogSort } from "./asset-catalog.ts";
import type { CatalogAsset } from "./asset-rows.ts";
import { commodityToken } from "./placement.ts";
import { isAddressMatch } from "./token-rank.ts";
import { STOCK_COMPANIES } from "./token-search.ts";
import type { ChainKey } from "./chains.ts";

/**
 * Finding an asset in the catalog: search, networks and issuers to keep to, and the order asked for. Pure, and says nothing about what may
 * be bought: a filter only takes tokens away, and what is left is ranked by the same rules (engine/asset-catalog.ts).
 */

type Findable = Pick<CatalogAsset, "id" | "kind" | "ticker" | "name" | "underlying" | "underlyingName" | "tokens">;

const issuerOf = (t: CatalogAsset["tokens"][number]): string | null => commodityToken(t.chain, t.address)?.issuer ?? t.stock?.provider ?? null;

const plain = (s: string): string =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

/** How well an asset answers a search, 0 best: its ticker or a token's address, a token's symbol, how the ticker starts, how a word of a name starts, any part. Null: not at all. */
function answers(a: Findable, search: string, underlyings: ReadonlySet<string>): number | null {
  const q = plain(search);
  const ticker = plain(a.ticker);
  if (ticker === q || a.tokens.some((t) => isAddressMatch(t, search))) return 0;
  const symbols = a.tokens.map((t) => plain(t.symbol));
  if (symbols.includes(q)) return 1;
  if (ticker.startsWith(q)) return 2;
  const names = [a.name, a.underlyingName, ...(STOCK_COMPANIES[a.ticker.toUpperCase()]?.aliases ?? [])].map(plain);
  if (underlyings.has(a.underlying) || names.some((n) => n.startsWith(q) || n.includes(` ${q}`))) return 3;
  return [ticker, ...symbols, ...names].some((s) => s.includes(q)) ? 4 : null;
}

/** The assets a search finds, the best answers first; equal ones stay in the order they came. `underlyings`: what the words mean in the asker's language. */
export function searchAssets<T extends Findable>(assets: readonly T[], search: string, underlyings: readonly string[] = []): T[] {
  const asked = search.trim();
  if (!plain(asked)) return [...assets];
  const known = new Set(underlyings);
  return assets
    .flatMap((asset) => {
      const score = answers(asset, asked, known);
      return score === null ? [] : [{ asset, score }];
    })
    .sort((a, b) => a.score - b.score)
    .map((x) => x.asset);
}

/** Every kind in one list: the first of each, then the second of each. A metal's fund is listed under two kinds, here once, with its metal. */
export function everyKind<T extends Findable>(kinds: readonly (readonly T[])[]): T[] {
  const metals = new Set(kinds.flatMap((k) => k.filter((a) => a.kind === "commodity").map((a) => a.ticker)));
  const lists = kinds.map((k) => k.filter((a) => a.kind !== "etf" || !metals.has(a.ticker)));
  const longest = Math.max(0, ...lists.map((l) => l.length));
  return Array.from({ length: longest }, (_, i) => lists.flatMap((l) => l[i] ?? [])).flat();
}

export interface AssetFacets {
  chains: { chain: ChainKey; count: number }[];
  issuers: { issuer: string; count: number }[];
}

/** The networks and issuers these assets have tokens of, the most common first, each with how many assets. */
export function assetFacets(assets: readonly Findable[]): AssetFacets {
  const chains = new Map<ChainKey, number>();
  const issuers = new Map<string, number>();
  for (const a of assets) {
    for (const chain of new Set(a.tokens.map((t) => t.chain))) chains.set(chain, (chains.get(chain) ?? 0) + 1);
    for (const issuer of new Set(a.tokens.flatMap((t) => issuerOf(t) ?? []))) issuers.set(issuer, (issuers.get(issuer) ?? 0) + 1);
  }
  const common = <K>(counts: Map<K, number>) => [...counts].sort((a, b) => b[1] - a[1]);
  return {
    chains: common(chains).map(([chain, count]) => ({ chain, count })),
    issuers: common(issuers).map(([issuer, count]) => ({ issuer, count })),
  };
}

/** Only the tokens on these networks and by these issuers (none given: any), and only the assets that have one left. */
export function keepTokens<T extends Findable>(
  assets: readonly T[],
  only: { chains?: readonly ChainKey[] | undefined; issuers?: readonly string[] | undefined },
): T[] {
  const { chains, issuers } = only;
  if (!chains?.length && !issuers?.length) return [...assets];
  return assets.flatMap((a) => {
    const tokens = a.tokens.filter((t) => (!chains?.length || chains.includes(t.chain)) && (!issuers?.length || issuers.includes(issuerOf(t) ?? "")));
    return tokens.length > 0 ? [{ ...a, tokens }] : [];
  });
}

const costOf = (r: AssetCatalogRow): number | null => (r.best ?? r.candidate)?.costPct ?? null;

/** Rows that can be bought now, and at most this dear. A cost that isn't known passes no limit. */
export function keepRows(rows: readonly AssetCatalogRow[], only: { buyable?: boolean | undefined; maxCostPct?: number | undefined }): AssetCatalogRow[] {
  const { buyable, maxCostPct } = only;
  return rows.filter((r) => (!buyable || r.best !== null) && (maxCostPct === undefined || (costOf(r) ?? Number.POSITIVE_INFINITY) <= maxCostPct));
}

const byTicker = new Intl.Collator("en", { numeric: true, sensitivity: "base" }).compare;
export const sortByTicker = <T extends { ticker: string }>(assets: readonly T[], desc: boolean): T[] =>
  [...assets].sort((a, b) => (desc ? -1 : 1) * byTicker(a.ticker, b.ticker));

/** By what a buy costs; the unknown last, whichever way it goes. */
export const sortByCost = (rows: readonly AssetCatalogRow[], desc: boolean): AssetCatalogRow[] =>
  [...rows].sort((a, b) => {
    const [x, y] = [costOf(a), costOf(b)];
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return (desc ? -1 : 1) * (x - y);
  });

/** Whether a page can only be cut once every asset was ranked. */
export const needsEveryRow = (q: { buyable?: boolean | undefined; maxCostPct?: number | undefined; sort?: AssetCatalogSort | undefined }): boolean =>
  Boolean(q.buyable) || q.maxCostPct !== undefined || q.sort === "cost";
