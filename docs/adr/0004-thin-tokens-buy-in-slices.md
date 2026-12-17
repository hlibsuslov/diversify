# ADR 0004: A thin token is bought in slices, at the depth its last measurement proves

- Status: accepted
- Date: 2026-12-18
- Scope: `packages/shared/src/liquidity.ts` (`liquidityCapUsd`), `apps/server/src/engine/executor.ts` (sizing),
  `apps/server/src/engine/limits.ts`, `apps/server/src/engine/liquidity-pace.ts`, `apps/server/src/engine/scheduler.ts`
  (kept money of a token)
- Builds on: ADR 0003 (liquidity is proven by an executable quote at the buy's size)

## Context

ADR 0003 measures every basket token at $10, $100, $1,000 and $10,000, but the measurement only advised: a buy was sized by the
basket's weight alone. When one buy was larger than the token's market could take, the live quote went over the strategy's price
impact limit and the buy was refused. Its money went back kept for the token (policy "keep"), the token was set aside for 15
minutes to 6 hours, and the kept money was then spent at once together with the token's next share. Every refusal made the next
attempt larger, so a thin token (a stock token on a chain where it trades thinly, a small-cap coin) could fall further behind its
weight with every batch and never be bought.

## Decision

1. Before a strategy's buy of a basket token is quoted, the executor reads the token's last measurement. When it is at most 24
   hours old and the measured size covering the buy costs more than the strategy's own price impact limit (`maxPriceImpactBps`;
   the cost is ADR 0003's: the larger of half the round trip and the buy's impact), the buy is cut to the largest smaller measured
   size that stays within that limit. A size the venue didn't answer is not a failure; a size that doesn't fill is.
2. The cut is never smaller than the smallest buy whose network fee fits the strategy's fee limit (rounded up to the cent), and it
   is not made when that fee can't be estimated. A buy of a shared fee budget keeps its allowance and is cut to the depth.
3. Nothing is cut without data: no measurement, an old one, or none that covers the buy and fails. Nothing smaller passes: no cut
   either. The cut only ever makes a buy smaller; the live quote checks (impact, liquidity, reference price, fee) still decide.
4. What the cut leaves is returned on confirmation through the existing settlement ("left over after a smaller buy",
   `settleUnspent`): kept for the token under policy "keep", free for the pot under "redistribute". No new money state.
5. After a cut, the token's kept money waits 30 minutes (`LIQUIDITY_PACE_MS`) before its next slice, so the pool's price settles
   back and a slice is not quoted against the price the previous one left. The strategy's other buys go on. "Run now" doesn't wait.
6. Weights never change. A thin token runs below its weight for a while and catches up slice by slice; the basket editor's advice
   (ADR 0003) says when a weight is more than the token can take.

## Consequences

- A thin token is bought at most at its proven depth per slice, every 30 minutes at most, instead of not at all.
- How quickly it catches up depends on its measured depth and the measurement's age: tokens of enabled strategies are measured
  every 12 hours, so a cut usually reads a measurement under a day old.
- Conversions (a stock bought through USDC), cash legs and gas top-ups are never cut.
- Not done: comparing fills with measured quotes, and a median of several measurements before a cut (ADR 0003's next step).
