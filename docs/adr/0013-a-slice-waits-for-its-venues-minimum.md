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

**The rule.** When the only venue that fills a token takes no order under $1, the token's share of each deposit is kept for it in the pot
until it makes up such an order, and the other assets are bought as usual. The money is never held on a guess, never goes to another
token, and is spent as soon as it is enough or another way to buy the token opens.

How the engine applies it:

- **Per token and coin.** Every coin a deposit came in is a swap of its own, so only the part under the minimum waits; what is already kept
  counts towards it. Idle money stays under the sum of those minimums (a test with random coins, weights and deposits holds it to that).
- **Known** means a measurement, or a refused buy of about this size or smaller under at least this strategy's limit, up to 24 h old. With
  neither, the slice is tried. A refusal for the share-price premium says nothing about the route.
- **Kept while owed.** Through a rotation, as long as any of its baskets lists the token, and through an edit of the basket, as long as the
  token's own weight in the whole basket stays, also while the buy it made up is unsigned. A token no basket lists any more frees its
  money at once, an edit that lands while a batch is planned included. Another wallet or policy for unavailable funds frees it.
- **It ends** when the money is enough, another route fills it, the venue is turned off, the strategy can't use the venue (it forwards only
  directly) or a cap of the owner's is under the minimum. When what is left of today's cap is under it, the buy waits for the next UTC day.
- **Margin.** Planned from $1.05: the venue values the order by its own price, and other stablecoins are converted first. What a conversion
  gave back is bought from $1.02. A slice cut for a thin token (ADR 0004, 0008) is not cut below it.
- Kept money counts towards the most tokens per batch: tokens over it wait for the next tick.
- A buy still needs a fresh quote that passes every check.

## Consequences

- A token at 5% of $5 deposits is bought about every fifth deposit. Its weight is off by less than one such buy meanwhile.
- A paused strategy keeps this money in its pot; closing the strategy releases it with the rest.
- What another lane is owed (`docs/CHAIN_LANES.md`) is planned without this rule: the money waits on the lane it arrives at.
