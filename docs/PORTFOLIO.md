# Portfolio

One page for everything ever bought: what it is worth, what was put in, how that changed, and where it is. Display only: no buy, limit
or weight depends on it.

Code: `packages/shared/src/portfolio.ts` (the model, pure), `apps/server/src/engine/portfolio.ts` (gathers), `market/price-history.ts`
(daily prices), `apps/web/src/features/portfolio` (the page). API: `GET /api/portfolio`, `GET /api/portfolio/asset`.

## From which side to look

| Question | View | Status |
|---|---|---|
| Am I up or down, and by how much? | Headline: worth now, profit, put in, network fees | done |
| How did it get there? | Value against money put in, by day; or profit alone, so that a deposit never looks like growth | done |
| What did a period do? | 7, 30, 90 days, a year: what prices did, apart from what was added | done |
| What do I own? | One row per asset, whatever issuer and chain: share, put in, price now against the average paid, profit | done |
| Which assets made the result? | Gains and losses on one scale | done |
| Which strategy works? | Split by strategy; picking one narrows the whole page | done |
| How concentrated is it? | Split by kind of asset and by network | done |
| Did I buy well? | An asset's price, its average price paid, and a dot for each day it was bought | done |
| What is the yearly return? | Money-weighted return (XIRR) | for agents, from 180 days; the page next, 1 |
| Was buying in parts worth it? | The same money put in on the first day, against what happened | next, 2 |
| Do I keep to the plan? | Money put in by month | next, 3 |
| Can I see it in Telegram? | The bot: worth, put in and profit, and a table of every asset | done |
| Can an agent see it? | `get_portfolio`, `get_portfolio_history` on the same model | done |

XIRR is given from 180 days of history on: over a few weeks a yearly rate is noise. `GET /api/portfolio?groupBy=asset&days=30` adds `groups`: what
the period did to each asset, strategy, kind or chain. Their gains add up to the whole.

## Definitions

- **Bought**: confirmed `auto_buy` and `manual_buy` executions. Not counted: coins bought for fees, and a conversion made only to fund
  another buy.
- **The day of a buy** is the UTC day it went through: when the server saw its transaction confirmed (`executions.confirmed_at`). The history, the
  average cost at a sale, Home and the analytics all go by it (`BOUGHT_AT` in `db/store.ts`). A buy confirmed before schema 35 has no such time and
  counts on the day it was planned. So does a buy that failed. The daily limits keep a rule of their own: the day a buy was planned for.
- **Put in** = cost of what is still held − what sales earned. So worth − put in = profit, for every row and every day.
- **Cost** is the average cost. A sale takes its share of it, and the difference to what came back is the realized profit.
- **Sale**: a conversion by hand out of an asset this wallet had bought. Into a stablecoin it is money taken out, worth
  what came back; into another asset the money moves on. A stablecoin spent by hand comes out of the share that wallet had kept.
- **Profit, %** = profit / everything paid. For a period: gain / (value at its start + money added).
- **Asset**: the catalog's grouping (every issuer and chain of a share; a coin by its CoinGecko id). A chain's coin and its wrapped token
  are one. The stablecoin share of a strategy is one row at $1.
- **Real and test trades** are never summed. The page opens on the real ones when there are any.
- **What is deleted still counts**: a removed strategy stays in the filter, marked as deleted, and a removed wallet's purchases stay in every
  total. Only an owner who set history to be erased loses them ([ADR 0029](adr/0029-removing-keeps-history.md)).
- **Network fees** are shown beside profit and are not taken off it.

Every profit the engine gives uses this model: the page, the Telegram card, `GET /api/analytics` (`range=all` has the page's own totals; a
shorter range counts only what was bought in it) and the MCP tools `get_portfolio` and `get_analytics`. A test compares them
(`apps/server/test/portfolio.test.ts`).

## Prices by day

DefiLlama's `coins.llama.fi/chart`, by chain and address. Measured 2026-12-23 on the catalog's tokens: 168 of 192 have a history (Solana
44 of 47, BNB Smart Chain 96 of 116, Ethereum 28 of 29); what is missing is mostly shares listed in Asia. A request holds at most 500
points, so a history starts at most 500 days back.

The value now rests on the token's DEX price when it is believed ([ADR 0017](adr/0017-trusted-prices.md)); else on the share's price times
the shares per token, the asset's price or quotes, and the page says so; else on the last believed price. One that could not be renewed for a day (a share's: for a day of trading) is marked as old.

In order: DefiLlama's close, the market price this server saw that day, the last known price, the price paid in the last buy. A token
with prices for fewer than half of its days is named under the chart, and so is one without a price now.

## What it does not see

- Money or tokens sent out of a wallet are not sales: what was bought still counts as owned, also after "convert and send" or a
  strategy that forwards. Sales made outside the panel are not seen either.
- Kept stablecoins that a strategy later spends in a run of its own count twice: as kept and as bought.
- A share's split or a change of its multiplier is not applied to earlier buys.
- A buy without a recorded cost takes the price of its day. Without that price it is left out, and the page says how many were.
