# Lanes: faster, cheaper, simpler

2026-12-24. A review of the engine that moves money between a strategy's lanes after a deposit (`docs/CHAIN_LANES.md`, ADR 0005,
0011, 0016): where the time goes, what could cost less, what could be removed, and three defects. Each proposal says whether it needs
the owner's decision.

**Built** (2026-12-25, branch `wave2/lanes`): F1, F2, F3, A1, A2, C1 and C3; each has a "Built" note below saying what was done
and where it differs from the proposal. Everything else is still a proposal. The sections that describe "today" describe the code
before those changes.

Labels: **MEASURED** (a test or script run for this review), **DOCUMENTED** (a source page), **ESTIMATED** (worked out from the
code's constants and block times), **NOT VERIFIED**.

Scratch files (not in the repository), all under `/tmp/claude-0/s/593130167853/scratchpad/lane-engine/`:
`refund-loop.test.ts`, `partial-arrival.test.ts`, `vitest.config.ts`, `sim.mjs`, `sim-window.mjs`, `sim-out.txt`.
Tests run from `apps/server`: `pnpm exec vitest run --root /tmp/claude-0/s/593130167853/scratchpad/lane-engine`.

## 1. What matters

1. **The 30 s funder tick is not waited for after a deposit.** The monitor wakes the funder when it credits a deposit
   (`apps/server/src/app.ts:122-125`), and a started transfer wakes the stepper (`app.ts:183`). The tick is waited for in four
   smaller cases (section 2.3).
2. **Time is confirmations, not the engine.** A transfer between Solana and BNB Smart Chain takes about 20 to 35 s end to end; any
   pair with Ethereum about 3 to 3.5 minutes, of which 144 s is Ethereum's 12 confirmations (`packages/shared/src/chains.ts:48`),
   waited once for a deposit on Ethereum or once for a fill on Ethereum. ESTIMATED.
3. **With three lanes the second transfer of a deposit starts 20 s after the first** without a Relay API key: quotes are spaced
   20 s keyless, 1.3 s keyed (`apps/server/src/chains/relay/client.ts:35-36`), and the funder asks one group at a time.
4. **Bug: a refunded transfer is started again at once, with no pause** (section 5.1). MEASURED: 6 transfers in 6 minutes.
5. **Bug: a lane can be sent a part of what justified the move** and sit below its minimum batch, the rest unable to follow
   (section 5.2). MEASURED: $14 sent to a lane that buys from $25.
6. **Money is small.** The companion research (`docs/research/2026-12-24-bridge-routes.md`) puts an owner's whole Relay cost at
   $0.12 to $1.75 a month. Every "cheaper" proposal below saves cents; they are worth building only where they also remove
   transfers (fewer things that can fail) or code.
7. **Netting misses the case the panel itself recommends.** An owner who follows the "split your deposit" advice with USDC on
   Solana and USDT on BNB Smart Chain gets nothing netted (same coin only, `apps/server/src/engine/lane-netting.ts:83-92`) and pays
   for a transfer in each direction. Simulated: 0.03% to 0.17% of every round, against nothing.

## 2. One deposit, end to end

### 2.1 Steps

| # | Step | Who waits for what | Constant, source |
|---|------|--------------------|------------------|
| 1 | Deposit seen | monitor poll of the chain | 4 s active, 20 s idle (`DIVERSIFY_POLL_MS`, `engine/monitor.ts:313-326`); active for 120 s after activity (`monitor.ts:25`) |
| 2 | Deposit final | safe height | Ethereum 12 blocks, about 144 s; BNB Smart Chain 15 blocks, about 7 s; Solana "confirmed", about 1 s (`packages/shared/src/chains.ts:48,63,77`) |
| 3 | Split | nothing: `planDeposit` in the monitor's own transaction, then `scheduler.wake()` and `laneFunder.wake()` | `app.ts:122-125` |
| 4 | Gate | nothing: store only (`gateOf`, `engine/lane-waits.ts`) | first live transfer: the owner's approval, minutes to hours (ADR 0005) |
| 5 | Quote | gas and balance reads, then Relay | about 1 to 2 s; the next quote of the process 20 s later keyless, 1.3 s keyed (`chains/relay/client.ts:35-36`) |
| 6 | Start | one database transaction, then `bridge.tick()` | `app.ts:183` |
| 7 | Approval (EVM origin only) | signed, sent, one block | Ethereum about 12 s, BNB Smart Chain under 1 s; receipt polled every 2 s (`engine/bridge.ts:73`) |
| 8 | "Approval confirmed" | a fixed 1 s wait before the deposit is signed | `engine/bridge.ts:713` |
| 9 | Deposit | signed, sent, one block, receipt read | as step 7; Solana: one transaction, no approval |
| 10 | Fill | Relay's solver | 1 to 4.5 s (the `timeSec` of `packages/shared/src/lane-routes.ts:31-62`, Relay's own estimates of 2026-12-17) |
| 11 | Fill seen and final | destination monitor (boosted by `onAwaited`, `app.ts:151`), then the destination's safe height | as steps 1 and 2 for the destination chain |
| 12 | Arrival credited | the stepper's own poll: nobody wakes it when the held deposit is recorded | every 2 s in the first 60 s, then 15 s, then 60 s after 5 minutes (`engine/bridge.ts:65-73,986`) |
| 13 | Buy | `scheduler.wake()` | `app.ts:150` |

### 2.2 The six pairs (ESTIMATED, one deposit on an idle engine, approval already given, Relay key absent)

| From > to | 1-2 seen and final | 5-6 quote | 7-9 origin | 10 fill | 11-12 arrival | Total | Largest part |
|-----------|-------------------:|----------:|-----------:|--------:|--------------:|------:|--------------|
| Solana > BNB | 1 to 21 s | 1-2 s | 2-3 s | 1 s | 9-13 s | 15 to 40 s | idle poll, BNB confirmations |
| BNB > Solana | 7 to 27 s | 1-2 s | 5-8 s | 1 s | 2-6 s | 16 to 44 s | idle poll, two transactions |
| Solana > Ethereum | 1 to 21 s | 1-2 s | 2-3 s | 4 s | 150-165 s | about 2.7 to 3.2 min | Ethereum confirmations of the fill |
| BNB > Ethereum | 7 to 27 s | 1-2 s | 5-8 s | 3-4.5 s | 150-165 s | about 2.8 to 3.4 min | the same |
| Ethereum > Solana | 144 to 164 s | 1-2 s | 25-40 s | 1 s | 2-6 s | about 2.9 to 3.6 min | Ethereum confirmations of the deposit, two Ethereum blocks |
| Ethereum > BNB | 144 to 164 s | 1-2 s | 25-40 s | 1 s | 9-13 s | about 3.0 to 3.7 min | the same |

A strategy on three chains adds 20 s to its second transfer (no key). A fill on Ethereum is credited after the stepper's first
minute, so step 12 runs on the 15 s cadence there (0 to 15 s, counted above).

### 2.3 Which waits are avoidable

| Wait | Avoidable | How |
|------|-----------|-----|
| Idle poll, up to 20 s | no, by design | a setting (`DIVERSIFY_POLL_IDLE_MS`); costs RPC calls |
| Ethereum's 12 confirmations, 144 s, deposit or fill | only by the owner's decision | proposal A6 |
| 20 s between quotes | yes | A3 (a Relay key; a setting, no code) |
| Groups of one strategy quoted one after another | yes | A4 |
| 1 s "Approval confirmed" | yes | A2 |
| Stepper poll before the arrival is credited (0 to 2 s, 0 to 15 s on Ethereum) | yes | A1 |
| Funder tick after a refund or an arrival that released held deposits, up to 30 s (`app.ts:150` wakes only the scheduler) | yes | A1 |
| Funder tick after the owner's approval, decline or an expired proposal, up to 30 s | yes | A1 |
| Approval as a separate mined transaction (one block) | partly, Ethereum USDC only | B4 |
| Signing the deposit before the approval is mined | no | the deposit is simulated against chain state before signing (rule 4); it would fail the check |
| Quoting before the deposit is final | no gain | the quote takes 1 to 2 s of a 144 s wait and would be stale |

## 3. Proposals

Order: by value for effort. "Build": no rule or ADR changes. "OWNER": a rule or ADR changes; ask first.

| # | Proposal | Gain | Risk to money | Size | Decision |
|---|----------|------|---------------|------|----------|
| F1 | Pause after refunds (bug 5.1) | stops an unbounded loop of paid transfers | lowers it | S | **Built** |
| F2 | One lane's groups pass the size gate together (bug 5.2) | no transfer that leaves a lane below its minimum | lowers it | S | **Built** |
| A1 | Wake instead of tick, three places | up to 30 s after refund, release or approval; up to 15 s per arrival on Ethereum | none | S | **Built** |
| A3 | Relay API key | 18.7 s off every second quote | none | none (setting) | Owner obtains a key |
| A2 | Drop the 1 s wait after the approval | 1 s per EVM transfer | none | S | **Built** |
| B1 | Net positions over all lanes, not pairs | 3 lanes, $5 to $50 deposits: 7 to 22% fewer transfers, cost down 5 to 19%, waiting money down 40 to 46% | none: no signature involved | M | Build, with an ADR 0011 note |
| B2 | Net USDT against USDC inside a peg band | mixed-coin deposits of $5 to $10: cost down 31 to 59%; split-deposit rounds: all of it | a lane holds the other coin; bounded by the band | M | OWNER |
| A4 | Quote a strategy's groups together, start in order | 3 lanes: second transfer 1 to 2 s sooner (after A3) | needs F3 first | M | Build |
| F3 | One in-flight source transaction per EVM wallet across lane transfers | removes a class of failed transfers (NOT VERIFIED on a node) | lowers it | S | **Built** |
| C1-C5 | Simplifications (section 6) | less code, fewer codes to explain | none | S each | C1, C3 **built**; the rest: Build |
| B3 | A settle window before the first quote | $100 deposits, 3 lanes: cost 0.123% to 0.103% (k=2), with B1+B2 to 0.074% | none | S | OWNER (slower) |
| A6 | Fewer confirmations for a Relay fill on Ethereum | up to 2 minutes per transfer to Ethereum | a reorged fill credited | S | OWNER; not recommended |
| B4 | EIP-3009 permit for USDC from Ethereum | one Ethereum block (12 s) and one approval's gas, about $0.02 | a new signature type to verify | L | OWNER; not recommended now |

### F1. Pause after refunds

Today: `failurePause` (`engine/lane-waits.ts:207-213`) counts `failedMovesInARow` (`db/bridge-store.ts:441-450`), which counts
`FAILED` operations only. A refunded transfer ends `SETTLED` then `DELIVERED`, its refund is credited as owed again, and no outcome
is stored for the group, so the gate is open at the next funder round.

Change:
- `db/bridge-store.ts`: record on the operation that it ended in a refund (the stepper knows: the arrival is on the source wallet,
  or Relay's status is `refund`); `failedMovesInARow` counts refunded operations as failures.
- `engine/lane-waits.ts`: `failurePause` then applies as it does for failures (pause from the second in a row, 1 to 30 minutes).
  Wait code: `provider`, reason "Relay returned the last N transfers; the next try waits".
- A refund short of the sum by more than the route's fee is an event for the owner (today accepted silently down to 90%,
  `engine/bridge-relay.ts:48,286`).

Test: `refund-loop.test.ts` in the scratch directory becomes `test/lanes/bridge-lane.test.ts` "a lane whose transfers Relay keeps
refunding"; it must show at most two starts, then a wait.

**Built.** Measured by that test: starts after 0, 0, 0, 0, 0 minutes before; 0, 0, 1, 2, 4 after (then 8, 16, 30, 30...).
- No new column: a refunded transfer is one whose credit (`credits.transferred_from`) is on its source wallet, which the stepper
  writes in the write that settles it. `failedMovesInARow` counts it and says how many of the row were refunds.
- One refund, then a transfer that arrived, is no row. A transfer the owner cancelled or settled by hand (`resolve`), or a switch
  stopped, ends the row as it did for failures.
- A mixed row counts as one: a refund, then a deposit that never landed, is two in a row, and the next try waits a minute. The first
  retry of either kind alone is immediate.
- The short refund is told as `lanes.refund_short` (level error) when it is short by more than the quote's `costUsd` (the whole
  quoted cost of the transfer, not only the route's fee: the nearest figure the operation stores). It is still credited as it came;
  the 90% floor is unchanged.
- The panel words a `provider` wait as "The transfer service didn't answer. Next try {time}". For a row of refunds that is not quite
  it; the server's `reason` says "Relay returned the last N transfers". Panel copy was not changed.
- Not changed: the cap of 30 minutes. A lane Relay refunds for a whole day is still tried about 50 times; each costs the origin's fees.
  A longer cap for refunds is a number for the owner.

### F2. One lane's groups pass the size gate together

Today: `potShortfalls` sums every group owed to a lane (`lane-waits.ts:113-119`), the size gate judges each group alone
(`lane-waits.ts:279`).

Change, in `potShortfalls` or a step before it in `LaneFunder.fundStrategy`: compute which groups pass their own size gate
(`planOwed` per group, pure, already there); judge the lane's need on its pot plus **those** groups only. Groups that cannot move
do not justify a move. Pure function in `packages/shared/src/lanes.ts` (`movableOwed(groups, routes, limitPct)`), unit-tested;
`potShortfalls` takes its result.

Both threshold lanes (minimum batch) and ADR 0016 lanes (one token) use the same sum, so both are fixed.

Test: `partial-arrival.test.ts` moves to `test/lanes/lane-timing.test.ts`; expected: both groups wait with code `pot`.

**Built**, with one difference. The whole sum is still read first (short of it, every group waits with `pot`, as before). When it is
enough, the need is read again with only the groups `movableOwed` keeps. If those are not enough, they wait with `pot` (have: the pot
plus what can move), and the groups too small to move say `size` with the amount that ends it, not `pot`: an existing test holds a
single group below the smallest transfer to its `size` reason once the pot is there, and "the pot must reach $25" would be untrue for
money the pot is not short of. In the measured case: $14 USDC waits with `pot` (14 of 25), $12 USDT with `size` (12 of 16.07); a
deposit that brings the USDT to $16.40 moves both.
- Not covered: a group the model lets through and Relay's quote then refuses (over the limit) while its sibling has already started.
  Only quoting a lane's groups before starting any (A4) closes that.
- Tests: `lane-timing.test.ts` (threshold, four cases, real and test money apart), `thin-pot.test.ts` (ADR 0016), `planner.test.ts`
  (`movableOwed`).

### A1. Wake instead of tick

1. `app.ts:150`: `onCredited: () => { scheduler.wake(); laneFunder.wake(); }`. A refund leaves owed credits; an arrival releases
   held deposits (`engine/lane-holds.ts`) that may owe other lanes.
2. `engine/lane-approval.ts` (approve, decline, and the 409 of an expired quote) and the route in `api/` that calls it: call
   `laneFunder.wake()` after the transaction, so the next group or the re-proposal does not wait for the tick.
3. `engine/monitor.ts`: when a deposit is stored with note `lane:held` (the hold branch of `scanWallet`), call a new hook
   `onHeld(chain)`; `app.ts` wires it to `bridge.tick()`. The stepper then reads the arrival at once instead of at its next poll.

Tests: one per hook with fake timers, in `test/lanes/bridge-lane.test.ts` (the `makeEngine(hooks)` harness takes hooks already).

**Built.**
1. As written; the monitor and the stepper share one callback in `app.ts`.
2. In the route (`api/routes-crosschain.ts`), not in `lane-approval.ts`: the funder is woken after every answer to a lane proposal
   (approved, any refusal, and the cancel that is "Not now"). After "Not now" the pass only settles the books; nothing is proposed
   for 6 hours.
3. `onHeld(walletId)`, not `(chain)`, wired to `BridgeEngine.arrivalSeen`: `bridge.tick()` alone steps only what is due, and a
   transfer waiting for its fill is not. `arrivalSeen` makes the lane transfers waiting on that wallet due (`hastenAwaited`) and
   wakes the loop. Measured on the simulated clock: a fill recorded when Relay is asked once a minute is credited within 0.5 s.
- No circle: a funder pass and a step wake nothing by themselves; a step never makes the monitor store a deposit; a transfer Relay
  still calls pending is looked at once and returns to its pace (tested); a refund wakes the funder, which starts the first retry at
  once and pauses after the second (F1).

### A2. Drop the 1 s wait

`engine/bridge.ts:713`: `return this.wait(fresh, "Approval confirmed", 1_000)`. Call `signNextSource(fresh)` in the same step, as
line 758 already does for the other branch. The checks before a signature (`startBlocker`, gas, simulation) run inside
`signNextSource`, so nothing is skipped.

**Built**, through the idle branch rather than `signNextSource` directly: the branch that finds nothing in flight became
`sourceIdle`, and a mined approval goes into it in the same step. So the checks of that branch (a switch off waits 30 s, an order
about to expire ends the transfer) run as they did one second later. Eight tests that put something between "approval seen" and
"deposit signed" now set it before the one step; their assertions are unchanged.
A review found what the one step had lost: a node a block behind the receipt shows no allowance, and the deposit's simulation then
ended the transfer. The allowance is now read first (a wait of 2 s, never a failure), and the deposit is simulated at the approval's
block and signed above its nonce.

### A3. Relay API key

A setting, no code: the client already spaces 1.3 s with a key. DOCUMENTED limit: 50 quotes a minute per app without a key
(bridge-routes research, 2026-12-24). Say so on the Cross-chain settings screen when a strategy has three lanes and no key.

### A4. Quote together, start in order

`LaneFunder.fundStrategy` handles groups one by one: reads, quote, verify, start. With a key, quote all open groups of the strategy
concurrently (`Promise.all` over `fund`'s read-only half), then run `startLaneTransfer` for each in a fixed order. Caps are checked
inside the start transaction, so a second start that would pass a cap fails there as today. Requires F3: two operations of one EVM
wallet started in the same second sign one after another.

### F3. One in-flight source transaction per EVM wallet

`signNextSource` (`engine/bridge.ts:648-652`) holds `executor.exclusive(wallet)` while signing and refuses when
`executor.inFlight(wallet)`; `inFlight` reads executions only (`engine/executor.ts:368-370`). A second lane transfer of the same
wallet therefore signs while the first one's approval or deposit is unmined, with the nonce the node reports as pending
(`chains/evm/driver.ts:772`). On a node that does not hold the first transaction (a load-balanced public RPC) both get the same
nonce: one is dropped, its operation fails and is retried. Money is safe (a transaction is stored before it is sent, never
re-signed); the cost is a failed transfer and a retry pause. NOT VERIFIED against a node.

Change: in `signNextSource`, also wait when another bridge operation of this source wallet has a source transaction in state
`signed` or `submitted` (a query in `db/bridge-store.ts`), or pass `minNonce` = that transaction's nonce + 1 (the driver takes it,
`driver.ts:773`). The first is simpler and costs one block.

**Built**, the first way, over every bridge operation (a manual bridge shares the nonce too). `nonceHolder`: another operation in
`SOURCE_SUBMITTED` or `BRIDGE_PENDING` with a transaction of this wallet signed or sent, not mined, that carries a nonce.
- Solana is not serialised: its transactions carry no nonce, so they are never a holder.
- A restart behaves the same: the answer is read from the stored transactions.
- No deadlock: a transfer that waits has nothing in flight itself, so two can't wait for each other. An operation that waits for
  the owner (`RECOVERY_REQUIRED`) holds nothing, as for the executor (`bridgeHeldWallets`).
- A stuck transaction (fees above its ceiling, 30 minutes and more) holds the wallet. A transfer already started waits behind it
  with its reason and ends at its 10-minute start deadline, nothing signed. Added to the proposal: the funder starts nothing from a
  wallet whose nonce has been held for over a minute (wait code `other`, with the reason), or it would start, wait 10 minutes and
  fail in a row for as long as the first is stuck. Inside the first minute it still starts, and the stepper orders the two.
- Not done: the same check before the mint a CCTP bridge signs on its destination wallet.
- Still NOT VERIFIED against a node; the tests hold the ordering on the fake chain.

### B1. Net positions over all lanes

Today (`engine/lane-netting.ts:78-110`): for each pair of lanes, opposite debts in the same coin cancel. Debts that form a chain
(A owes B, B owes C) or a circle do not.

Rule: per coin, each lane has `out` (what it holds for others) and `in` (what others hold for it). It keeps `min(out, in)` of its
own money: those credits lose `reserved_for_lane`, exactly what pair netting does today. What remains: lanes with `out > in` pay
`out - in`, pointed at lanes with `in > out`, largest payer to largest receiver. Every lane ends with the same total as before;
no money moves; no signature. Pairs are the two-lane case of the same rule, so `netOppositeDebts` is replaced, not joined.

Where: a pure `netPositions(debts): { freed, redirected }` in `packages/shared/src/lanes.ts`; `lane-netting.ts` applies it in one
transaction (free credits; re-point a credit's `reserved_for_lane` where the receiver changed). A credit stays unique on
(deposit, strategy, lane) (`db/db.ts` `credits_deposit`): re-pointing must merge into an existing row for that lane.

Numbers (MEASURED on the model, `sim.mjs`: 2,000 deposits, 8 seeds, limit 0.5%, fees from the 2026-12-17 fit; shares 60/20/20,
deposits 50% Solana, 40% BNB, 10% Ethereum, one coin):

| Deposit | Transfers per 100 deposits | Cost, % of deposits | Waiting money, $ |
|--------:|---------------------------:|--------------------:|-----------------:|
| $5 | 14.7 > 11.6 | 0.115 > 0.096 | 13.7 > 8.2 |
| $10 | 39.0 > 30.5 | 0.147 > 0.119 | 13.3 > 7.8 |
| $50 | 139 > 130 | 0.151 > 0.144 | 9.6 > 5.1 |
| $100 | 200 > 200 | 0.141 > 0.141 | 0 |

No effect with two lanes, or once every debt moves the moment it appears ($100 and up: there is nothing left on the books to
net). Circles alone add nothing worth a separate feature: with shares 1/3 each and uniform deposits the cost moved by 0.000 to
0.005 points either way. The gain is chains, not circles.

ADR 0011 point 7 describes netting as between two lanes: amend its wording in the same change. No rule of `AGENTS.md` changes.

**Built** (2026-12-25, ADR 0028), as steps rather than positions: two debts that meet in a lane cancel one at a time
(`packages/shared/src/lane-netting.ts` `nextNetting`), so a credit that can't be split or pointed elsewhere only shortens a step.
Measured through the real engine (`apps/server/test/scenarios/savings.test.ts`, `SCENARIOS=full`: 200 deposits, seed 1, the
same shares and places, one coin; before > after):

| Deposit | Transfers per 100 deposits | Cost, % of deposits | Waiting money, $ |
|--------:|---------------------------:|--------------------:|-----------------:|
| $5 | 13 > 11 | 0.098 > 0.085 | 10.0 > 5.9 |
| $10 | 29 > 25.5 | 0.112 > 0.101 | 10.5 > 6.3 |
| $50 | 169.5 > 142.5 | 0.156 > 0.135 | 5.4 > 3.4 |
| $100 | 200 > 200 | 0.119 > 0.119 | 0 |

### B2. Net USDT against USDC (OWNER)

Rule today: same coin only (ADR 0011 point 7), because a netted debt means the lane keeps a coin other than the one a transfer
would have delivered. Proposal: net across coins while both trade inside a band (say 0.2%) by the engine's own price source; the
lane's pot already holds either coin today: a deposit in USDT or USDC is credited and spent as it is (`planner.ts:74,97`).

Numbers (same simulation; "natural coins": USDC on Solana and Ethereum, USDT on BNB):

| Case | Cost today, % | With B2, % | With B1 + B2, % |
|------|--------------:|-----------:|----------------:|
| 2 lanes 70/30, $5 deposits | 0.210 | 0.087 | 0.087 |
| 2 lanes 70/30, $10 | 0.188 | 0.129 | 0.129 |
| 3 lanes 60/20/20, $10 | 0.223 | 0.142 | 0.123 |
| 3 lanes 60/20/20, $50 | 0.146 | 0.134 | 0.128 |
| Split-deposit rounds, 2 lanes, $10 a round | 0.173 | 0.000 | 0.000 |
| Split-deposit rounds, 2 lanes, $100 a round, settled once per round (B3) | 0.073 | 0.000 | 0.000 |

Risk: a de-peg between netting and the buy leaves a lane holding the weaker coin; the band and the existing price checks of a
buy bound it. It is the owner's call because it changes which coin a lane ends up with.

**Built** (2026-12-25, ADR 0028; the owner left the decision to the orchestrator). The band is 0.25%, not the 0.2% above: the
six coins read $0.9984 to $1.0004 that day. Measured through the real engine (same test; "today" is same-coin pairs, the third
column is what is built; transfers per 100 deposits in brackets):

| Case | Cost before, % | With B1 + B2, % |
|------|---------------:|----------------:|
| 2 lanes 70/30, $5 deposits | 0.204 (34.5) | 0.080 (13) |
| 2 lanes 70/30, $10 | 0.206 (69.5) | 0.131 (43) |
| 3 lanes 60/20/20, $10 | 0.187 (51) | 0.112 (29.5) |
| 3 lanes 60/20/20, $50 | 0.156 (175) | 0.128 (142.5) |
| Split-deposit rounds, 2 lanes, $10 a round | 0.192 (33) | 0.000 (0) |
| Split-deposit rounds, 2 lanes, $100 a round, seen together | 0.088 (100) | 0.000 (0) |

"Split a deposit by the other lanes' actual shortfall" was asked for. It reduces to B1 + B2: a debt owed to a lane that itself
owes money is cancelled at settle time, which is the same arithmetic done on the books instead of at the split, and keeps
`creditLanes` a pure proportional split. Two related gaps, both small: money already in transit to a lane is not counted in
`potShortfalls` (`lane-waits.ts:113-135` reads the pot and owed groups only), so a second deposit can move earlier than needed,
never later; and the funder never passes a preferred destination coin (`lane-waits.ts:279`), so the delivered coin is the model's
cheapest, mostly USDT.

### B3. A settle window (OWNER)

With deposits of $100 and more every debt moves at once, so netting never sees the second half of a split deposit. Waiting a
short time before the first quote lets it. MEASURED (`sim-window.mjs`, 3 lanes, $100 deposits, natural coins): settling every
second deposit costs 0.103% against 0.123%, with B1 + B2 0.074%. In the split-deposit case with B2 the cost is zero.

Sketch: `crossChain.settleDelaySec` (default 0 = today). When above 0, a group younger than the delay waits with code `nextBuy`
and a time; the funder is woken at that time. Only worth it together with B2; the owner trades seconds for cents.

### A6. Fewer confirmations for a fill on Ethereum (OWNER, not recommended)

144 s of every transfer to Ethereum is the 12 confirmations before the monitor's held deposit counts
(`engine/bridge-relay.ts` `arrival` reads the stored deposit). A fill could be credited at a lower depth because Relay's status
also says `success`. A reorg would then leave a credit without money until the solver's transaction lands again. The gain is two
minutes on the slowest chain, where buys are the rarest. Leave it.

### B4. Permit for USDC (OWNER, not recommended now)

DOCUMENTED (Relay, read 2026-12-24): `usePermit` on the quote enables EIP-3009 for supported currencies such as USDC; the quote
then returns signature steps posted to `/execute/permits`; with the newer approval proxy there are two signatures in a fixed
order. Sources: <https://docs.relay.link/references/api/get-quote>, <https://docs.relay.link/features/gasless-swaps>,
<https://docs.relay.link/references/api/execute-permits>.

- Applies to: USDC from Ethereum. USDT on Ethereum has no permit (secondary source,
  <https://www.spark.money/glossary/permit-signature>). Whether the Binance-pegged USDC and USDT on BNB Smart Chain implement
  permit or EIP-3009: NOT FOUND. Solana needs no approval.
- Gain: one Ethereum block (about 12 s of about 200) and one approval's gas (about 46k gas, about $0.02 at the $0.38 per million
  gas the route model uses; ESTIMATED).
- Cost: the adapter refuses signature steps today; a typed-data signature is a new kind of untrusted input to verify field by
  field (rule 4), and a signed authorization cannot be "stored before it is sent, never re-signed" in the way a transaction is
  (rule 1) without new state. Large, for cents and seconds on one coin of one chain.

## 4. Rejected

| Idea | Why not |
|------|---------|
| Sign the deposit before the approval is mined | fails the pre-signature simulation; saves one block |
| Merge a wallet's USDT and USDC groups with a local swap, then one transfer | a swap on Ethereum costs $0.25 to $0.28 fixed (`lane-routes.ts:44,49`), more than the second transfer's $0.06 |
| A second provider to choose from per transfer | bridge-routes research: saves $0.02 to $0.18 a month |
| Standing approval to Relay's depository | exact approvals are rule 4 |
| Quote before the deposit is final | no time saved |

## 5. Defects

### 5.1 A refunded transfer restarts at once (MEASURED)

`refund-loop.test.ts`: $4,000 lands on Ethereum, $1,600 is owed to BNB Smart Chain. Relay refunds every transfer (the test
returns 99% each time; the engine accepts a refund down to 90%). Result: **6 transfers in 6.1 minutes** (the test stops at 6),
$1,600.00 > 1,584.00 > 1,568.16 > 1,552.48 > 1,536.95 > 1,521.58. Nothing but `dailyTransferUsd` stops it. The repository's own
test asserts the restart (`test/lanes/bridge-lane.test.ts:309-310`), so the first retry is intended; the missing part is the
pause after the second. In production the loss per loop is the origin's fees plus what the refund is short of, not the test's 1%.
Fix: F1. **Fixed.**

### 5.2 A lane is sent a part that it cannot spend (MEASURED)

`partial-arrival.test.ts`: threshold schedule, minimum batch $25; $35 USDC and $30 USDT land on Ethereum, so $14 USDC and
$12 USDT are owed to BNB Smart Chain. The need is judged on $26 ("move"); the size gate lets $14 go (smallest transfer $13.20) and
holds $12 (smallest $16.07). Funder output: `started`, and `Waits until $16.07: moving $12.00 costs 0.65%`. The lane receives
about $14, buys nothing, and the transfer was paid for. The same holds for ADR 0016's one-token rule, which uses the same sum.
Fix: F2. **Fixed.**

### 5.3 Two lane transfers of one EVM wallet sign side by side (trace, NOT VERIFIED on a node)

Trace in F3. Reachable today on a strategy with three lanes: a deposit on Ethereum makes two groups, the funder starts both in
one round, the stepper signs the first approval, and the second operation passes the same check. Also with two lanes and a deposit
in each coin (the case the tests use). **Fixed** (F3).

### 5.4 Smaller

- A fill that arrives after the owner resolved a transfer as lost is planned as a new deposit (split again by shares). Not a
  loss; the split may differ from the original debt. Trace only.
- `apps/server/src/engine/placement.ts:315` calls `laneRoutes` without `LANE_RUNNABLE` (reported by the bridge-routes research);
  placement then prices with plan-only routes.

## 6. Simpler

| # | What | Where | Change |
|---|------|-------|--------|
| C1 | The start conditions are written three times | `startBlock` (`lane-funder.ts:169`, from `lane-waits.ts`), `startBlocker` (`bridge.ts:1250`), `moveRetry` (`db/bridge-store.ts:471-472`) | one pure `laneSwitches(settings, strategy, vault, mode)` returning a wait code; all three call it. **Built** as `laneSwitchOff`, `movesOff` and `signingOff` in `packages/shared/src/lanes.ts`; the owner's approval (`lane-approval.ts`) was a fourth copy and calls it too. The strategy's own state stays with each caller: their order of checks differs, and it was kept |
| C2 | `cap` and `inTransitCap` | `WaitCode` (`packages/shared/src/lanes.ts:74-95`) | one code `cap` with a field saying which limit; the panel shows the reason text either way. A contract change: `pnpm contracts:update` |
| C3 | `other` is used for the failure pause | `lane-waits.ts:212` | use `provider` (F1 does this); `other` then has no producer left in the funder and can go once the panel does not match on it. **Built** for the pause. `other` still has producers in the funder (no gas, money not free, a refusal inside the start transaction, a thrown error, a held nonce), so it stays |
| C4 | Gas and balance are read by the funder, then again by the stepper before each signature | `lane-gas.ts`, `bridge.ts:653`, `bridge-relay.ts` `verify` | keep the stepper's (it guards the signature); the funder's `hasMoveGas` stays only as the reason for a wait, read from the same cached snapshot within one round |
| C5 | Two global switches for one thing | `crossChain.enabled` and `crossChain.autoLanes` (`db/bridge-store.ts:472`) | OWNER: one switch "moves between chains", if no screen needs them apart; otherwise leave |
| C6 | Pair netting | `lane-netting.ts` | replaced by B1's one rule; no second code path. **Built** (2026-12-25) |

None of these changes a guarantee. C2 and C5 are visible outside (a contract and a setting).

## 7. Not verified

- Every duration in section 2 is worked out from constants and block times, not timed on a network. The fill times are Relay's
  own estimates from the 2026-12-17 quotes.
- The simulation uses the fitted cost model of 2026-12-17, face-value coins, and deposits of one size per run; it has no
  schedule (money is needed at once) and no failures. The quotes of 2026-12-24
  (`apps/server/test/fixtures/relay-quotes-2026-12-24.jsonl`, `docs/research/2026-12-24-bridge-routes.md`, "Measured again") are
  not used here. Against them the model's fixed part of every Ethereum row is $0.024 to $0.045 too high, and the share of
  USDT to USDC rows about 4 bps too high, of USDC to USDT rows about 4 bps too low. So the absolute costs above are somewhat
  high for Ethereum pairs and the smallest transfers to and from Ethereum somewhat lower than modelled; the comparisons between
  netting rules count transfers and moved money and do not depend on it.
- F3's failure needs a node that reports a stale pending nonce; not reproduced.
- Permit support of the BNB Smart Chain stablecoins: not found. Relay's permit flow was read from its documentation only.
- The peg band of B2 was a placeholder (0.2%); built as 0.25% with its reason in ADR 0028.
