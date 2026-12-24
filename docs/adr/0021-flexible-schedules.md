# ADR 0021: a strategy may buy on several days and times, in its owner's time zone

- Status: accepted for timing; the owner ordered more flexible strategies on 2026-12-24. The last section is a proposal and is not built
- Date: 2026-12-24
- Scope: `Strategy.schedule`; `packages/shared/src/schedule.ts`, `engine/{lanes,scheduler}.ts`, the strategy window, MCP and the command line
- Keeps: the three schedules there were, every stored strategy, how much of a pot is spent and at what price, every limit

## Context

A strategy bought on each deposit, at a pot size, or on one clock: every hour, every day at one time, every week on one day, always in UTC. "Mondays
and Thursdays at 9:00 in Kyiv", "on the 1st and the 15th" and "every second Friday" could not be said, and a time in UTC moves by an hour for a
person twice a year.

**A schedule decides only when a pot is spent.** Fee limit, smallest buy, daily cap, price checks and market hours hold on every run as before.

## Decision

1. **A fourth mode, `calendar`.** `every` day, week or month; `times` (1 to 24 a day); `weekdays` for a week, `monthDays` for a month; `timeZone`,
   an IANA name, UTC when left out; `everyN` with `anchorDate` for every Nth day (to 365) or week (to 52).
   `interval` stays as it is. Had it grown optional fields instead, a client that doesn't know them would show "Monday 12:00 UTC" for something
   else, and a client that reads a strategy, changes one setting and writes it back would drop them without a word. A mode it doesn't
   know fails loudly, and only for a strategy that uses one. Every schedule reads back in the form it was written.
2. **What can never run, or says two things, is refused**: no days, no times, the same one twice, a zone the server doesn't know, a plain offset
   ("+02:00" has no daylight saving), a field its `every` doesn't use, `everyN` without a date to count from or the date without it, and a
   calendar's field inside an `interval`.
3. **`anchorDate` is a day that counts, not a start.** Every Nth day is counted from it in both directions. For weeks it stands for its week, Monday
   to Sunday. It is a date by the clock of `timeZone`.
4. **A day the month doesn't have is its last day.** 31 is the last day of every month, 30 the 28th or 29th in February. Days that fall together
   are one run. The other choice, skipping the month, would leave a monthly strategy without a buy in up to five months of the year.
5. **Daylight saving: a run is the first moment the zone's clock shows its time or a later one.** A time the clock jumps over runs at the jump, once,
   together with any other time in the same gap. A time shown twice runs the first time only. No run is lost or doubled.
6. **The next run is counted from the last buy, as before**: the first run after the lane's own last batch, or after the strategy was made if it
   never bought. This one rule covers what follows, the same for old and new schedules:
   - Runs missed while the engine was off, or its vault locked, are one buy: any number of them, as soon as it plans again.
   - A run that finds the pot empty or under a limit stays due, and the money is spent when it comes or the limit lets it.
   - After an edit of the schedule a time that passed since the last buy is due at once, and one already used is not run again. Only what is in the
     pot can be spent, and a credit is spent once whatever the schedule says.
7. **One function gives every answer**: `nextRunAfter(schedule, instant)`. The scheduler, the lanes' funding (still 30 minutes ahead), the panel and
   its mock use it. Zones come from `Intl`, with no dependency. `state.nextRuns` lists the next five times; `state.nextRunAt` keeps its
   meaning, so it is in the past while a buy is due.

## How it was checked

- The code of `interval` was moved, and compared with the old on 843,190 instants from 2019-12-30 to 2033-01-03 (every period, every weekday, ten times, a
  millisecond around the runs): no difference. The comparison was made once, before the old code was removed; its unit tests stay.
- `apps/server/test/schedule.test.ts`: runs only go forward, and every day has its runs once and no others, read back day by day on the zone's
  own clock, over daylight saving in both directions, month ends, leap years, Nth weeks and zones with odd offsets.
- `apps/server/test/schedule-runs.test.ts`: the engine on the simulator, over missed runs, a restart and edits.

## Consequences

- The panel keeps its short form, and shows the next run by the viewer's clock with a link to the longer form.
- An older command line or MCP server refuses every answer that holds a strategy with a calendar, the whole list included. Update them together.
- The zone's rules are those of the Node.js the engine runs on. A country that changes its clocks needs an update of Node.js first.
- The daily cap still counts by the UTC day, whatever the schedule's zone.
- More times a day make smaller buys, and a pot under its smallest buy still waits. The fee limit decides, not the schedule.

## Not built: buying more when the price is low

A proposal for the owner. It changes how much of a pot is spent, which is a rule about money, so nothing of it is in the code.

**What it would do.** On a run, the strategy spends its usual amount times a multiplier: more when the basket is cheaper than its own average, less when it
is dearer. Example: usual amount $50, multiplier 0.5 to 2, average over 90 days, three percent more for each percent under it. At 20% under the average
the run spends $80; at 20% above it $25, the lowest allowed.

**How it could work:**

1. The owner sets a *usual amount* per run, the smallest and the largest multiplier (say 0.5 and 2, never above 3), how strongly it reacts, and the
   days of the average. Off by default.
2. What isn't spent stays in the same pot as a *reserve*. The multiplier can only take from it: never from a wallet's free balance, another strategy,
   or money that hasn't arrived. An empty reserve means a run spends what there is.
3. The signal is the price of each asset against the average of its daily closes, weighted as the basket is. A close counts only as
   [ADR 0017](0017-trusted-prices.md) lets a price count, and today's price must be `confirmed`. With any part missing, in conflict, or
   covering less than most of the days, the multiplier is exactly 1.
4. The limits come after the multiplier and win: `maxFeePct`, `maxOneWayCostPct`, the measured depth, `dailyCapUsd`, a key's own limits.
5. A plan says the figure and why ("$80: 20% under the 90-day average"), and it is stored with the batch.

**Risks:**

- *It can lose more.* Falling assets get more money, and the average of something that never recovers falls with it. Tokens of a failing issuer
  look "cheap" to the end.
- *Money may lie idle.* In a long rise the reserve grows and isn't invested, against the point of buying regularly.
- *A price now moves money.* Since ADR 0017 a price can only hold a buy back. Here a false low price would make a buy larger, so moving a thin pool
  pays off for whoever does it. Bounds and the trust rules make that dearer; they don't make it impossible.
- *An average needs history.* Closes are kept only for what was bought, so a new basket has none for weeks, and a stock split has to be adjusted for.
- *Whether it earns more is not known here.* It would have to be measured on past closes, with fees, before being offered as better.

**What it touches:**

| Part | What changes |
|---|---|
| Money rule 1 (a credit is spent once) | A run would spend a chosen part of the pot. The unspent part has to be written in the same transaction as the batch, so that a restart can neither spend it twice nor lose it; this needs its own design and tests |
| ADR 0017 (prices never set an amount) | Has to be changed by a new ADR: this would be the one exception |
| ADR 0016 ("auto" on a thin pot), "owed" shares | Work on the amount of the run, not on the pot |
| Chain lanes, ADR 0005 and 0011 | One multiplier for the strategy, fixed for all lanes of a run; the reserve must not be moved between chains before it is needed |
| `threshold` and `per_deposit` | Not offered: they have no usual amount |
| Closing, refunds, withdrawal (ADR 0006) | The reserve is the strategy's money like the rest of its pot |
| Keys | Turning it on or widening the bounds is the owner's, or needs a scope of its own |

`engine/settlement.ts`, signing and re-sending would not change.

**To decide**: whether to have it at all, the bounds, and whether a price may set an amount.
