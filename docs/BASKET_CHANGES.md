# What happens when you change a basket

You can add a token, take one out or change the weights of a basket at any time. Nothing is ever sold: diversify only
decides where new money goes. This page says what changes, and when.

## When a change applies

- From the next batch. A batch writes its buys (token, amount, split) the moment it spends the pot, so buys already
  planned keep the split they were planned with.
- A buy that is not signed yet, for a token the basket no longer has, is cancelled and its money goes back to the pot.
  The next batch spends it on the basket as it is now. A buy that is signed or sent finishes.
- Every saved change is kept: *Basket changes* in the strategy shows what the basket held before and after.

## Catch-up speed

Each strategy has a **catch-up speed** (*Catch up* in the strategy's batch settings, `catchUpBps` in the API). It decides
how much of each batch goes to the tokens furthest below their target weight; the rest is split by the weights.

| Setting | `catchUpBps` | Each batch |
|---|---|---|
| Off | 0 | split by the target weights, whatever you hold |
| Gently | 3000 | 70% by the weights, 30% to the tokens under target |
| Fast | 10000 | all of it to the tokens under target, until they reach it |

Any value from 0 to 10000 works through the API. New strategies start at Off. Strategies saved by an earlier version
keep the split they had: `rebalance: "drift"` became Fast and `rebalance: "weights"` became Off. `rebalance` is still
accepted and returned for older clients (`"drift"` is any speed above 0).

What you hold is what this strategy bought, at today's prices. The target of a token after a batch is its weight times
everything held plus the batch; how far a token is below that decides its share of the catch-up part.

A batch buys at most *Most tokens per batch* tokens (`maxAssetsPerBuy`), the ones with the largest shares. With fewer
than the basket holds, Off buys the same highest-weighted tokens every time; choose Gently or Fast so the others get
their turn. "all" gives every token its weight's share of every batch: a share too small to be worth its network fee is kept in
the pot for that token and bought once what is kept for it is.

No buy is smaller than the fee limit allows: one buy's network fee over *Highest fee share* (`maxFeePct`). A $4.40 batch
with a $0.024 fee and a 2% limit makes at most three buys of $1.20 or more, so the smallest shares are left out. Blank
(`"auto"`) *Most tokens per batch* means as many tokens as are worth making: buys whose fee is at most a quarter of that limit ($4.80
here, so this batch buys one token) or at most $0.01, or one token when the batch pays for none (ADR 0024, 0034). With Off, a token left out is owed its share by
weight and goes first in the next batches, so over time every token gets its weight; Gently and Fast need no such
memory, as what you hold already shows what is missing.

## Examples

You hold $500 of A and $500 of B (50/50), and change the basket to A 37.5%, B 37.5%, D 25%. Batches are $10.

- **Off:** every batch buys $3.75 A, $3.75 B, $2.50 D. D reaches 25% of the whole only slowly, as new money outweighs the
  old.
- **Gently:** D gets $4.75 of each batch, A and B about $2.63 each. Every token keeps being bought.
- **Fast:** the next 33 or so batches (about $330) go to D alone, then the split follows the weights.

Raising a weight works the same way: the token is under its new target and catches up. Lowering a weight makes a token
over target: it is bought less (Gently) or not at all (Fast) until the others catch up. It is never sold.

## A token taken out of the basket

- It is never bought again, and what the strategy bought of it is not sold.
- It still counts in what you hold, with a target of 0%. The remaining weights are measured against the whole
  portfolio: a token is under target while its share of everything held, the removed token included, is below its
  weight. Adding the token back continues the same position.
- In the strategy's *Holdings vs targets* it is listed as *Removed, kept, not bought*.

## Rotations

A strategy that rotates between baskets catches up within the active basket only: the tokens of the other baskets wait
for their turn and do not count. Moving to the next basket is not a basket change.

## See it before and after saving

- The basket editor shows, for each strategy that buys the basket, where its next buys would go with what it holds now
  and the weights in the form, before you save.
- *Holdings vs targets* in the strategy lists each token's target, its share now, its share of the next buy and a note
  (on target within 2 points, under and catching up, over and buying less, removed and kept), with the next buy's
  amount and a rough count of buys until every token is on target. The count assumes prices stay where they are.

The API behind both is `POST /api/strategies/:id/next-split` (read-only, allowed for every API key scope).
