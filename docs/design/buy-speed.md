# Buy speed: the next step (design, awaits the owner)

Status: proposal, 2026-12-18; step 1 (options 0 and 1) built 2026-12-19, see "Reading the measurement"; fewer requests and a sooner
look at a sent transaction built 2026-12-22, see "What one buy asks Jupiter". Option 2 and
the parallel buys of option 4 built 2026-12-22, off until the owner turns them on: "Parallel buys and shared forwards". Option 3 is not built.
What is left, ranked: "What is left (research, 2026-12-24)". Issue #61, part B. Part A (the panel shows how a running batch goes) is in the same PR.

## Problem, in numbers

A Solana basket of 20 tokens, one $10 deposit, on the Pi with public RPC and no Jupiter key:

| | time for the batch | per token (buy + forward) | source |
|---|---|---|---|
| before `perf/solana-throughput` | 45 min | ~135 s | production log, HANDOFF 2026-12-18 21:05 |
| after (resend every 1.5 s, no idle tick between steps) | ~9.5 min | ~28 s | production, task note 2026-12-18 |
| expected from the step costs below | ~4 min | ~12 s | estimate, HANDOFF 2026-12-18 21:05 |

Where a token's time goes, from the code (not measured per step yet):

- **Quotes** (until 2026-12-22, see "Jupiter's own limits"). Jupiter without a key: one request per 2.1 s (`KEYLESS_MIN_INTERVAL_MS`, `chains/solana/jupiter.ts`); with the
  free key, one per 1.1 s. A buy needs a quote and a swap build: ~4.2 s keyless, ~2.2 s keyed. Floor for 20 buys: 84 s / 44 s.
- **Confirmation.** Simulation plus inclusion of a signed transaction: a few seconds on a healthy RPC; public endpoints
  rate-limit (HTTP 429) and the pool then backs off (`RpcPool`).
- **Forward.** A strategy that forwards to a destination sends each token in its own transaction after the buy: ~4 s each.
- **One step per wallet.** The executor runs one transaction per wallet at a time (`executor.tick`, `busy`, `held`): legs never
  overlap.

The gap between ~12 s expected and ~28 s seen is not explained yet. One known part: a sent transaction is polled at the normal
executor tick (~1.5 s), not the 50 ms "hurry" that follows a finished step, so each confirmation costs up to a tick more than the
chain needs. The progress line of part A now shows what a batch waits for
(confirming, rate limit, retry), which is the first thing to read on the next real batch.

## Options

### 0. Measure first (no money path touched)

Log per execution the time of each phase (quote, build, simulate, signed, confirmed) as one `executor.timing` event, and sum them
per batch in the trace. A day of production batches shows which of the options below is worth its risk. Cost: small, read-only.

### 1. Own Solana RPC and Jupiter key (Settings › Connections)

Both already exist: `DIVERSIFY_RPC_SOLANA` / the RPC editor, and the Jupiter key item (`settings.connections.items.jupiter`). What
is missing is the reason to set them. Proposed hint, one line each:

- RPC: "Public Solana nodes limit requests: batches wait. Your own endpoint (Helius, QuickNode, Triton…) is faster."
- Jupiter: "Without a key Solana quotes are limited to one per 2 s; with a free key, about one per second."

And a nudge where the wait shows: when a batch's progress says `rate_limit` on Solana, the line links to Settings › Connections.

Gain: removes the 429 waits (unknown share of the 16 s gap) and halves quote time (−2 s per token). Risk to money: none; the
key is the owner's secret and stays in the vault/env as today. Effort: copy and one link.

### 2. Several forwards in one transaction

Forwards of one batch to the same destination packed into one transaction: about 6 token transfers with account creation fit
in Solana's 1,232-byte limit (HANDOFF 2026-12-18 21:05). Gain: ~4 s per token on forwarding strategies (−1 to −1.5 min on 20
tokens). The strategies with direct delivery (`direct_or_forward`, `direct_or_defer`) already skip the forward entirely.

Money invariants at stake:
- *A signed transaction is stored before it is sent and re-sent, never re-signed* (AGENTS.md, Money 1). Today one transaction is
  one `executions` row (`parent_id, kind` unique, own `tx_hash`, fee, cancel, trace). N rows sharing one transaction need a shared
  transaction record, claiming and releasing the companion rows atomically, the signature written for all of them in one write,
  the fee split, and a partial failure (one recipient account refused) resolved per row.
- Each transfer is still checked field by field (own recipient, exact amount) before the one signature.

### 3. Several buys in one transaction

Two Jupiter swaps rarely fit in one 1,232-byte transaction even with lookup tables (one route alone often takes most of it);
bundles (e.g. Jito) add a tip and a third party that sees the transactions first. Gain is the confirmation wait of the extra
legs, not the quotes. Risk: a provider's transaction must be checked field by field (Money 4) — merging instructions from several
quotes makes that check harder. Not recommended now.

### 4. Bounded parallel buys from one wallet

Two or three legs at once on the same Solana wallet (Solana has no nonce ordering). Gain: at most ~2× while Jupiter keyless is
the floor (both legs wait on the same 2.1 s quote slot); more with a key.

Money invariants at stake:
- `clampToBalance` reads the balance before a parallel leg spent it: two legs could each size against the same money. Needs a
  per-wallet reservation of the input asset (like the daily-cap `reserved` map) before any quote.
- Buys paid in SOL share one wrapped-SOL account between transactions: parallel legs from SOL must stay serial.
- The "one step per wallet" rule also guards bridges and forwards (`busy`, `exclusive`, `held`, `inFlight`); parallelism must
  stay limited to auto buys of one batch, paid in a token, with nothing else in flight on the wallet.
- `held` (executor.tick) also guards re-sending and expiry tracking: while a transaction a node may hold is unsettled, nothing else
  of the wallet starts, so a re-send of the same bytes and the "expired" checks never race another signature from the wallet.
  Parallel legs need that guarantee per leg instead of per wallet.
- EVM wallets keep one step at a time (nonces).

## Reading the measurement (built: option 0)

Every buy and forward that confirms writes one debug event, `executor.timing` (System log, category Debug), with where its time went
in milliseconds. A batch's trace (`GET /api/activity/trace/:id`, field `timing`) carries the median of each field over its buys and
over its forwards; the panel folds it under the batch's buys as "Time per buy". Contract: `packages/shared/src/buy-timing.ts`;
measured by `apps/server/src/engine/step-timing.ts`.

| field | what it is | what makes it large |
|---|---|---|
| `handoff` | the wallet was free and the buy due, the executor had not started it | the idle tick (1.5 s) when the "hurry" after a finished step was missed |
| `quote` | quotes, the swap build, balance and fee checks | Jupiter pacing, RPC limits, slow quotes |
| ↳ `pacing` | of `quote`: waiting for a turn at Jupiter's request spacing | keyless 2.1 s per request, ~4.2 s per buy; 1.1 s with a key |
| `simulate`, `sign`, `send` | the simulation, the signature, handing the transaction to the network (every re-send counts) | RPC latency |
| `confirm` | asking the chain whether the transaction landed | RPC latency, a slow or limited endpoint |
| `tick` | between two steps once the next was due: the poll interval while a transaction is on the chain | the 1.5 s poll; many polls = slow inclusion |
| `retry` | between two steps before the next was due: a scheduled pause | errors and `RPC_RATE_LIMITED` waits; also a stock buy waiting for the market and the spacing of expiry checks (hours on a stock leg) |
| `other` | the rest of `total`: the engine's own checks and writes | should stay small |
| `rpcWait` | waiting at the Solana RPC pool (cooldown after HTTP 429, retry rounds, the queue), mostly inside the steps above, some in `other`; approximate | public endpoints |
| `total` | first step to the end (`handoff` is before it) | |

The phases, `tick`, `retry` and `other` add up to `total` for one transaction; medians per field need not. How to read a batch:

- `pacing` near 4 s and the rest small: quotes are the floor; a Jupiter key halves them (option 1).
- `rpcWait` or `retry` large: the public RPC limits the batch; an own endpoint removes it (option 1).
- `tick` large next to a small `confirm`: the poll interval, not the chain, sets the pace; a shorter poll while a transaction is
  in flight is the cheap next step.
- the forward's `total` times the token count close to the gap: packing forwards (option 2) pays.

Limits: in memory, so an execution that ends after a restart is not measured; only Solana's RPC pool and Jupiter report waits
(EVM RPC waits fall into the phase they happen in); a buy that ends without confirming is not logged.

## What one buy asks Jupiter (built 2026-12-22)

Production medians before (68 buys, 61 forwards): 10.9 s of pacing per buy, about five requests at 2.1 s; 4.5 s between polls per buy and
again per forward; a forward 8.3 s. Prices come from other sources and cost Jupiter nothing.

| request | before | now |
|---|---|---|
| ordinary quote | 1 | 1, always fresh for the buy that is signed |
| order venue, to compare | 1 for every quote | 0 for a coin whose ordinary quote already pays our own fresh price within the venue's margin; else 1. A stock is always compared, because its pools may be off its share price. A refusal is remembered per pair: 6 h for the asset it takes or its smallest order, 10 min after two answers without a fill. When the ordinary route fails, the venue is asked in spite of missed fills |
| both again, the quote being over 5 s old after the fee estimate | 1 to 2 | 0: the fee is estimated before the quote |
| the same ordinary quote again, to compare the venue for a direct delivery or a refused stock | 1 | 0 while it is under 5 s old |
| swap build | 1 | 1 |
| network fee estimate (a quote and a build) | 2 per 30 s | the same. The price per compute unit belongs to the route: with a quote 2 minutes old it read 74k where a fresh one read 272k, so a longer reuse would understate the fee |
| risk analysis over a day old (a search and a sell quote) | 2 to 3, in front of the buy | 0: made after the batch. It never decided a buy |
| the liquidity measurer, in the background | order venue asked in nobody's name for every quote, always refused | not asked: 15 instead of 25 requests for a coin, 30 instead of 55 for a stock (5 sizes). This was the "Winning quote has no transaction" in the log at night |

Measured with a simulated clock, a fake Jupiter (250 ms) and a fake chain that lands a transaction in 2.6 to 4.2 s: 16 coins and their
16 forwards (`apps/server/test/solana/buy-speed.test.ts`). "Old analyses" is the state production is in at each day's first batch.

| | batch | Jupiter requests per buy | pacing per buy | buy | forward |
|---|---|---|---|---|---|
| no key, before | 273 s | 4.38 | 4.0 s | 9.8 s | 5.4 s |
| no key, now | 192 s | 2.50 | 1.9 s | 6.8 s | 4.4 s |
| no key, old analyses, before | 358 s | 6.88 | 9.5 s | 14.1 s | 5.4 s |
| no key, old analyses, now | 192 s | 2.50 | 1.9 s | 6.8 s | 4.4 s |
| key, before | 205 s | 3.50 | 1.9 s | 7.8 s | 5.4 s |
| key, now | 167 s | 2.38 | 0.8 s | 5.8 s | 4.4 s |
| key, old analyses, before | 244 s | 5.63 | 4.5 s | 10.1 s | 5.4 s |
| key, old analyses, now | 167 s | 2.38 | 0.8 s | 5.8 s | 4.4 s |

A stock the order venue may fill still costs that request, so a basket of stocks gains less. The requests that are left are the floor: a
fresh quote, a build and the fee.

A Solana transaction in flight is looked at every 500 ms for its first 15 s, shared by all wallets, then at the normal tick. A look is one
status request for all wallets; the block height is read only when a blockhash could be over. In the run above that is 540 requests
instead of 485, at most 66 in 10 s and 32 of one method; a public node allows 100 and 40. The resend interval and the expiry checks are
unchanged, and a failed look still waits 5 s. An order the venue lands keeps the normal tick. For 5 minutes after a node answers 429 the
quick looks stop and its requests start 110 ms apart.

Deposit scans tripped the limit on an idle engine: a scan is one request per token account, sent 25 a second, and the smallest Helius plan
takes 10 ([rate limits](https://www.helius.dev/docs/billing/rate-limits), 2026-12-22). They were slowed only for 5 minutes after each
429, then sped up into the next one. Background requests now always start 125 ms apart. The batch above beside a scan of 22 accounts, on a
node that takes 10 a second:

| | refused | longest time without a scan | batch |
|---|---|---|---|
| before | 121 of 1313 | 66 s | 261 s |
| now | 1 of 1031 | 10 s | 215 s |

## Jupiter's own limits (built 2026-12-22)

Jupiter names its limits in every answer (`x-ratelimit-current`, `-remaining`, `-reset`). Without a key, on 2026-12-22, per window of
about 10 s, each group with its own budget:

| endpoints | requests per window |
|---|---|
| `/swap/v1/quote` | 100 |
| `/swap/v2/order` | 20 |
| `/swap/v1/swap`, `/tokens/v2/search`, `/swap/v1/program-id-to-label` together | 5 |

So quotes are free and swap builds are the limit: five at once, then one per 2 s on average, the documented 0.5 a second. The engine follows
the headers (`chains/solana/jupiter-pace.ts`) in place of one request per 2.1 s. Background work leaves 40% of each window to buys and goes
after them; a 429 pauses its group until the window ends (2 s doubling to 30 s when it names none) and is asked again once; answers without
the headers return to the fixed gap, one per group; a swap build goes before the searches it shares a budget with. The limits with a key were not measured: they are read from the answers too.

16 buys and 16 forwards, no key, Jupiter holding to these limits: no request refused, pacing per buy 1.9 s before, 0 now, a buy 6.6 s
before, 4.6 s now.

**The fee estimate stays Jupiter's.** `getRecentPrioritizationFees` for the pools of four routes said 0 at the median (at most ~2M) where
Jupiter's medium was 1.6k to 225k and high 6.6k to 321k micro-lamports per CU (2026-12-22). A fee read as 0 would pass every fee limit.

## Lane transfers (built 2026-12-22)

The fill is looked for every 2 s in the first minute, every 15 s until five minutes, then every minute; the destination chain is scanned
at the fast rate from the moment the transfer is paid for. A transfer whose fill lands 2 s after the payment: 50 s from start to credit
before, 14.3 s now (simulated clock). 30 status requests a minute per transfer; Relay allows 200 a minute for endpoints other than quotes
([limits](https://docs.relay.link/references/api/api-keys), 2026-12-22), and requests are at least 0.5 s apart.

## Connections hints (built: option 1, without the link from a rate-limited batch)

Settings › Connections says, one line each: on the Solana RPC row while it runs on the public default, that public nodes rate-limit
and an own endpoint removes those waits; on the Jupiter key row, how many swaps Jupiter takes without one. The basket editor says the
same of a wide basket (2026-12-25): from 20 tokens on Solana without a key, one line with the seconds a batch waits for Jupiter
(`keylessBuildSeconds`: 5 at once, then one per 2.1 s; 30 buys, 53 s). Not built: the link from a batch's `rate_limit` progress line to Settings › Connections.

## Recommendation

1. Option 0 (measure), then option 1 (hints and the link from a rate-limited batch). No money path touched; do now.
2. Option 2 (forwards in one transaction) after a measured day shows forwards are a real share, with its own design of the shared
   transaction record and a security review before merge.
3. Option 4 only if 1 and 2 leave batches slow, limited to 2 legs paid in a token, behind a setting that is off by default.
4. Option 3: no.

Questions for the owner are in `docs/tasks/QUESTIONS.md` (2026-12-18, buy speed).

## Parallel buys and shared forwards (built 2026-12-22, ADR 0015)

`DIVERSIFY_PARALLEL_LEGS` and `DIVERSIFY_SWEEP`. From the deposit's credit to the last token delivered, on a simulated clock
(`test/solana/parallel-speed.test.ts`): Jupiter answers in 250 ms, the node in 60 ms, a transaction is confirmed after 1 to 2 s (healthy)
or 2.6 to 4.2 s (as measured in production). Nothing here was measured with real money.

| | healthy chain, before | after | slow chain, before | after |
|---|---|---|---|---|
| 4 buys, no Jupiter key | 20 s | 7 s | 35 s | 12 s |
| 15 buys, no key | 75 s | 38 s | 131 s | 42 s |
| 15 buys, a free key | 75 s | 17 s | 131 s | 27 s |

- **Without a key** Jupiter builds 5 swaps in 10 s (measured, "Jupiter's own limits"): 15 buys can't be built in less than about 20 s.
- **A free key** is documented as 60 requests in any 60 s, all endpoints together and per organisation, not per key
  (developers.jup.ag/docs/portal/rate-limits, read 2026-12-22; not measured, there is no key to ask with). 15 buys take about 35 of them, so
  one such batch fits and a second within the same minute waits.
- **The node** gets up to about 155 requests in 10 s, where one public endpoint takes 100: the pool passes the rest to its next node. An own
  RPC endpoint is what makes these times real.

## An own Solana RPC beside the public ones (built 2026-12-23)

With both in the list, requests of priority 0-1 (what a buy or a person waits for) go to the own endpoint first, 2-3 (scans, looks,
timers) to the public ones first, each with the other as fallback. Sized for Helius free (1M requests a month, 10 a second, 1 send a
second; helius.dev/docs/billing/rate-limits, 2026-12-23):

- The own endpoint is asked at most every 110 ms from the start; an urgent request that would queue over 1 s goes to a ready public node.
- First sends (preflight on) take the own endpoint's send room, 1.1 s apart, waiting at most 4 s; resends go to the public nodes.
- An endpoint that does not answer is left for a ready one after 5 s (12 s for lists, whole transactions, batches and simulations),
  while 16 s of the request remain for the next; a cut one of the slower methods is not counted against it.

- Scans that no public node answers take at most 2 requests a second and 600 an hour of the own one (432,000 a month at the very most).
- A limit costs what it says and no more: requests refused together count once, one method's limit (api.mainnet-beta takes 10
  `getTokenAccountsByOwner` in 10 s; publicnode refuses that method) leaves the endpoint's other methods alone, and sends leave the own
  one 1.1 s apart after its queue, not before it. Production on 2026-12-23: a 20-token buy took 4 min 46 s, most of it waiting out
  cooldowns that had grown past the limits behind them. Simulated with nodes a little tighter than documented, over six timings: last buy
  after 45 to 62 s before, 28 to 30 s now; all forwarded after 127 to 147 s before, 93 to 95 s now, and 33 to 37 s with `DIVERSIFY_SWEEP`
  (`test/solana/parallel-speed.test.ts`). The simulation does not reach production's 286 s: how tight its nodes were is not known.

On a simulated clock: an idle engine with three wallets sends the own one 0 requests an hour (about 3,600 go to the public ones);
150 urgent requests after a rate limit take 2.8 s (16.4 s before the spill to public nodes), `test/solana/own-rpc.test.ts`. A 20-token
buy with forwarding makes about 340 urgent requests, at most that many of them to the own one.

## What is left (research, 2026-12-24)

The times here are from a simulated clock, not from real batches, and what is marked estimate was not measured at all: the whole engine with the real drivers against a fake node
(`test/evm/buy-speed.test.ts`, `test/solana/parallel-speed.test.ts`). A real node is slower and less even.

**Where an EVM buy waits.** One node that answers in 100 ms, transactions that land with the next block, one approval for the batch:

| | batch | a buy | before it is sent | until it is confirmed | requests |
|---|---|---|---|---|---|
| 4 buys on Ethereum | 60.6 s | 12.1 s | 0.9 s | 11.2 s | 191 |
| 4 buys on BNB Smart Chain | 8.1 s | 2.4 s | 0.9 s | 1.5 s | 101 |
| 15 buys on BNB Smart Chain | 24.5 s | 1.6 s | 0.9 s | 0.7 s | 337 |

Before a buy is sent, eight reads follow one another, and nearly each needs the one before: balances, pools, quotes, impact, allowance,
simulation, its gas, nonce and gas for the signature. The only pair that doesn't is the simulation and its gas. Asked at once they took 15 buys
on BNB Smart Chain from 24.5 to 24.3 s, because a buy then waits for its block a little longer, and gave the node 23 requests in its busiest second
instead of 19. Not taken. **On Ethereum the wait is the block, so nothing done to the reads makes a batch faster.**

**On Solana** the plan read two or three accounts per token one after another, and a transaction's fee after its simulation: changed, see
`docs/PERFORMANCE.md`. The prices, balances and quotes of a buy were already read together where they don't depend on each other.

**Ranked, gain against risk.** "Owner": needs the owner's decision first. "Service": needs a key or an endpoint of the owner's.

| # | What | Expected gain | Risk | Needs |
|---|---|---|---|---|
| 1 | Turn on `DIVERSIFY_PARALLEL_LEGS` and `DIVERSIFY_SWEEP` (built, off) | Solana, 15 buys with forwards: 74 → 38 s without a key | built and tested, small amounts first (ADR 0015) | owner |
| 2 | A free Jupiter key, with 1 | 15 buys: 38 → 16 s | none for money | service, free (limits as documented 2026-12-22, not measured) |
| 3 | An own Solana RPC endpoint | makes the numbers of 1 and 2 real: they ask a node for up to ~155 requests in 10 s, a public one takes 100 (2026-12-22, above) | none for money | service |
| 4 | Several EVM buys in flight, with nonces in a row | Ethereum, 4 buys: 61 s to about 25 to 30 s (estimate: the approval's block, then one for all swaps) | high: one stuck transaction holds all after it, and nonce, resend and expiry rules change | owner, an ADR |
| 5 | One transaction per batch on EVM (option E of evm-small-buys.md) | Ethereum, any batch: about two blocks; and the least gas | high: one signature for several buys, one failure reverts all, Permit2 | owner, an ADR, a security review |
| 6 | Remember which V3 pools exist for an hour | one of eight reads (0.1 s here), and one request less per V3 DEX and quote | low: a pool opened meanwhile is seen later | nobody; worth it for the requests more than for the time |
| 7 | On Ethereum look at a sent transaction once a block instead of every 1.5 s | no time; most of the 191 requests above are these looks (three each) | low, but it is the code that decides "expired" | nobody; on its own, with its own tests |
| 8 | A subscription (WebSocket) for a landed transaction instead of asking | up to half a second a buy on Solana, about a second on Ethereum (estimate) | medium: a second path beside the polling, which has to stay | service: public nodes that offer it reliably were not looked for |
| 9 | Solana bundles, or several buys in one transaction | the confirmations of the extra buys, which 1 already runs side by side | high, a third party and a tip | not recommended (option 3) |

Ordered by what to do: 1 with 2 and 3 are switches and keys and bring the most. 4 and 5 are the only ones that make Ethereum faster, and both
change money rules. 5 saves gas as well, so it is the one to design if either.
