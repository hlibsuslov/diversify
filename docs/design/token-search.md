# Token search ranking

Status: built (`feat/token-search-ranking`, 2026-12-19). Research: how CoinGecko, CMC, Binance, Coinbase, Jupiter, Uniswap and
Robinhood rank search (sources below).

## Before

- One server search (`GET /api/tokens` → `Store.queryTokens`), matching `symbol LIKE %q% OR name LIKE %q%`, an exact address, a
  stock's ticker or company name, the chain's coin as its wrapped token.
- Tiers (coin, exact symbol, prefix, rest) only with `relevance=true`; then the chosen sort, by default **liquidity**. Trust was a
  filter (`trusted`, `verified`), never an order key, so a liquid look-alike outranked the real token in the catalog page, the
  watchlist and MCP.
- The dev mock, the picker's Recent filter and the server each had their own matcher; a stock's issuers were grouped per chain only.
- Bugs: `z.coerce.boolean` read `"false"` as true; testnets were dropped after paging (wrong totals); the asset finder's
  representations kept every substring match for searches of 7+ characters (and the mock used another rule); the issuer fallback
  order was written three times; wallet balances listed spam tokens in arrival order; Find an asset gave no crypto suggestions.

## Rules

What the products share: text match is tiered and applied before any popularity signal (Uniswap `sorting.ts`, Robinhood); trust is a
gate, never a weight (CoinGecko/CMC listing, Coinbase, Uniswap `suppressedTokens`, Jupiter `isVerified`); one asset is one group
with its chains inside (Uniswap multichain, CoinGecko `platforms`); a shared ticker is the impostor signal, the defence is an
address allow-list.

The order is **lexicographic**, not a weighted score, so liquidity and volume can never lift a weaker match or trust tier:

1. **Match tier** (first that holds): 0 the chain's coin spelled out ("bnb" is WBNB); 1 exact symbol, stock ticker, address, or
   the company named exactly ("apple" for every issuer's AAPL, so trust decides between it and a memecoin called APPLE); 2 exact
   token name; 3 symbol or ticker prefix; 4 name or company prefix; 5 prefix of a word of the name or company ("gold" in "Tether
   Gold"); 6 substring, only from 3 characters. No match, not listed. Unverified tokens, when listed at all, come after the rest.
2. **Trust tier**: vouched (a stock from an issuer list — xStocks, Ondo, bStocks, Backpack — not halted; a CoinGecko rank or id; an address
   pinned in code: wrapped coins, stablecoins, gold) > listed (a curated list, or the owner's favorite) > unverified. A search hides
   unverified tokens unless the exact address is typed (`unverified=true` lists them, last; the catalog page asks for that unless
   its "Verified" filter is on, since it is where anything is inspected). Freeze authority is not held against a
   token: xStocks and Ondo keep it for compliance.
3. **Already in the basket** (`held`, when the caller passes it).
4. **The sort**, by default market-cap rank with a search (liquidity without). A stock's rank is its company's
   (`STOCK_MARKET_CAP_RANK`, companiesmarketcap.com, read 2026-12-19); ETFs and companies outside the top 100 have none.
5. **Liquidity** (measured, highest first), then **symbol A–Z**, chain, address.

Then every asset's tokens (one CoinGecko id; one stock's ticker across issuers and chains) follow the first of them.

## Decisions

- One implementation per side, held equal by one table of cases: the server's SQL (`tokens/search.ts`, `tokens/order.ts`,
  `Store.queryTokens`) and `packages/shared/src/token-rank.ts`, which the dev mock and the picker's Recent use.
  `apps/server/test/tokens/search-ranking.test.ts` runs "eth", "usdc" (3 chains, a listed copy, an impostor), a held token, a typed
  address, "link", "nvda" and "nvidia" (bStocks included), "apple", "a", "gold" against both.
- A search always ranks (catalog page, picker, watchlist, MCP, asset finder); `relevance` only groups assets in a list without one.
- Crypto rank and company rank share one scale (1 = largest of its kind). Mixed lists interleave them; a search is mostly one kind.
- Gold tokens are a commodity (`assetKindOf`), never a crypto suggestion in Find an asset.
- The server matches the stored name, the panel the readable one: a Binance-Peg token is found by "Binance-Peg …" only on the server.
- Speed: a cheap match filter (LIKE / GLOB, address, coin, company tickers) runs before the tiers, tiers are computed once
  (materialized), and the order is worked out over key columns before the page's rows are read. A perf test on a synthetic 50,000-token
  catalog holds each search within 4× a plain substring search (`search-perf.test.ts`).
- Placement is unchanged by the search order: it asks for liquidity order and starts from the deepest ranked exact symbol. A crypto
  token on a curated list only is not "verified" for placement rule 1 (issuer list, pinned, CoinGecko-matched); Find an asset offers
  only those.
- The picker's sort control is unchanged: Stocks stay sorted by liquidity there (company rank applies in All and elsewhere).
- `mainnet=true` keeps testnets out on the server. Wallet balances: the coin, vouched and listed tokens, then the rest.

## Sources (accessed 2026-12-19)

- CoinGecko search: https://docs.coingecko.com/reference/search-data
- Jupiter Token API v2 and verification: https://developers.jup.ag/docs/token-api/v2, https://docs.jup.ag/user-docs/launch/vrfd/token-verification
- Uniswap interface: `src/lib/hooks/useTokenList/sorting.ts` (v4.266.2), `features/dataApi/searchTokens.ts`,
  `search/SearchModal/stocks/rwaSearchGrouping.ts` (github.com/Uniswap/interface)
- Coinbase DEX tokens: https://help.coinbase.com/en/coinbase/trading-and-funding/trade-on-dex/other-questions
- Robinhood stock tokens search: https://robinhood.com/eu/en/support/articles/search-for-stock-tokens
- Company market caps: https://companiesmarketcap.com/
