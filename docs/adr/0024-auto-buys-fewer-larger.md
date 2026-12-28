# ADR 0024: "auto" counts only buys worth making

- Status: accepted; the decision was delegated by the owner on 2026-12-25. Point 1 is changed by [ADR 0034](0034-small-change-over-a-limit.md): a fee of
  a cent or less is worth paying within the limit. The figures below are of the rule before it
- Date: 2026-12-25
- Scope: `maxAssetsPerBuy` "auto" for real money with the catch-up off (`catchUpBps` 0, the default), in every execution mode; `engine/{allocator,execution-mode,scheduler}.ts`
- Changes ADR 0016 point 1: how many tokens "auto" buys with a pot. Its ledger (point 2), the tokens that wait (point 3), the rule for
  moves (point 4), "all", a number, `minTradeUsd` and every limit keep their meaning

## Context

Since ADR 0016 "auto" buys as many tokens as pass the fee limit. That never breaks the limit, and it spends most of it: $10 a day into
55 tokens made 1,113 transactions a month and paid 1.02% of the deposits in network fees (`docs/research/2026-12-24-scenarios.md`,
section 3). A buy of $0.04 to $0.30 is also a quote, a rate-limit slot and, on a real route, a fixed cost. Section 8 of that research
proposed a count that weighs it.

## Decision

1. **A buy is worth making when its network fee is at most a quarter of the fee limit** the mode plans with (0.5% at a limit of 2%;
   economy plans with half the limit, so an eighth of it). "auto" buys as many tokens as are worth making, those most behind first.
   Each token is counted by the fee of its own route, as before.
2. **A pot that can't make one such buy buys one token, within the whole limit.** A pot below one smallest buy waits, as before. So
   every pot that bought under ADR 0016 buys now, on the same tick, and spends all of itself; only the count of tokens differs.
3. **Where the chosen tokens can't be bought now** (a venue's smallest order, an account's rent, a market that is closed), the pot is
   planned by the count of ADR 0016 instead. No pot waits that would have bought.
4. **A move between chains asks what it asked.** Points 2 and 3 make "would buy at least one token" the same question with the same
   answer, and the figure a waiting pot names is the smallest buy, not a quarter-fee buy.
5. **The ledger keeps the weights.** A token left out is owed its share and goes first when its turn comes; one that got more gets
   less later (ADR 0016 point 2, unchanged).

6. **Only with the ledger.** With a catch-up speed above 0 there is no ledger: the holdings are the memory, and a pot that makes one
   buy worth making would give it to its heaviest token every time (80% / 20%, $10 a batch on Ethereum, catch-up 10% or 30%: the
   light token had nothing after 365 batches; found in review on 2026-12-25). So a strategy with a catch-up speed counts as ADR 0016
   has it, unchanged.

No fee limit is raised: a buy planned at a quarter of the limit is checked by the executor against the whole limit, as every buy is.

## How it was checked

`apps/server/test/fewer-larger.test.ts`, on the fees of the research (a buy costs $0.00085 on Solana, $0.0061 on BNB Smart Chain,
$0.0288 on Ethereum; limit 2%):

- $10 a day into 55 equal tokens on three lanes (27 / 17 / 11) for 180 days: fees 1.04% of the deposits before, 0.63% after; 1,096
  buys a month before, 896 after. The longest a token went without a buy: Solana 1 day (as before), BNB Smart Chain 17 days (3
  before: it buys 2 of its 17 a day where it bought 10), Ethereum 20 days (20 before: it buys one token a day either way).
- 60 random baskets of 55 to 60 tokens, weights up to 20 to 1, $2 to $100 a day varying by half, 120 to 360 days: every pot that
  could pay for one smallest buy bought; what was bought and what is owed add up to each token's share; no token was ever owed more
  than 0.6 buys worth making (the bound held is 2); none waited longer than 1.4 times what its own share takes to add up to one
  such buy (the bound held is 3). In days that is up to 215 for a token with a twentieth of the largest weight on a lane that gets
  $0.20 a day: its share is a buy's worth once in five months, with this rule or without it.
- Weights down to 1% (60 random baskets of 2 to 13 tokens, one of them at 1%, a year or as long as its share needs for three
  buys): the 1% token was bought in every run and never owed two buys.
- With a catch-up speed (10%, 30%, 100% and random ones; 80 random baskets with a 1% token, a year of daily batches, prices moving up
  to 4% a day either way): every batch is the one ADR 0016 makes, leg for leg. ADR 0016 itself, with no ledger, leaves a light token
  out for the year in 8 of those 80 runs (its share stays under the smallest buy and the catch-up is gentle): not changed here.
- The engine itself, on the simulator with moves between chains (`apps/server/test/scenarios/month.test.ts`): $10 a day from Solana
  into 55 tokens for 20 days, 744 transactions and 1.26% of the deposits in costs before, 607 and 0.69% after; 49 of the 55 tokens
  bought by day 20 where it was 55 (Ethereum's lane gets a transfer every fourth day and buys one of its 11 tokens with it), the
  furthest token 2.2 points from its weight where it was 0.5. $10 a day into 20 tokens for 30 days: 390 transactions and 0.86%
  before, 255 and 0.48% after; 0.02 points off before, 3.0 after.
- One deposit into 55 tokens (`scenarios/matrix.test.ts`): 5 / 27 / 40 / 46 / 55 tokens from $2 / $10 / $50 / $100 / $1,000 on Solana,
  where it was 22 / 27 / 49 / 55 / 55.
- `apps/server/test/lanes/thin-pot.test.ts` (the pot of 2026-12-22; the move that waits for its pot asks for the same sum),
  `venue-minimum.test.ts` (point 3), `fee-floor.test.ts` (the count with a shared approval).

## Consequences

- Fewer transactions and lower fees for a thin pot; between deposits a token can be further off its weight, by at most two buys
  worth making. On Ethereum that buy is about $6 at a 2% limit, so a small strategy's weights there come together over months, not
  weeks.
- The pot of ADR 0016 ($2.48 on BNB Smart Chain, five tokens, smallest buy $0.61): one token for $2.48 where it was four for $0.62
  each; the others follow with the next deposits, the ones most behind first.
- A wide basket on a lane with little money is filled over more deposits. An owner who wants every token in every batch sets "all";
  one who wants more tokens per batch raises the fee limit or sets a number.
- The research's estimate was 1.02% to about 0.5%. The half it did not reach is Ethereum's lane, which already bought one token a
  day and must not wait (point 2).
