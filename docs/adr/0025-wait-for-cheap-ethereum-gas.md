# ADR 0025: a batch may wait for a cheaper network fee

- Status: accepted; the decision was delegated by the owner on 2026-12-25
- Date: 2026-12-25
- Scope: a strategy setting `gasWaitHours`; `engine/{gas-history,gas-wait,scheduler}.ts`, the strategy contract, the panel, the
  agent tools and the setup file
- Builds step 3 of `docs/design/evm-cheaper-buys.md`, 4.4. Changes no fee limit, no schedule and no other ADR

## Context

On Ethereum the network fee is a visible part of a small buy, and it moves by the hour: over 14 days the dearest hour cost 7.9 times
the cheapest, and a buy that could wait up to 12 hours for a fee at or under the median of the last 7 days paid 58% less
(`docs/design/evm-cheaper-buys.md`, section 1 and 4.4; block headers to 2026-12-24). Since 2026-12-25 the engine keeps those samples
and advises; it never waited.

## Decision

1. **A strategy setting, off by default.** `gasWaitHours`, whole hours 0 to 12; 0 for a new strategy and for every stored one. The
   panel shows a switch that sets 12. An edit that does not name it keeps it.
2. **What waits.** A batch that is due on its own schedule, with real money, on a chain marked `costlyGas` (today Ethereum), while
   the base fee is above the median of the last 7 days of samples. It is bought on the first tick the fee is at or under the median,
   and when the hours are up whatever the fee, under the usual limits in both cases.
3. **No samples, no wait.** Less than a day of samples, or a last reading older than 30 minutes, and the batch is bought at once
   (`gasStanding`, the rule the advice already uses).
4. **The wait always ends.** The moment a lane's batch was first held is stored in the database (`gasWait:<lane>`) and written once:
   more money, a restart or a new reading never moves the end later. It belongs to one batch: after the lane's next batch, or when
   the stored moment is ahead of the clock, a new wait starts. 12 hours is the most a strategy can ask for.
5. **Said plainly.** The lane's wait has code `gas`, the fee now, the fee it buys at and the latest time.
6. **What never waits.** "Buy now" by the owner or a key, a manual buy, a paper strategy, a transfer between lanes (towards a lane
   that waits, or away from it), a send, a withdrawal, a gas refill.
7. **One wait, not two.** The fee is looked at only once a batch is due: a calendar run waits for its time, a threshold pot for its
   size, a market that is closed for its opening, and only then for the fee. A calendar's next run stays where the calendar has it.
8. **Stocks are not held into a closed market.** A batch with stock legs waits no later than 30 minutes before the US session it
   would be bought in ends.

## How it was checked

- The pure rule on the 14-day fixture (`test/gas-history.test.ts`): a buy due every hour of the second week, waiting up to 12 hours,
  paid 0.52 of what buying at once paid.
- The scheduler on the lanes rig (`test/lanes/gas-wait.test.ts`): off by default and for a stored strategy; held and bought when the
  fee falls; the end kept over restarts and bought at it; "buy now"; transfers both ways; threshold, calendar and stock batches;
  a chain without costly gas; few samples.

## Consequences

- A strategy with the wait on buys up to 12 hours later than its schedule says, and then keeps the schedule's own next time.
- Samples come only from fees the driver read anyway (one per 10 minutes): after a long idle stretch there is no wait until a reading
  is fresh.
- Left for later: a wait longer than 12 hours (the design allowed up to 72), a line other than the median, other chains (mark them
  `costlyGas` and keep their samples), counting in the reason how many more tokens the cheaper fee would buy.
