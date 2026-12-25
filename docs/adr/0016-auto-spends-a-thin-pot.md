# ADR 0016: "auto" spends a thin pot on as many tokens as it is worth

- Status: accepted; the owner ordered it on 2026-12-22
- Date: 2026-12-22
- Scope: `maxAssetsPerBuy` "auto" in every execution mode; `engine/{allocator,execution-mode,scheduler,lane-waits,planner}.ts`
- Point 1 is changed by ADR 0024 (2026-12-25): "auto" counts only buys worth making. The rest stands
- Changes what "auto" meant in the adaptive and economy modes. A number, "all", `minTradeUsd` and every limit keep their meaning

## Context

On 2026-12-22 the owner sent $5 to a strategy with ten tokens at 10%, five on Solana and five on BNB Smart Chain. $2.48 reached BNB Smart
Chain and bought nothing: $0.50 a token against a smallest buy of $0.61 (network fee within 1%). "auto" is documented as dropping such a
share and buying the token first next time, but in the adaptive mode, the default, it kept every share in the pot instead. No ADR had
decided that. The owner's order: money moved to a chain must not lie there because it is spread too thin.

## Decision

1. **"auto" never holds a share for its size.** A pot worth at least one smallest buy buys as many tokens as it is worth now, those most
   behind first (equal ones in the basket's order). A pot below one smallest buy waits, as before.
2. **Both sides are written down, to the fraction of a cent** (a small weight's share of a small batch is less than one). What a token is owed was kept already; now a token that got more than its share is kept too, below
   zero, and gets that much less later. What is written adds up to zero, so the weights come back over the next deposits. Money of a
   token that can't be bought at all (policy "redistribute") goes to the others for good and is not held against them.
3. **A token that can't be bought now takes no place it can't use**: while what is due to it is below the smallest buy it is owed it, and
   above that its money is kept for it, as before (policy "keep", the venue's minimum of ADR 0013).
4. **A move between chains asks the same plan.** Money goes to a lane only when its pot, with this money less the most the move may cost,
   would buy at least one token. Until then it waits where it landed and says what it waits for.
5. **A pot that waits for its size says what to send**: chain, address and amount, with the split of a deposit over the lanes and the
   strategy's share of deposits counted in, and 5% of room for the network fee to move.

The fee limit, price checks, venue minimums and the daily cap are the same rules with the same numbers.

## Consequences

- Small deposits buy fewer tokens at a time, each a little larger; between deposits a token can be off
  its weight. The property test (random baskets and deposits) holds that to one largest pot plus two smallest buys, however many deposits
  came, and holds the ledger to what was really bought.
- With `maxAssetsPerBuy` "all" the shares are still kept: that is the setting for a basket that should buy everything together.
