import { STOCK_MARKET_CAP_RANK, TOKEN_SORT_DEFAULT_DIR, TrustTier, type TokenQuery, type TokenSort } from "@diversify/shared";

type Sort = TokenSort;

/** A stock's company rank (STOCK_MARKET_CAP_RANK). Tickers are code constants checked here, so the text is safe to inline. */
const STOCK_RANK = `CASE WHEN asset_class = 'stock' THEN CASE UPPER(json_extract(stock, '$.ticker')) ${Object.entries(STOCK_MARKET_CAP_RANK)
  .map(([ticker, rank]) => {
    if (!/^[A-Z.]+$/.test(ticker) || !Number.isInteger(rank)) throw new Error(`Bad stock rank entry ${ticker}`);
    return `WHEN '${ticker}' THEN ${rank}`;
  })
  .join(" ")} END END`;

/** What each sort orders by. Fixed text, never built from request input, so the result is safe to put into SQL. */
const SORT_EXPR: Record<Sort, string> = {
  // CoinGecko rank, or the company's for a stock (searchRank in token-rank.ts).
  rank: `COALESCE(mcap_rank, ${STOCK_RANK})`,
  liquidity: "liquidity_usd",
  volume: "volume24h_usd",
  marketCap: "market_cap_usd",
  change24h: "change24h",
  symbol: "NULLIF(symbol, '') COLLATE NOCASE",
  updated: "updated_at",
  price: "json_extract(market, '$.priceUsd')",
  chain: "chain",
  // Age grows as the creation time shrinks, so ascending age = newest creation first.
  pairAge: "-unixepoch(json_extract(market, '$.pairCreatedAt'))",
};

/** The value a sort orders by, as SQL over a token row (fixed text). */
export const sortValueSql = (sort: Sort): string => SORT_EXPR[sort];

/**
 * ORDER BY terms for the token list (`value`: the sort's value, when a query has it selected already). The chosen sort alone decides the order: no pinned favorites or
 * verified rows jumping ahead of it. Tokens with no value for the sort come last in either direction,
 * and ties fall back to symbol, chain and address so a page never reshuffles between requests.
 */
export function tokenOrderBy(sort: Sort, dir: TokenQuery["dir"], value = SORT_EXPR[sort]): string {
  const direction = (dir ?? TOKEN_SORT_DEFAULT_DIR[sort]) === "asc" ? "ASC" : "DESC";
  return `${value} ${direction} NULLS LAST, symbol COLLATE NOCASE ASC, chain ASC, address ASC`;
}

/**
 * One asset across chains and issuers (assetGroupKey in token-rank.ts): a stock by its ticker, a coin by its CoinGecko id, anything
 * else on its own.
 */
export const ASSET_GROUP_KEY = `CASE
  WHEN asset_class = 'stock' AND json_extract(stock, '$.ticker') IS NOT NULL THEN 'stock ' || UPPER(json_extract(stock, '$.ticker'))
  WHEN coingecko_id IS NOT NULL THEN 'cg ' || coingecko_id
  ELSE 'token ' || chain || ' ' || address END`;

/**
 * ORDER BY terms of the search order (orderTokens in token-rank.ts), over a query that selects `match_tier`, `trust_tier` and
 * `held`: unverified last, then closest match, most trusted, held, then the sort, then liquidity, then symbol A-Z, chain and address.
 */
export function searchOrderBy(sort: Sort, dir: TokenQuery["dir"], value = SORT_EXPR[sort]): string {
  const direction = (dir ?? TOKEN_SORT_DEFAULT_DIR[sort]) === "asc" ? "ASC" : "DESC";
  return [
    // What nothing vouches for comes after everything else, whatever it matches (only listed when asked for).
    `trust_tier = ${TrustTier.unverified} ASC`,
    "match_tier ASC",
    "trust_tier ASC",
    "held ASC",
    `${value} ${direction} NULLS LAST`,
    ...(sort === "liquidity" ? [] : ["liquidity_usd DESC NULLS LAST"]),
    "symbol COLLATE NOCASE ASC, chain ASC, address ASC",
  ].join(", ");
}
