# ADR 0003: Liquidity is proven by an executable quote at the buy's size

- Status: accepted
- Date: 2026-12-17
- Scope: `packages/shared/src/liquidity.ts`, `packages/shared/src/placement.ts` (rule "liquidity"), the liquidity queue, the panel's
  liquidity chip and basket advice
- Evidence: `docs/research/2026-12-17-liquidity.md`

## Context

ADR 0002 ranked a token's markets partly by pool size: pools of at least $50,000 and 100 times one buy, or a market maker's quote.
Measuring 127 stock tokens, 30 crypto and gold tokens and the methods of CoinMarketCap, Kaiko and Coin Metrics showed that pool
size predicts the cost of a buy badly in both directions: concentrated liquidity, proprietary AMMs and market makers fill 10 to 40
times more than pools suggest (NVDAx on Solana at $50k: TVL predicts 3.7%, the quote was 0.17%), while pools against a meme coin
fill nothing (NVDAon on BNB: $161k of pools, 98% against one meme coin, 3.5% at $1k). The 100× multiple had no derivation behind it.
Ondo on Solana has no pools at all and fills $10k through market makers.

## Decision

1. Depth is proven only by an executable quote at the buy's size (any venue). A quote below the buy's size proves nothing about the
   buy: the rule reads "unknown" and the token is measured at that size.
2. Pools are a trust floor, not a measure: only pools against stablecoins and major coins count (`TokenMarket.poolsUsd`), at least
   `minLiquidityUsd` ($50,000), or a market maker quotes the token. The 100× multiple is gone.
3. The cost of a buy is the larger of half the quoted round trip and the buy's own price impact: a DCA only buys, and thin markets
   are asymmetric.
4. One profile per token: cost at $10, $100, $1,000, $10,000; "comfortable up to" the largest size within 0.5% one way (about ±1%
   depth) with every smaller size within it too; "tested up to"; a grade at the buy's size (deep, ok, thin, none, closed,
   unknown). Pool size and volume are shown as context and never graded. Old measurements are shown, never graded.
5. (Amended by ADR 0007: priorities, a budget per provider, refresh by class, stocks at any hour.) Looking is measuring: the asset finder and the basket editor queue a measurement for tokens never measured or measured more than
   6 hours ago; enabled strategies' tokens are re-measured every 12 hours; tokenized stocks only in the US session. There is no
   "check" button.
6. Advice never changes a weight: a buy above the comfortable size suggests buying more often or capping one buy; a buy above the
   limit suggests a lower weight or another issuer; a buy below the network-fee minimum suggests buying less often.

## Consequences

- Recommendations need fresh quotes; the queue spends venue quota (Jupiter free tier about 0.5 requests a second, shared with
  buys), so it yields to buys, paces itself and backs off.
- Market makers quote with last look and minimum sizes: a quote is not a fill. Real fills are not yet compared with quotes.
- Grades sit near thresholds can flip between measurements minutes apart (0.04 to 0.25 points measured); a median of several
  measurements is the next step.
