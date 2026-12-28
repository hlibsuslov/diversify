# ADR 0008: A refused swap is tried another way within a time window, and the limits come in named modes

- Status: accepted
- Date: 2026-12-21
- Scope: `apps/server/src/engine/swap-retry.ts`, `executor.ts`, `scheduler.ts`, `asset-health.ts`, `chains/**` quoting,
  `packages/shared/src/protection.ts`, `limits.ts`
- Data: `docs/research/2026-12-21-execution.md`

## Context

A swap refused by our simulation or on chain ended the buy at its first attempt; one refused by Jupiter's simulation was repeated five times
with the same route. Every one of those buys went through later at the same limits. The most frequent stop was something else: a wallet
without SOL, asked again every ten minutes. Venues were compared by output alone, so a route could win by less than its extra gas.

## Decision

1. **A market refusal is retried in place, for a time rather than a count.** Tries are 3 s, 15 s, 1 min, 3 min, then every 5 min apart, until
   the strategy's `retryMinutes` (5 to 360, default 30) have passed. Other failures keep their five attempts.
   Waits for something else (emergency stop, locked vault, fee coin, a closed session) move the end of the window on.
   Retry pressed by hand starts a new window.
2. **Each try changes something**: a fresh quote; then without the venues that failed (at once when a venue failed by itself), left out for
   30 minutes, never for good; from the third refusal a smaller size, where ADR 0004's measurement proves one. It is chosen once and kept, and never so small that
   the fee passes its limit. Fees earlier tries paid count against that limit.
3. **Never**: slippage above the strategy's, a second signature for a sent transaction, a credit spent twice. When the window ends the money
   goes back to the pot and the token waits; the strategy is not paused.
4. **Premium and impact are waited out**, not counted as attempts: the token is held and checked again, 10 to 30 minutes at first, at most
   1 to 2 hours.
5. **Quotes are compared net of their network fee** when every fee is known. A quote older than 5 s is asked again before it is built.
   Every quote is held to our own prices, because a stale pool shows no impact against itself. An aggregator's may be below them by the
   impact limit; an on-chain one by the impact limit, plus the route's own pool fees (impact leaves them out), plus 1% for how far our
   price may be off (measured). On-chain quotes had no such check before, so this only tightens. A price older than 15 minutes counts as none.
   Without a price, a route found with venues left out, or on a DEX the strategy or its vault is held to, may pay at most the strategy's
   slippage (never over its impact limit) less than the best route of all. A pinned buy that fails this waits; it never moves to another DEX.
   An aggregator's quote without a price is replaced by the pools' own when they pay as much. Nothing else vouches for a Jupiter quote, so
   there an old price still counts, at the impact limit: it can only hold a buy back.
6. **Kept money waits for gas.** A batch of kept money alone is not planned while the wallet can't pay its fees.
7. **Protection modes** fill in limits the strategy already has. The mode is not stored: it is read back from the numbers, and numbers that
   match none are Custom. Saved strategies keep theirs. Choosing a network fee level no longer changes the fee limit or slippage.

| | Careful | Balanced | Persistent |
|---|---|---|---|
| Slippage | 0.5% | 1% | 1%, stocks 1.5% |
| Price impact | 0.5%, stocks 1% | 3% | 3% |
| Network fee | 0.5%, Ethereum 1% | 1% | 2%, Ethereum 3% |
| Stock premium | 1% | 2% | 3% |
| Keep trying | 10 min | 30 min | 60 min |

A basket with stocks and crypto uses the stocks' numbers. Balanced is what a new strategy already started with. Each number's reason is in
`protection.ts`. Persistent's 1.5% slippage and 3% premium are judgement between measured points, not measurements.

## Consequences

- A buy can stay open for up to `retryMinutes` before its money returns.
- A waiting or failed buy carries `limitHit`, `retry` and `swapFailure` (`limits.ts`): which limit, by how much, which program.
- The owner may end the wait of a failed buy ("Try now", the same run as "Buy now"): the token is looked at again at once, with the
  same limits and checks; the failure count stays. An API key's run does not end it (2026-12-28).
- Waiting never buys at a price outside the limits: a stock 4% over its share is refused in every mode.
