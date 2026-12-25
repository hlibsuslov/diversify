# ADR 0024: "auto" counts only buys worth making

- Status: accepted; the decision was delegated by the owner on 2026-12-25
- Date: 2026-12-25
- Scope: `maxAssetsPerBuy` "auto" for real money in every execution mode; `engine/{allocator,execution-mode,scheduler}.ts`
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

No fee limit is raised: a buy planned at a quarter of the limit is checked by the executor against the whole limit, as every buy is.

## How it was checked

`apps/server/test/fewer-larger.test.ts`, on the fees of the research (a buy costs $0.00085 on Solana, $0.0061 on BNB Smart Chain,
$0.0288 on Ethereum; limit 2%):

- $10 a day into 55 equal tokens on three lanes (27 / 17 / 11) for 180 days: fees 1.04% of the deposits before, 0.63% after; 1,096
  buys a month before, 896 after. The longest a token went without a buy: Solana 1 day (as before), BNB Smart Chain 17 days (3
  before: it buys 2 of its 17 a day where it bought 10), Ethereum 20 days (20 before: it buys one token a day either way).
- 60 random baskets of 55 to 60 tokens, weights up to 20 to 1, $2 to $100 a day varying by half, 120 to 360 days: every pot that
  could pay for one smallest buy bought; what was bought and what is owed add up to each token's share; no token was ever owed more
  than 1.2 buys worth making (the bound held is 2); none waited longer than 2.1 times what its own share takes to add up to one
  such buy (the bound held is 3). In days that is up to 330 for a token with a twentieth of the largest weight on a lane that gets
  $0.20 a day: its share is a buy's worth once in five months, with this rule or without it.
- The engine itself: `apps/server/test/lanes/thin-pot.test.ts` (the pot of 2026-12-22, the move that waits for its pot) and the
  month of `apps/server/test/scenarios/month.test.ts`.

## Consequences

- Fewer transactions and lower fees for a thin pot; between deposits a token can be further off its weight, by at most two buys
  worth making.
- The pot of ADR 0016 ($2.48 on BNB Smart Chain, five tokens, smallest buy $0.61): one token for $2.48 where it was four for $0.62
  each; the others follow with the next deposits, the ones most behind first.
- A wide basket on a lane with little money is filled over more deposits. An owner who wants every token in every batch sets "all";
  one who wants more tokens per batch raises the fee limit or sets a number.
- The research's estimate was 1.02% to about 0.5%. The half it did not reach is Ethereum's lane, which already bought one token a
  day and must not wait (point 2).
