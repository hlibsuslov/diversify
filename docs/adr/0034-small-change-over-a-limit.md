# ADR 0034: Small change over a limit, and a share's price vouches for a thin pool

- Status: accepted; the owner asked on 2026-12-28 to look at the buying policy again and make it softer for small buys
- Date: 2026-12-29
- Changes: placement rules 4 and 5 of `AGENTS.md` (ADR 0002, 0003); ADR 0024 point 1. ADR 0004 (thin tokens in slices) and 0016 (the ledger) stay
- Scope: `packages/shared/src/{soft-limit,placement,placement-compare,liquidity}.ts`; `apps/server/src/engine/{buy-checks,executor,execution-mode,fees,scheduler,allocator}.ts`;
  `POST /api/strategies/:id/next-split`

## Context

Buys here are $3 to $10 split over a basket, so one buy is $0.10 to $1.20. The limits are percentages chosen for larger buys. In the 30 days to
2026-12-28 they refused buys over fractions of a cent: a network fee of 1.13% against 1% on $0.15 (11 refusals, each over by about $0.0002) and an
impact of 3.61% against 3% on ASMLon (under $0.001). Placement called four stocks of the two live baskets not buyable for the size of their pools
alone, while a quote filled the buy at the share's own price. And "auto" (ADR 0024) bought 3 of 15 tokens with $5 on BNB Smart Chain to save $0.032.

The same limits also refused what they are for: quotes that lose 98 to 99%, ASMLx at $0.23 for $1.34, Vx 6.7 to 11% under our own price.

## Decision

1. **A percent limit may be passed by small change: at most $0.01, and at most half of the limit.** One rule, `softLimitPct(limit, buy)` =
   min(1.5 × limit, limit + $0.01 / buy). A 3% limit is 4.5% on $0.30, 4% on $1, 3.1% on $10. A buy whose dollar value isn't known has no slack.
2. **Where it holds.** The placement cost limit, with every reader of it (ranking, comparison, the measuring queue, the liquidity grade, a
   basket's advice). For an automatic buy, right before it: price impact, the check against our own prices, the network fee or the buy's share
   of a shared fee budget. A refusal still names the owner's limit.
3. **Where it doesn't.** The premium over a share's price, slippage and the route's minimum, halts, reference checks, a wrong number of shares, the
   owner's `minLiquidityUsd`, conversions, manual buys, gas refills. A buy that turns out to need an approval of its own still waits for the one it
   was planned with. Plans keep the plain limit: the slack is for what changes between the plan and the buy.
4. **A share's price vouches for a thin pool.** The trust floor of rule 4 also passes when the quote at the buy's size is within 3% of the share's
   current price, either way. That price comes from outside the pool, so nobody moves it by trading there. The text says so: "Fills $5.00; pools
   $7k, at the share price". A coin has no such price and keeps the $50,000 floor; so does a stock whose reference is missing or whose market is closed.
5. **"auto": a fee of a cent or less is worth paying.** A buy counts when its fee is at most a quarter of the limit, as before, or, where the fee is
   at most $0.01, when the buy is within the whole limit and at least $0.10. The ten cents keep dust out on Solana, where the limit alone allows
   buys of $0.05. No limit is raised.
6. **`next-split` says what the next batch buys**: with the fee minimum, the buys worth making, the shared budget and the ledger, as the scheduler
   splits it. Before, it showed 7 tokens for a batch that bought 2. A basket on several chains is still split by weight alone there.

The venue's smallest order (`venue-minimum.ts`) and the cut to the measured depth (ADR 0004) stay strict: they hold money back for a better fill and refuse nothing.

## Before and after

**Placement, measured**: live quotes of $1 and back on 2026-12-28 at 23:23 UTC; pools as the catalog had them that evening.

| Token | Pools | One way | Off the share | Before | After |
|---|---|---|---|---|---|
| MUB (BNB) | $24k | 0.26% | +0.02% | refused: pools | passes |
| TSMx (Solana) | $7k | 1.30% | +0.07% | refused: pools | passes |
| LLYx (Solana) | $246 | 0.78% | +0.83% | refused: pools | passes |
| Vx (Solana) | $723 | 1.05% | +0.01% | refused: pools | passes |
| ASMLx (Solana, an alternative) | not noted | 2.35% | +4.9% | refused | refused: cost |

Titans 15 BSC: 14 of 15 tokens passed, now 15. Titans 15 (Solana): 12 of 15, now 15 (AVGOx, refused that evening on a stored 1.8%, was 0.21%
when measured again and is counted as passing in both). ASMLon passes from $1, where a market maker fills it at 0.16% there and back; its $0.15 share
of a $5 batch goes through pools at about 3.4% and stays refused by placement.

**How many tokens "auto" buys, computed** with the engine's own `splitBatch` and `owedAfter`: the weights of the Titans baskets, 60 equal deposits, fee
limit 2%, the fees of the live buys (BNB Smart Chain $0.0064, Solana $0.00095, Ethereum $0.029 a buy).

| Chain, deposit | First batch | Every token bought by deposit | Fees of the deposits |
|---|---|---|---|
| BNB Smart Chain, $5 | 3 → 8 | 9 → 3 | 0.37% → 1.31% |
| BNB Smart Chain, $10 | 6 → 12 | 5 → 2 | 0.33% → 0.86% |
| Solana, $5 | 12 → 15 | 2 → 1 | 0.25% → 0.28% |
| Solana, $10 | 15 → 15 | 1 → 1 | 0.14% → 0.14% |
| Ethereum, $5 | 1 → 1 | 25 → 25 | 0.58% → 0.58% |
| Ethereum, $10 | 1 → 1 | 25 → 25 | 0.29% → 0.29% |

The price of the wider batch is $0.047 of a $5 deposit on BNB Smart Chain. Both live Titans strategies buy "all", which this point doesn't touch.

**The engine itself, on the simulator with moves between chains** (`scenarios/month.test.ts`), 20 or 30 days of $10 a day:

| | Transactions | Costs of the deposits | Furthest token off its weight at the end |
|---|---|---|---|
| 20 tokens, 30 days | 255 → 375 | 0.48% → 0.72% | 3.0 → 3.0 points |
| 55 tokens, 20 days | 607 → 730 | 0.69% → 1.06% | 2.2 → 2.2 points |

For a wide basket this gives back about two thirds of what ADR 0024 saved in fees: $0.037 of a $10 deposit into 55 tokens. In return BNB Smart Chain buys 8 or 9 of its
17 tokens a day instead of 2 or 3.

## The worst case

- **One automatic buy** can lose at most $0.01 more on price and $0.01 more on the network fee than before: two cents. Impact and our own price
  measure the same loss, so they don't add up.
- **A batch**: both parts are also at most half of their limit. $5 over the Titans weights at 3% impact and 2% fee: at most $0.075 and $0.05 more.
  $10: $0.12 and $0.095. The fee part goes to the network, not to whoever gave the quote.
- **A false quote** gets that cent and nothing else: the minimum output, the slippage, the pinned contracts and the check of what is signed are the same.
- **A thin pool** can now be recommended. Whoever owns it can quote the share's price while it is measured and another one at the buy. The buy is then
  held to the same impact limit, our own price, the premium limit and the minimum output as any other. What is left is getting out: a pool of $723 fills a
  few dollars, not a position of hundreds. A token's profile shows up to which size it was tested, and buys above it are cut (ADR 0004).

## How it was checked

`soft-limit.test.ts` (the refusals of the 30 days, both ways; the slack in cents over limits from 0.05% to 50% and buys from $0.01 to $100,000; every
reader of the cost limit agrees at every size and cost), `fewer-larger.test.ts` (the ledger's properties hold with the new count), `next-split-batch.test.ts`
(the preview against the batch planned right after it; 5 of its 6 cases fail on the code before), `fee-floor.test.ts`.
