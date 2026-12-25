/**
 * How a token search ranks its matches (docs/design/token-search.md). The server's SQL (apps/server/src/tokens/search.ts) and this
 * file implement the same rules; the panel's dev mock and the Recent list use this file, and one table of cases runs against both
 * (apps/server/test/tokens/search-ranking.test.ts).
 *
 * The order is lexicographic, never a weighted score, so popularity can't lift a weaker match or a less trusted token:
 * unverified tokens last (when asked for at all), then match tier, trust tier, already in the basket, the chosen sort (market-cap rank by default), liquidity, symbol A-Z.
 * Tokens of one asset (one CoinGecko id; one stock's ticker across issuers and chains) then follow the first of them.
 */
import { CHAIN_STABLES, CHAINS, type ChainKey, normalizeAsset, WRAPPED_NATIVE } from "./chains.ts";
import { OWNER_PICKED_COINGECKO_ID, type Token, type TokenQuery } from "./api.ts";
import { marketFigures } from "./market-data.ts";
import { COMMODITY_TOKENS } from "./placement.ts";
import { isLookalike } from "./lookalikes.ts";
import { STOCK_COMPANIES } from "./token-search.ts";

/**
 * How closely a token matches a search, best first. The chain's coin spelled out ("bnb" is WBNB) leads; a pasted address, an exact
 * symbol or ticker, and a company named exactly ("apple" for every issuer's AAPL) are equally exact, so trust decides among them.
 */
export const MatchTier = { coin: 0, exact: 1, exactName: 2, symbolPrefix: 3, namePrefix: 4, wordPrefix: 5, contains: 6 } as const;
/** Substring matches only from this many characters: shorter ones match nearly everything. */
export const MIN_CONTAINS = 3;

/** Issuer list, pinned in code or CoinGecko-matched; on another curated list (or the owner's favorite); nothing vouches for it. */
export const TrustTier = { vouched: 0, listed: 1, unverified: 2 } as const;

/**
 * Market-cap rank of the companies behind tokenized stocks (companiesmarketcap.com, read 2026-12-19). A stock's rank in the search
 * order; crypto uses its CoinGecko rank on the same scale (both 1 = largest of its kind). Companies not in the top 100 and ETFs have
 * none and follow the ranked ones by liquidity.
 */
export const STOCK_MARKET_CAP_RANK: Readonly<Record<string, number>> = {
  AAPL: 1,
  GOOG: 2,
  GOOGL: 2,
  NVDA: 3,
  MSFT: 4,
  AMZN: 5,
  AVGO: 8,
  TSM: 9,
  META: 10,
  TSLA: 12,
  "BRK.B": 13,
  LLY: 14,
  WMT: 15,
  MU: 16,
  AMD: 18,
  JPM: 19,
  V: 20,
  XOM: 22,
  MA: 24,
  ASML: 25,
  CSCO: 26,
  PLTR: 28,
  COST: 29,
  KO: 33,
  ORCL: 38,
  INTC: 46,
  CRWD: 56,
  IBM: 59,
  AMAT: 62,
  NFLX: 65,
  GS: 70,
  DELL: 74,
  DIS: 75,
  GEV: 77,
  SHOP: 79,
  ARM: 81,
  BABA: 83,
  MCD: 86,
  PEP: 92,
  QCOM: 100,
};

/** Characters that separate the words of a name, for the word-prefix match ("Ondo" in "NVIDIA (Ondo Tokenized)"). Mirrored in SQL. */
export const WORD_SEPARATORS = ["(", ")", "-", ".", ",", "/", ":", "_"] as const;

/** Lower case of ASCII letters only, as SQLite's lower(), LIKE and NOCASE do it. */
export const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

const wordsOf = (name: string): string => {
  let out = ` ${asciiLower(name)}`;
  for (const sep of WORD_SEPARATORS) out = out.split(sep).join(" ");
  return out;
};

/** A company name as searched: lower case, accents and apostrophes dropped, other punctuation a space ("McDonald's" -> "mcdonalds"). */
function normalizeName(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ'’]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9&]+/g, " ")
    .trim();
}

const COMPANY_NAMES: ReadonlyMap<string, string[]> = new Map(
  Object.entries(STOCK_COMPANIES).map(([ticker, c]) => [ticker, [c.name, ...(c.aliases ?? [])].map(normalizeName)]),
);

/** How a search names a company behind a stock ticker: exactly, by the start of its name or of one of its words; null if not. */
export function companyTier(ticker: string, query: string): number | null {
  const names = COMPANY_NAMES.get(ticker.toUpperCase());
  const q = normalizeName(query);
  if (!names || !q) return null;
  if (names.some((n) => n === q)) return MatchTier.exact;
  if (names.some((n) => n.startsWith(q))) return MatchTier.namePrefix;
  if (names.some((n) => ` ${n}`.includes(` ${q}`))) return MatchTier.wordPrefix;
  return null;
}

/** Each match tier with the company tickers a search reaches at it, for the server's SQL. */
export function companyTickersByTier(query: string): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const ticker of COMPANY_NAMES.keys()) {
    const tier = companyTier(ticker, query);
    if (tier !== null) out.set(tier, [...(out.get(tier) ?? []), ticker]);
  }
  return out;
}

type Matchable = Pick<Token, "chain" | "address" | "symbol" | "name" | "stock">;

/** The search text as matched: trimmed, ASCII lower case. */
export const searchText = (q: string): string => asciiLower(q.trim());

/** True when the search is the token's own address (Solana mints are case-sensitive, EVM addresses are not). */
export function isAddressMatch(token: Pick<Token, "chain" | "address">, q: string): boolean {
  const text = q.trim();
  return text !== "" && normalizeAsset(token.chain, text) === normalizeAsset(token.chain, token.address);
}

/** How closely a token matches a search (MatchTier), or null when it doesn't. */
export function matchTier(token: Matchable, query: string): number | null {
  const q = searchText(query);
  if (!q) return MatchTier.exact;
  const symbol = asciiLower(token.symbol);
  const name = asciiLower(token.name);
  const ticker = token.stock ? asciiLower(token.stock.ticker) : null;
  const wrapped = WRAPPED_NATIVE[token.chain];
  const isCoin = wrapped !== undefined && wrapped.address === normalizeAsset(token.chain, token.address) && asciiLower(CHAINS[token.chain].nativeSymbol) === q;
  const company = token.stock ? companyTier(token.stock.ticker, query) : null;
  if (isCoin) return MatchTier.coin;
  if (isAddressMatch(token, query) || symbol === q || ticker === q || company === MatchTier.exact) return MatchTier.exact;
  if (name === q) return MatchTier.exactName;
  if (symbol.startsWith(q) || ticker?.startsWith(q)) return MatchTier.symbolPrefix;
  if (name.startsWith(q) || company === MatchTier.namePrefix) return MatchTier.namePrefix;
  if (wordsOf(token.name).includes(` ${q}`) || company === MatchTier.wordPrefix) return MatchTier.wordPrefix;
  if (q.length >= MIN_CONTAINS && (symbol.includes(q) || name.includes(q))) return MatchTier.contains;
  return null;
}

/**
 * A stock token belongs to the shares a search names (the asset finder) when the search names its share: the ticker, the company, a
 * word of the token's name; never a substring alone, nor the token's own symbol ("XYZ" is not share ABC because a token of it is
 * called XYZ).
 */
export function keepsRepresentation(token: Matchable, query: string): boolean {
  const tier = matchTier({ ...token, symbol: token.stock?.ticker ?? token.symbol }, query);
  return tier !== null && tier <= MatchTier.wordPrefix;
}

/** Addresses pinned in code: each chain's wrapped coin, its dollar stablecoins, the gold tokens (`chain:address`). */
export function pinnedTokenKeys(): string[] {
  const keys = new Set<string>();
  for (const [chain, wrapped] of Object.entries(WRAPPED_NATIVE)) if (wrapped) keys.add(`${chain}:${normalizeAsset(chain as ChainKey, wrapped.address)}`);
  for (const [chain, stables] of Object.entries(CHAIN_STABLES)) for (const s of stables) keys.add(`${chain}:${normalizeAsset(chain as ChainKey, s.address)}`);
  for (const c of COMMODITY_TOKENS) keys.add(`${c.chain}:${normalizeAsset(c.chain, c.address)}`);
  return [...keys];
}
let pinned: Set<string> | null = null;
const tokenKey = (t: Pick<Token, "chain" | "address">) => `${t.chain}:${normalizeAsset(t.chain, t.address)}`;

/** Who vouches for a token (TrustTier). Freeze authority is not held against it: xStocks and Ondo keep it for compliance. */
export function trustTier(token: Pick<Token, "chain" | "address" | "stock" | "rank" | "coingeckoId" | "verified" | "favorite">): number {
  pinned ??= new Set(pinnedTokenKeys());
  if (isLookalike(token.chain, token.address)) return TrustTier.unverified;
  // CoinGecko's id alone vouches for a coin, not for a token of an issuer the owner picks: that takes the stock sync (ADR 0027).
  const byCoinGecko = (token.rank !== null || Boolean(token.coingeckoId)) && !OWNER_PICKED_COINGECKO_ID.test(token.coingeckoId ?? "");
  if ((token.stock && !token.stock.halted) || byCoinGecko || pinned.has(tokenKey(token))) return TrustTier.vouched;
  return token.verified || token.favorite ? TrustTier.listed : TrustTier.unverified;
}

/** One asset across chains and issuers: a stock by its underlying ticker, a coin by its CoinGecko id, anything else on its own. */
export function assetGroupKey(token: Pick<Token, "chain" | "address" | "stock" | "coingeckoId">): string {
  if (token.stock?.ticker) return `stock ${token.stock.ticker.toUpperCase()}`;
  if (token.coingeckoId) return `cg ${token.coingeckoId}`;
  return `token ${token.chain} ${token.address}`;
}

/** A token's rank in the search order: its CoinGecko rank, or the company's for a stock. */
export const searchRank = (token: Pick<Token, "rank" | "stock">): number | null =>
  token.rank ?? (token.stock ? (STOCK_MARKET_CAP_RANK[token.stock.ticker.toUpperCase()] ?? null) : null);

type Sort = NonNullable<TokenQuery["sort"]>;
type Value = number | string | null;

/** What each sort orders by, as the server's SORT_EXPR (apps/server/src/tokens/order.ts). */
export const SORT_VALUE: Record<Sort, (t: Token) => Value> = {
  rank: searchRank,
  liquidity: (t) => t.market?.liquidityUsd ?? null,
  // The figures the panel shows (marketFigures), as the server's sort columns hold them.
  volume: (t) => marketFigures(t).volume.value,
  marketCap: (t) => marketFigures(t).marketCap.value,
  change24h: (t) => marketFigures(t).change.value,
  symbol: (t) => (t.symbol ? asciiLower(t.symbol) : null),
  updated: (t) => t.updatedAt,
  price: (t) => marketFigures(t).price.value,
  chain: (t) => t.chain,
  pairAge: (t) => (t.market?.pairCreatedAt ? -Math.floor(Date.parse(t.market.pairCreatedAt) / 1000) : null),
};

/** Direction a sort starts in (TOKEN_SORT_DEFAULT_DIR). */
const NATURAL_ASC: ReadonlySet<Sort> = new Set(["rank", "symbol", "chain", "pairAge"]);

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Values first in the given direction, missing ones last either way. */
function byValue(x: Value, y: Value, sign: number): number {
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
  return x === y ? 0 : (x < y ? -1 : 1) * sign;
}

export interface SearchOrder {
  q?: string;
  sort?: Sort;
  dir?: "asc" | "desc";
  /** `chain:address` of tokens already in the basket: they lead within their match and trust tier. */
  held?: readonly string[];
  /** Keep each asset's tokens together (always on with a search). */
  group?: boolean;
}

/** The default sort: market-cap rank with a search, liquidity without one. */
export const defaultTokenSort = (q: string | undefined): Sort => (q?.trim() ? "rank" : "liquidity");

/**
 * The tokens in search order (see the top of this file). Tokens that don't match the search are kept: filter with matchTier first.
 * Without a search only the chosen sort decides, then symbol, chain and address.
 */
export function orderTokens<T extends Token>(tokens: readonly T[], opts: SearchOrder = {}): T[] {
  const q = opts.q?.trim() ?? "";
  const sort = opts.sort ?? defaultTokenSort(q);
  const sign = (opts.dir ?? (NATURAL_ASC.has(sort) ? "asc" : "desc")) === "asc" ? 1 : -1;
  const held = new Set((opts.held ?? []).map(normalizeHeld));
  const value = SORT_VALUE[sort];
  const keyed = tokens.map((t) => ({
    t,
    tier: q ? (matchTier(t, q) ?? 99) : 0,
    trust: q ? trustTier(t) : 0,
    held: q && held.has(tokenKey(t)) ? 0 : 1,
    value: value(t),
    liquidity: t.market?.liquidityUsd ?? null,
  }));
  type K = (typeof keyed)[number];
  const compare = (a: K, b: K) =>
    Number(a.trust === TrustTier.unverified) - Number(b.trust === TrustTier.unverified) ||
    a.tier - b.tier ||
    a.trust - b.trust ||
    a.held - b.held ||
    byValue(a.value, b.value, sign) ||
    (q && sort !== "liquidity" ? byValue(a.liquidity, b.liquidity, -1) : 0) ||
    byText(asciiLower(a.t.symbol), asciiLower(b.t.symbol)) ||
    byText(a.t.chain, b.t.chain) ||
    byText(a.t.address, b.t.address);
  const sorted = [...keyed].sort(compare);
  if (!q && !opts.group) return sorted.map((k) => k.t);
  const first = new Map<string, number>();
  sorted.forEach((k, i) => {
    const g = assetGroupKey(k.t);
    if (!first.has(g)) first.set(g, i);
  });
  return sorted
    .map((k, i) => ({ k, i, g: first.get(assetGroupKey(k.t))! }))
    .sort((a, b) => a.g - b.g || a.i - b.i)
    .map((x) => x.k.t);
}

/** `chain:address` as the catalog keys it, from what a caller passed. */
export function normalizeHeld(ref: string): string {
  const at = ref.indexOf(":");
  const chain = ref.slice(0, at) as ChainKey;
  return at > 0 && chain in CHAINS ? `${chain}:${normalizeAsset(chain, ref.slice(at + 1))}` : ref;
}

/** What a search shows: the matches, with unverified tokens left out unless the search is their exact address. */
export function searchMatches<T extends Token>(tokens: readonly T[], q: string, opts: { unverified?: boolean } = {}): T[] {
  if (!q.trim()) return [...tokens];
  return tokens.filter((t) => matchTier(t, q) !== null && (opts.unverified || trustTier(t) !== TrustTier.unverified || isAddressMatch(t, q)));
}

/**
 * Which issuer's token of one share to offer first as a fallback: halted ones last, then the ones whose last assessment says they
 * trade, then the deepest pool. The basket editor and the server's suggestions both order by this.
 */
export function compareIssuerTokens(
  a: { halted: boolean; liquidityUsd: number | null; tradability?: { tradingStatus?: string } | null },
  b: { halted: boolean; liquidityUsd: number | null; tradability?: { tradingStatus?: string } | null },
): number {
  const tradable = (x: typeof a) => ISSUER_TRADABLE_FIRST[x.tradability?.tradingStatus ?? "not_checked"] ?? 4;
  return Number(a.halted) - Number(b.halted) || tradable(a) - tradable(b) || (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1);
}
const ISSUER_TRADABLE_FIRST: Record<string, number> = { available: 0, available_from: 1, limited: 2, not_checked: 3 };
