# ADR 0028: debts between lanes are netted over all lanes, and USDT against USDC while both hold their peg

- Status: accepted. The owner left the decision to the orchestrating agent on 2026-12-25 ("decide yourself"), which took it
- Date: 2026-12-25
- Scope: `packages/shared/src/lane-netting.ts`, `apps/server/src/engine/{lane-netting,lane-funder,prices}.ts`
- Amends ADR 0011, point 7: netting is no longer between two lanes and one coin only. Its other points stay
- Keeps: ADR 0005 (the owner's approval of a first live transfer), ADR 0006, every money rule and every limit. No rule of `AGENTS.md` changes
- Proposal and measurements: `docs/design/lanes-faster-cheaper.md`, B1 and B2

## Context

What two lanes owed each other in the same coin was settled in the books before anything was quoted (ADR 0011, point 7). Two cases
were left to paid transfers:

- **A debt that passes through a lane.** Solana holds $10 for BNB Smart Chain, BNB Smart Chain holds $10 for Ethereum: two transfers,
  where BNB Smart Chain could keep its own $10 and Solana's go to Ethereum.
- **The coins an owner really holds.** USDC on Solana and USDT on BNB Smart Chain owe each other, and nothing was netted: an owner who
  followed the panel's "split your deposit" advice paid for a transfer each way.

USDT against USDC was refused because it "would move value between lanes at a rate nobody quoted".

## Decision

1. **Debts are netted over all lanes of a strategy.** A lane that holds money for a second lane while a third holds money for it
   keeps its own, up to the smaller sum, and the third lane's debt is pointed at the second. Two lanes that owe each other are the
   same rule with the third lane being the second; a circle of three closes in two such steps. Each lane's balance of what it owes
   and is owed stays what it was, to the unit.
2. **USDT cancels USDC at face value, only inside a band of 0.25%, and only by two sources.** For each coin, on the chain it sits
   on: at least two sources each read at most 15 minutes ago and each within 0.25% of $1 (the believed pools' price of ADR 0017, and
   DefiLlama's price asked for the netting, by its own time and confidence), and no source heard in the last day outside the band
   (CoinGecko's price of the asset and executable quotes, where stored, speak here too). The two coins' worst readings must also be
   within 0.25% of each other. A believed price alone is not enough: it may rest on one pool (Ethereum's USDT on 2026-12-25: a pool
   of $1,232, DexScreener `tokens/v1`), and "believed" means within 25% of a witness, which is no peg. A source that is missing, old
   or unsure means no netting across coins; the same coin is netted as before, without a price. The sources' own noise can switch
   it off for a round; a false "pegged" is what must not happen. Face value is what every other sum of the books uses: a deposit is
   split by it. NOT VERIFIED: DefiLlama could not be reached from the build machine; its answer is parsed by the code that already
   reads it for ADR 0017.
3. **Why 0.25%.** It is just above what the price source itself wanders on a quiet day: six readings of the two coins on the three
   chains on 2026-12-25 (DexScreener, `tokens/v1`) lay between $0.9985 and $1.0004, 0.19% apart at most. It is half the default
   bridge fee limit (0.5%), so the netting never shifts more value between two lanes than one transfer of the same money may cost.
4. **What the edge of the band costs.** Nothing leaves the owner's wallets and no fee is paid. The lane that keeps the cheaper coin
   holds up to 0.25% less than its share of the netted sum, the other as much more: $0.025 on $10, $2.50 on $1,000. The next
   deposits bring the weights back, as after any drift (`catchUpBps`). The two transfers it replaces cost $0.02 to $0.07 each plus up to 0.22% (the route model, 2026-12-17).
5. **A lane keeps the coin it holds.** Netting changes no credit's wallet or coin. The money a lane keeps is in a coin the strategy
   takes deposits in, on that lane's own wallet, next to the lane's own part of the same deposit, which it spends already. A token
   quoted only against USDC on Solana is bought from USDT through the conversion a USDT deposit there already takes
   (`engine/conversion.ts`).
6. **What netting never does.**
   - It signs nothing and moves nothing. It needs none of the switches for moves and is no approval: a strategy's first live
     transfer still waits for the owner's approval of its exact quote (ADR 0005), whatever was netted before.
   - It never adds a debt: no lane owes more or is owed more than before, the debts are never more in number, and a debt that is
     pointed at another lane stands for two that existed. A debt is pointed on whole, or into a debt its lane already has to the
     same lane: never cut in two, since each half could be below the smallest sum a transfer carries and money that would have
     moved would wait. Measured, the rule costs nothing (the tables of `docs/design/lanes-faster-cheaper.md` did not change).
   - It nets only between chains the strategy's baskets have at that moment, read in the same transaction: what is owed to a chain
     that left is freed where it sits by the funder, not pointed anywhere.
   - It leaves alone what is in a transfer or a proposal, in a batch, kept for a token or set aside as dust. Real and test money
     never meet. A strategy whose "Moves between chains" is off, or the emergency stop, means no netting.
   - A credit the books find by its origin (a refund, a withdrawal's change, a conversion's output, a key's funding) is given back
     whole or not at all, and is never pointed at another lane.
7. **One database transaction per strategy**, read and written inside it. A restart in the middle leaves the books as they were; a
   second engine on the same database waits for the first and finds nothing left to net.
8. **Freeing never fails on what netting left.** A deposit may come to have a part owed to a lane it once had freed; freeing it
   again marks it with the credit's own id, so the owner's switch "Moves between chains" always turns off, and the funder frees
   each strategy by itself.
9. **The owner is told.** Each netting is one line in the activity log, in the panel's languages: who kept what, and which debt
   now goes where. A deposit's split shows the kept part as waiting to be bought where it landed and the rest as owed to the lane
   it is now meant for.

## Options considered

- **Positions computed in one pass, payers matched to receivers** (the proposal's wording): the same end state, but it rewrites
  every debt at once. Cancelling one debt against one other, step by step, keeps each step small enough to check and never
  leaves more debts than it found.
- **A rate between the coins instead of face value**: the books would then hold a sum no deposit brought. Inside the band the
  difference is under the cost of asking.
- **A wider band, or none**: in a de-peg a lane would be given the weaker coin for the full value of the stronger one.

## Consequences

- Fewer transfers and less money waiting; the figures, measured on the scenario engine, are in `docs/design/lanes-faster-cheaper.md`.
- A lane may spend USDT where a transfer would have brought it USDC, or the reverse.
- Sums below a millionth of a dollar (BNB Smart Chain's coins have 18 decimals) are not netted and stay owed.
