# Market data: the figures on screen

Price, market cap, 24h volume and 24h change of every token, each with its source and age (`marketFigures`,
`packages/shared/src/market-data.ts`). Kept fresh by `apps/server/src/market/service.ts`; a page never waits for a provider.

## Order and age

| Tokens | Asked again after |
|---|---|
| held (bought by a strategy), then in a basket (items, alternatives) | 5 min |
| followed: the watchlist, favorites | 10 min |
| shown on a page in the last 5 min | 10 min |
| the rest of the catalog, oldest first (not in an `on_demand` run) | 6 h |

A share's price: 15 min for those in use or on screen, 3 h for the rest, and not again while its market is closed.

## Request budget

A round runs every 30 s (`MARKET_BUDGET`; `test/market/shares.test.ts` runs an hour of a full catalog against it). Limits read or
measured on 2026-12-19 and 2026-12-22.

| Provider | For | At most | Its limit |
|---|---|---|---|
| CoinGecko | the top 1000 coins, on every chain | 4 every 30 min | keyless: no number published; demo key: 100/min, 10k/month |
| DexScreener | a token's pair on its chain, 30 a request | 8/min | 300/min; buys and the liquidity queue are paced to 240 |
| DexScreener | a token's own pools, when its pair isn't believed | 40/min | the same 300/min |
| DefiLlama | the price of a token without a pair, 50 a request | 4/min | no number published |
| DefiLlama | a price to compare the pairs with, one request a batch | 8/min | the same |
| DefiLlama | daily closes of what was bought ([PORTFOLIO.md](PORTFOLIO.md)), up to 500 points a request | 4/min, then one or two a day | 500 points a request (measured 2026-12-23) |
| xStocks API | the price of one share a request | 30/min | 1000/min (`x-ratelimit-limit`) |
| SEC EDGAR | a company's share count, once a week | 8/min | 10/s |
| Jupiter, Solana and EVM RPC | nothing | 0 | needed by buys and the liquidity measurer |

These requests don't take slots of the pace that buys share. A provider that fails is left alone for 2 to 30 minutes.

## Which DEX price is believed

`tokens.market.priceUsd` is a price that passed, or null ([ADR 0017](adr/0017-trusted-prices.md); the rules are `judgePrice` in
`packages/shared/src/price-trust.ts`, the one writer is `TokenCatalog.refreshMarket`). `market.priceCheck` says how it stands:

| Status | Meaning | Price |
|---|---|---|
| `confirmed` | a pool and an independent source agree | yes |
| `pool_only` | pools against known coins with real money; nobody else prices it, or DefiLlama alone contradicts a busy market | yes |
| `conflict` | such pools and the sources contradict each other; buys wait | none |
| `unproven` | only pools against unknown coins, or next to empty ones | none |

While there is none, `seenUsd` is what the pools said and `lastGood` the last believed price. DefiLlama's answers are in `price_witnesses`.

## What buys use

Buys are checked against `tokens.market` (DexScreener) and its own time, never against `tokens.quote`, where CoinGecko, DefiLlama and
the share figures go. The refresh writes `tokens.market` by the same requests and the same rules as a buy's own; a failure, a missing
pair or a pair without a price leaves the price and its age. A buy of a token whose price is in conflict waits. The reference price of a stock
buy is `tokens/reference-prices.ts`, which the share figures neither feed nor read.

## Companies' market caps

Shares outstanding (SEC EDGAR, the cover page of the latest 10-K or 10-Q) × the share's price. EDGAR asks automated clients for a
contact, so it is asked only when the operator sets `DIVERSIFY_SEC_CONTACT`; the text is sent as given, with nothing about the
installation. Empty by default: the panel says market caps are off.

There is none, and the panel says so, for: an ETF; preferred shares and warrants; a share listed outside the US; a foreign filer (an ADR
stands for several shares); a company that counts several share classes apart (Alphabet, Berkshire). After a split the cap is wrong until
the next report.
