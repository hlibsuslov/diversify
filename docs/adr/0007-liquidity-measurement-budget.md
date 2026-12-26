# ADR 0007: Liquidity is measured on a budget, by priority, kept partial, and refreshed by class

- Status: accepted
- Date: 2026-12-19
- Amends: ADR 0003 point 5 (when tokens are measured); ADR 0002 and the placement rules are unchanged
- Scope: `apps/server/src/engine/liquidity-watch.ts`, `liquidity-budget.ts`, `tradability.ts` (`stopAfterNoFill`),
  `engine/placement.ts`, `chains/solana/jupiter.ts` (pace), `packages/shared/src/liquidity.ts`, the panel's liquidity chip
- Decided by the owner (delegated), 2026-12-19
- Clarified 2026-12-21 and 2026-12-26 (points marked so): how the decision is carried out, not the decision

## Context

The panel showed "Measuring…" for hours and the profiles didn't appear. These causes were measured on `main` @ 8250e65:

- Stocks waited in the queue for the regular US session, so a token looked at on a Saturday read "measuring" until Monday 15:30
  CET, even though strategies buy stocks at the DEX price at any hour (`ANY_TIME_DEX`, PR #46).
- One measurement cost a lot. Counted with a fake driver at the ladder plus one own size (5 sizes) on Solana: a coin takes 25
  Jupiter requests and a stock 55, which is 53 s and 116 s of keyless Jupiter alone. Every size was quoted even after a smaller one
  had already failed to fill.
- Results were all-or-nothing. A single unanswered size (one 429 among 55 requests) threw the whole measurement away, and after 3
  tries the token was dropped. The panel's next 10-second poll (`check:true`) then queued it again, so one open dialog kept a
  failing venue busy without end.
- The queue was a FIFO in memory, lost on restart. A 10-row basket edit held everything else back for 10 to 20 minutes, and
  placement queued every candidate it showed.

## Decision

1. **A persistent queue with priorities.** The queue is the table `liquidity_due` (migration v23) and survives restarts. Priority 0
   is a token about to be bought: the basket of a strategy whose next scheduled batch is due within 2 h. Priority 1 is the baskets
   of enabled strategies, checked every hour; an on-demand run queues only priority 0. Priority 2 is what the owner looks at. A
   look queues at most 10 new tokens, and at most 10 looked-at tokens wait at once: a newer look takes the place of an older one.
   The catalog is never swept. Within a priority, tokens go first come, first served.
   *2026-12-21:* tokens cooling down keep at most half of the queue (the ones whose cooldown ends soonest go), and a token about to
   be bought always gets a place: a cooling token, else the last least urgent one, gives way, never the one being measured. A
   basket's token takes the place of a look in a full queue, never of another basket's.
   *2026-12-26:* a list is not a look. Neither the token list nor a page of the asset catalog queues anything (a catalog page queued five,
   and an open list asked again every 30 s, which swept it). A person checks one token by asking about it, outside the queue: point 8.
2. **Budget per provider.** The measurer uses at most 30% of keyless Jupiter (9 requests a minute; 0.5 requests a second is the
   limit, shared/buy-timing.ts) and 4,000 a day. With `DIVERSIFY_JUPITER_API_KEY` set (free tier: 1 request a second) that is 18 a
   minute and 12,000 a day. Uniswap's Trading API and KyberSwap together get 20 a minute and 5,000 a day. The cost of a
   measurement is estimated per size: buy, sale back and one read-only quote, plus three quotes for a stock's stablecoin paths;
   every Solana quote counts as two requests, Metis plus the order venue (*2026-12-22:* as one: a measuring quote names nobody's
   wallet, which the order venue always refuses, so it is no longer asked there). The next measurement on a provider waits until the
   average is back within its pace. The daily counts are persisted. *2026-12-22:* looks (priority 2) stop at 60% of a day; the
   rest is kept for priorities 0 and 1, because a reader of the catalog could use up the day before a buy's token was measured. Real buys come first in the same provider queue: Jupiter's
   pacer hands each slot to any waiting request before background work (RPC priority 3), and the measurer starts nothing while a
   buy is due.
3. **Partial profiles; the ladder stops early.** The ladder ($10, $100, $1k, $10k and up to three own buy sizes) is quoted
   ascending and stops at the first size that doesn't fill; "tested up to" says where it stopped. Sizes that were answered are
   kept and shown at once, and a retry quotes only the missing sizes. A size the venue didn't answer keeps its previous answer if
   that answer is less than 24 h old. Each size records when it was quoted, and the profile's `checkedAt` is the oldest of them.
   A try that answered nothing changes nothing. Failed tries back off from 30 s, doubling up to 10 min. After 3 tries the token
   cools down for 1 h, doubling up to 24 h. During a cooldown a look does not queue the token again, and the panel's polls only
   read (`check:false`).
4. **Refresh by class.** A measurement is redone once it is older than its class allows, judged at a $100 buy: deep 24 h, ok 12 h,
   anything thinner 6 h. A token about to be bought is redone once it is older than 20 h, so the ADR 0004 cap (which reads only
   measurements up to 24 h old) still has one. A measurement that doesn't cover the buy asked about is redone at once. One that
   stopped at a size that didn't fill covers every larger buy.
   *2026-12-21:* it doesn't cover a smaller one unless a still smaller size failed too. Own sizes are rounded up to two digits, so
   buys that drift by cents share a measurement. Every own size is checked, not only the largest, by the cost limit of whoever asks
   (a strategy's own for its basket, the placement's rules for its options).
5. **Stocks at any hour.** Tokenized stocks are measured whenever a DEX venue quotes them. The profile says whether the US regular
   session was open at the time (`session: open | closed`), and the chip's table shows "Measured outside US market hours". While
   the session runs, a stock last measured outside it is measured again.
   *2026-12-22:* outside the session a stock is measured again only after a day, whatever its class. A quote without a current share
   price keeps its cost for the profile and the slice cap, and a venue that is shut doesn't replace what it quoted less than a day ago.
6. **Placement measures its two best options.** Of the ranked options that break no rule, the first two are queued when their
   class says it is time. *2026-12-21:* two at a time; one still fresh gives its turn to the next, so every option is measured in the
   end. They only take free places among the 10 looks and never push one out, and the chain comparison itself only reads. The others show "not measured" until someone picks them. An option that breaks a rule (unverified,
   halted, no route for the money) is never quoted for liquidity, because it can never be recommended.
7. **The panel shows what it has.** The last profile stays visible during a re-measure. Its age appears once it is older than
   6 h, and after 24 h it reads "Outdated" with no grade. "Measuring…" is shown only when there is no profile at all, together with
   the token's place in the queue. With no profile, pools are shown as "not a quote" and get no grade. Basket advice keeps reading
   the last profile.

8. *2026-12-26:* **A person's check of one token is answered now.** `POST /api/tokens/:chain/:address/check`
   (`engine/availability-checks.ts`), started by a press in the token list or in the token's details, never by pointing at it.
   - *Quick*: one usual buy ($5, or the smallest order of the token's own venue) and the way back, with other venues asked only where the pinned
     route has none or the token's own venue fills it. 2 requests for a coin or a stock, at most 4 for Ondo on Solana: about 1 s, 2.5 s at the
     slowest pace. *Full*: the ladder, each size shown as it is answered.
   - It never quotes while a buy is due, and Jupiter's pacer puts it after what a buy asks and before background work (RPC priority 2). It
     spends the budget of point 2 as a look does, up to 60% of the day, but may run up to 10 minutes ahead of the pace: a person waits for it,
     and what others only look at waits the longer. Baskets and tokens about to be bought keep a pace of their own, which checks don't spend: no
     number of clicks holds them up, and checks give way to them. When it can't start within 2 minutes it ends and says why.
   - Everyone who asks about a token shares its check, an answer less than 5 minutes old is given again, and at most 20 checks wait. The owner's go
     first: API keys hold at most 10 of the places and may run 5 minutes ahead, not 10.
   - A quick check is stored beside the measurement (`quick`), and only the availability shown in lists reads it. Placement, the ADR 0004 cap,
     the liquidity profile and this queue read the measured sizes alone. An assessment of named sizes (`get_tradability`) is merged into the
     measurement as in point 3; it used to replace it. A check the venue didn't answer changes nothing,
     and of two that measured the same size at once the later answer stands.

## What does not change

- Placement rule 4: liquidity is proven by an executable quote at the buy's size. Pool size never grades.
- The executor takes a live quote at the exact buy size before every signature (Money rules 1 and 4).
- Placement still reads quotes up to `maxQuoteAgeHours` (24 h), and the ADR 0004 cap still reads measurements up to 24 h old.

## Consequences

- A basket edit costs at most 10 measurements, spread over minutes rather than burst. A 10-token Solana basket keyless takes
  about 25 minutes to measure in full (25 to 55 requests each at 9 a minute; *2026-12-26:* 15 to 30 since the order venue is no longer asked twice). The rows show their last profile meanwhile.
- A profile can be partial: some sizes may read "not measured" while the rest are graded. The grade is taken at the buy's size
  only, as before.
- The budget is an estimate, not a count of requests. If a provider starts answering 429, the queue's backoff still applies.
- Migration v23 adds a table. Another branch that also adds a migration has to renumber.
