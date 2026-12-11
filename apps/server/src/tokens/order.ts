import { TOKEN_SORT_DEFAULT_DIR, type TokenQuery } from "@diversify/shared";

type Sort = TokenQuery["sort"];

/** What each sort orders by. Fixed text, never built from request input, so the result is safe to put into SQL. */
const SORT_EXPR: Record<Sort, string> = {
  rank: "mcap_rank",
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

/**
 * ORDER BY terms for the token list. The chosen sort alone decides the order: no pinned favorites or
 * verified rows jumping ahead of it. Tokens with no value for the sort come last in either direction,
 * and ties fall back to symbol, chain and address so a page never reshuffles between requests.
 */
export function tokenOrderBy(sort: Sort, dir: TokenQuery["dir"]): string {
  const direction = (dir ?? TOKEN_SORT_DEFAULT_DIR[sort]) === "asc" ? "ASC" : "DESC";
  return `${SORT_EXPR[sort]} ${direction} NULLS LAST, symbol COLLATE NOCASE ASC, chain ASC, address ASC`;
}
