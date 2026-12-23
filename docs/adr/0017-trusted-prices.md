# ADR 0017: a DEX price counts only when a pool and an independent source agree

- Status: accepted; the owner ordered the repair of the price system on 2026-12-23
- Date: 2026-12-23
- Scope: every token on Ethereum, BNB Smart Chain and Solana; `packages/shared/src/price-trust.ts`,
  `apps/server/src/tokens/{catalog,providers/dexscreener}.ts`, `engine/{prices,buy-checks,scheduler,portfolio}.ts`, `market/*`; migration v30
- Keeps: the placement rules, the premium check (ADR 0010), how a buy's size and minimum are set (quotes only)

## Context

On 2026-12-23 $0.82 of TSLAB (Tesla by bStocks, BNB Smart Chain) was shown as $5,663.67: the token's stored price was $2,725,687.54, the
share's $393. Contract, decimals (18) and multiplier (1) were right, and DexScreener reported the pool as it is. The causes, in order:

1. Someone opened one-sided Uniswap v4 pools of an unknown coin, DDD, against dozens of bStocks at an extreme price. The TSLAB one held
   0.0000006449 TSLAB ($0.0003) and 29,999 DDD, and "$29,973 of liquidity", nearly all of it the DDD.
2. DexScreener's batch answer (`tokens/v1`) has exactly one pair per token, and not its deepest: it gave this pool over one with $2.07M
   against USDT, and which one it gives changes by the hour. The code took it for the deepest.
3. Nothing looked at the other coin of the pair, nothing compared the price with another source, and the share's price was in the same row.
4. The price was then copied: to the portfolio, the weights, profit, the split of the next batch, buy checks, and the day's close.

It was not one token: of 1,554 tokens with an independent price 127 were more than twice off and 75 more than ten times
([the measurement](../research/2026-12-23-price-sources.md)). Nor is another source right by itself: CoinGecko's GALA is another contract
than the old copy on Solana, DefiLlama prices some tokens per share, and its price of OPENAI was a third under a market that traded $385k that day.

## Decision

1. **Four prices, kept apart.** The share's reference price (`stock.referencePriceUsd`, `quote`); the token's DEX price
   (`market.priceUsd`); what a buy and a sale were quoted at (the liquidity measurement); what a holding counts as (`storedPrice`). `GET
   /api/tokens/:chain/:address` gives the last two as `pricing`.
2. **One gate.** `TokenCatalog.refreshMarket` is the only writer of a DEX price, and `judgePrice` decides. `market.priceUsd` is a believed price
   or null, so limits, fees, weights, history and screens can't meet another.
   - `confirmed`: a pool and an independent source agree. Pools against a stablecoin or a major coin (by address) come first; the price is the
     middle of their money, so no pool under half of it moves it.
   - `pool_only`: no other source, and such pools hold at least $1,000 on their thinner side. Or DefiLlama alone contradicts a
     busy market: $10,000 on the thinner sides, 90% of it at one price, and more than that traded in the day.
   - `conflict`: such pools and the sources contradict each other. No price.
   - `unproven`: only pools against unknown coins, or next to empty ones. No price.
3. **Independent sources, best first**: the share's price × shares per token, only when that count was read; CoinGecko's price of the asset by its contract; DefiLlama's price of the
   token; executable quotes both ways, heard only where the others are silent, because they come out of the same pools.
4. **"The same price" is within a quarter**, measured: the honest pools end at 20% and nothing lies up to 25%. It widens with the age of the source
   (a coin 10% × √hours, a share 2.5%), to twice at most. A price is never compared with the token's own past, so a crash or a rally passes.
5. **The pair of the batch answer is only a first guess.** When it isn't believed DefiLlama is asked, then the token's own pool list is read
   (20 a round at most). A token whose list wasn't read keeps its last price, which ages, and stays due.
6. **A holding without a believed DEX price** counts at the independent price while the sources agree, else at the last believed one, marked old, else it
   has no value. The answer says which (`priceBasis`). Limits and buys never use these.
7. **A buy waits while the price is in conflict** (`independent_price`, tried again later), through every venue. A price that is merely missing blocks what it blocked before.
8. **A pool is worth what it holds at the believed price**, never more than claimed; one away from that price doesn't count in `poolsUsd`.

## Migration v30

Prices stored before were never checked, so the pairs' figures are emptied and every token is asked for again, those in use in the first round. The closes
this server noted from them (`price_days`, source `own`) are deleted; DefiLlama's stay. Buys, deposits, settings and strategies are not touched. The tables only grow by one,
so going back means restoring the copy made before the update, or `PRAGMA user_version = 29`.

## Consequences

- A thin token nobody else prices has no DEX price now. The panel says so instead of showing one.
- A false price against a stablecoin, with $1,000 of real money on both sides and no other source, still passes: it is `pool_only`, and says so.
- For some minutes after the update prices are missing until they are read again.
