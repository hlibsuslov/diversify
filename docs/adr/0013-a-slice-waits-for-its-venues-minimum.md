# ADR 0013: A slice waits for the smallest order of the only venue that fills it

- Status: accepted for the branch; the owner confirms it with the merge
- Date: 2026-12-22
- Scope: `apps/server/src/engine/{venue-minimum,scheduler,executor}.ts`, `packages/shared/src/liquidity.ts` (`ordinaryRouteFills`)
- Extends ADR 0008 (legs held for their fee) to one more reason; the placement rules and every check on a buy stay

## Context

Batches of $3 to $10 over 8 to 19 assets make buys of about $0.32. Jupiter's order venue refuses an Ondo order under $1 ("Ondo swaps
have a minimum size of $1 USD") when the request names a wallet; without a wallet it still shows a price. Asked live on 2026-12-22 with a
public wallet as taker, nothing signed:

| | $0.35 | $0.99 | $0.999999 | $1.00, $1.01 |
|---|---|---|---|---|
| order venue: SLVon, TLTon | refused | refused | built | built |
| order venue: USOon | refused | not asked | not asked | not asked |
| ordinary route (Metis) | all three build and simulate: USOon at 0.1% impact, SLVon at 30%, TLTon at 91% | | | |

So the minimum is the venue's, not the token's: a token with a good pool is bought at any size, and one without can only be bought from
$1 up. Before, such a slice was refused by the price checks and tried again after each cooldown.

## Decision

1. **A slice waits** when its token has a venue with a smallest order (`minBuyOf`), that venue is on, the slice is below it, and the
   token's other routes are known not to fill it within the strategy's price impact limit. The other assets are bought as usual.
2. **Known means** a measurement up to 24 h old, or a refusal of the token's last buy up to 24 h old, whichever is newer. With neither, the
   slice is tried as before, and its refusal is what is then known. After a day it is tried again. Missing data never holds money.
3. **The share stays the token's** in every execution mode and under either policy for unavailable funds: a credit in the strategy's pot,
   kept for the token, like a leg held for its fee. It counts as held for catch-up. The wait says how much is there of how much is needed.
4. **The hold ends** when the money reaches the minimum, another route fills it, the venue is turned off, or the strategy can't use the venue
   (it forwards only directly, or a cap of the owner's is under the minimum).
5. **Margin.** A slice is planned from 5% above the minimum ($1.05): the venue values the order by its own price, and money in another
   stablecoin is converted first. What a conversion gave back is bought from 2% above it ($1.02). Each input asset is a swap of its own and
   has to reach the minimum by itself. A slice cut for a thin token (ADR 0004, 0008) is not cut below it.
6. Holding only decides whether to wait. A buy still needs a fresh quote that passes every check.

## Consequences

- A token at 5% of $5 deposits is bought about every fifth deposit. Its weight is off by less than one such buy meanwhile.
- A paused strategy keeps this money in its pot; closing the strategy releases it with the rest.
- What another lane is owed (`docs/CHAIN_LANES.md`) is planned without this rule: the money waits on the lane it arrives at.
