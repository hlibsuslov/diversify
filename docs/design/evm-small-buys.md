# Small buys on Ethereum (design; A, B and D built, C and E not)

Status: proposal of 2026-12-19 (issue #26), written against main `9ed6f66`. **Options A and B are built** (2026-12-24, "What was built"
below). **D is built** as a per-strategy wait of at most 12 hours, off by default ([ADR 0025](../adr/0025-wait-for-cheap-ethereum-gas.md),
2026-12-25; its rule is the 7-day median, not the one sketched below). C and E are not built. The sections after "What was built"
describe the engine of 2026-12-19.

## What was built (2026-12-24)

| Part | State |
|---|---|
| A: approval counted once | built, per router: the first leg of each router pays the approval (`legNeeds` in `engine/fees.ts`, `dropSmall` in `allocator.ts`) |
| A: headroom of 25% | built (`PLAN_FEE_ROOM`), given up where it would cost a leg |
| A: the route's own gas | built: what the quote tells and what the built swap is simulated at raise the fee that is checked, never lower it |
| A: actual fee % of a batch | built: `fees` in a batch's trace, shown in the panel in place of the estimate |
| B: a surplus is remembered | was already built by [ADR 0016](../adr/0016-auto-spends-a-thin-pot.md) for `maxAssetsPerBuy: "auto"`; with a fixed number of tokens it is forgotten on purpose |
| The preview follows the floor and the carry-over | was already built (the preview runs the planner) |

**What a plan knows of a route.** The router is not chosen until a buy is quoted, so the plan uses the last quote of each token on this
wallet (`params.swapRoute`, `Store.lastSwapRoutes`). The gas in it is a provider's word, so a plan believes it for 6 hours and up to 4 times a typical
swap (600k gas): at 0.1 gwei and 2% it holds a pot back until $4.68 at most, and after that a quote is asked again. Both figures are choices, not
measurements. The executor checks the gas as quoted and simulated, without that cap. A token never quoted before is planned as before: its own approval, no headroom. So the
first batch of a strategy is planned as it always was, and the next ones by what it showed. A strategy held to one DEX needs no history.

**Same legs, less bounce.** #26's basket, legs in one deposit, before and after (`test/shared-approval.test.ts`); a property test over
pots of $1 to $40, two baskets, four gas prices and three sets of routes finds no pot with fewer legs, and some with more:

| Gas, limit | $4.40 | $10 | $25 | $50 | $100 | $500 |
|---|---|---|---|---|---|---|
| 0.1 gwei, 2% | 2 = 2 | 5 = 5 | 7 = 7 | 7 = 7 | 7 = 7 | 7 = 7 |
| 0.1 gwei, 1% | 1 = 1 | 2 = 2 | 5 = 5 | 7 = 7 | 7 = 7 | 7 = 7 |
| 1 gwei, 2% | 0 = 0 | 0 = 0 | 1 = 1 | 2 = 2 | 5 = 5 | 7 = 7 |
| 8 gwei, 2% | 0 = 0 | 0 = 0 | 0 = 0 | 0 = 0 | 0 = 0 | 3 = 3 |

At 0.1 gwei and 2% a leg that follows another one's approval needs $1.35 (the swap × 1.25) where it needed $1.44; a leg that opens a router
needs $1.44, or $1.80 when that costs no leg.

**The executor** holds each buy to `maxFeePct` itself, as before. It counts an approval only when the built transactions hold one, so
a buy whose allowance is there is checked without it. The check runs before the build, after it, and once more before signing with the
simulated gas.

**Left as it was, on purpose or for lack of a cheap way:**
- Shared fee budgets (`portfolio`, `hybrid`) and vaults count an approval for every buy: the budget is split equally over the buys, and a
  vault's swaps approve inside themselves. A shared budget doesn't weigh a route's gas either.
- Clearing a stale allowance first (`approve-reset`) is not counted, as before.
- The Uniswap API tells no gas for its quotes; the simulation of the built swap does.
- A swap that follows its own approval is not refused for its gas, after a restart in between either: the approval is paid by then. The next plan
  knows the gas. A buy quoted again after its approval is still held to `maxFeePct` with a typical swap's fee and what it paid, as always.
- A follower that needs an approval of its own (the payer is tried again later, another strategy raised what the allowance has to cover, the 30
  minutes of a Permit2 allowance are over) and can't pay for it waits behind an open buy planned before it through the same router, up to an
  hour in all. With none left it goes back to the pot; under `keep` that money joins the token's next buy.
- The smallest deposit, previews' costs, the gas refill and the depth cut still count an approval per buy: they ask for a little more than needed.

## Problem, in numbers

One buy on Ethereum costs the same gas whatever its size. The engine's model (`chains/evm/fees.ts`): a swap 150k gas, an
approval 50k (two while the Uniswap API venue is on), a token send 65k. ETH at $1,440 (issue #26: 0.0005 ETH = $0.72,
2026-12-11). Gas was ~0.1 gwei on 2026-12-11 and 2026-12-17 and 8 gwei on 2026-12-04 (`docs/CHAIN_LANES.md`).

| Gas | One buy (swap + approval) | Smallest buy at 2% | at 1% | Deposit that buys all 7 of #26's basket at 2% |
|---|---|---|---|---|
| 0.05 gwei | $0.014 | $0.72 | $1.44 | $10.67 |
| 0.1 gwei | $0.029 | $1.44 | $2.88 | $21.33 |
| 0.3 gwei | $0.086 | $4.32 | $8.64 | $64 |
| 1 gwei | $0.29 | $14.40 | $28.80 | $213 |
| 8 gwei | $2.30 | $115 | $230 | $1,707 |

Forwarding to a HOLD address adds a token send (+33%); the Uniswap API venue adds a second approval (+25%).

What the planner on main does with #26's basket (weights 22.5 / 19.5 / 14.5 × 3 / 7.75 / 6.75%), `maxAssetsPerBuy: "auto"`, catch-up
off, one deposit, computed by running `feeFloor` and `splitBatch` from main with the figures above:

| Gas, limit | $4.40 | $10 | $25 | $50 | $100 | $500 |
|---|---|---|---|---|---|---|
| 0.1 gwei, 2% | 2 legs (1.3%) | 5 (1.4%) | 7 (0.8%) | 7 (0.4%) | 7 (0.2%) | 7 |
| 0.1 gwei, 1% | 1 (0.65%) | 2 | 5 | 7 | 7 | 7 |
| 1 gwei, 2% | waits | waits | 1 (1.15%) | 2 | 5 | 7 |
| 8 gwei, 2% | waits | waits | waits | waits | waits | 3 (1.4%) |

In brackets: the batch's fees as a share of the deposit. The same deposit repeated, with what each token is owed carried over
(`owedAfter`), until every token was bought at least once: at 0.1 gwei and 2%, 6 deposits of $4.40 or 3 of $10; at 1 gwei and 2%,
60 deposits of $4.40 or 15 of $25. Fees stay under the limit in every row: small deposits now pay with time, as #26 asked.

## How it works today (main `9ed6f66`)

1. **Deposit → pot.** `planDeposit` credits the strategy's share; on a lane wallet it splits by lane (`docs/CHAIN_LANES.md`).
2. **Fee per buy** (`engine/fees.ts`, `buyFee`): swap + one approval for every token-paid buy + the planned sends, × 2.1 through a
   vault. EVM: typical gas × the current effective gas price, cached 30 s (`FEE_CACHE_MS`). One rule for planner and executor.
3. **Floor** (`feeFloor`, `legFloor`): smallest leg = fee / `maxFeePct` (half of it in economy mode). A pot asset that can't pay for
   one leg stays in the pot; with none, the strategy waits: "Accumulating: … the smallest buy within the 2% fee limit is $1.44".
4. **Split** (`splitBatch`): at most `floor(batch / minLeg)` legs, the smallest dropped until every leg clears the floor (instant
   mode), or held with their money kept for their token (`hold`: economy, adaptive, or `maxAssetsPerBuy: "all"`). Catch-up off
   remembers what a dropped token is owed (`engine/owed.ts`), so it goes first next time.
5. **Gas refill** (`gasTopUp`): only when the wallet is below its reserve, sized for the planned swaps, counted in the batch's fee,
   at most 15% of the largest asset, and dropped when it would leave no leg at the floor.
6. **Commit**: credits consumed and buys created in one database transaction.
7. **Executor**, per buy: liquidity cut (ADR 0004, never below the fee floor), then `checkFee` with the same `buyFee` and the buy's
   actual USD in. Over the limit: `fee_limit`, the buy goes back to the pot (`settleUnspent`: kept for its token under policy
   "keep", free and owed under "redistribute") and the lane pauses 5 minutes. One approval covers every open buy of the wallet from
   that token (`allowanceTarget`), so most legs after the first sign no approval.

## What still goes wrong

1. **No headroom at the floor.** The smallest leg is planned exactly at the fee limit. The executor reads the fee again when the
   buy runs: a 7-leg batch on Ethereum runs one transaction at a time per wallet, so the last legs run minutes later, and the base
   fee may rise up to 12.5% a block (EIP-1559). Any rise sends a floor-sized leg back to the pot and pauses the lane for 5
   minutes. This is the bounce #26 describes, now limited to fee spikes, but it hits exactly the small legs.
2. **Every leg is planned with an approval it won't send.** Since #30 one approval covers all of the batch's buys from that token,
   but `buyFee` still counts one per leg, in the planner and in the executor. At 0.1 gwei and 2% the floor is $1.44 where $1.08
   would do: a $4.40 deposit makes 2 legs instead of 3.
3. **The fee is checked against a model, not the route.** EVM quotes carry no gas (`gasEstimate: null` in every EVM venue), so a
   multi-hop aggregator route is checked at the single-hop 150k. Aggregators quoted $0.10 to $0.17 of gas per Ethereum swap on
   2026-12-17 (`docs/research/2026-12-17-liquidity.md`). What a buy really paid is recorded per transaction (`txs.fee`) but never
   compared with the limit, and the panel does not show the actual fee % per batch.
4. **Over-buying is forgotten.** `owedAfter` keeps only positive debts. When a batch can afford one leg, that leg takes the whole
   batch: at 1 gwei and 1%, $50 buys AAVE whose fair share was $11.25, and the $38.75 surplus is not remembered, so the basket drifts
   towards whatever was bought last. Catch-up > 0 does not have this problem (it reads holdings).
5. **No waiting for cheaper gas.** A strategy waits for more deposits only. At 8 gwei a $100 pot waits for $115; at 0.1 gwei the same
   wait ends at $1.44. Gas moved 60× within two weeks in December.
6. **The next-split preview ignores the floor and the owed carry-over** (issue comment), so it shows legs the batch won't make.

## Options

| | What | Saves | Changes money logic | Owner decision |
|---|---|---|---|---|
| A | Plan with headroom; count the approval once per batch; check the route's own gas | the bounces of (1); one more leg in many batches | planner floor, `buyFee`, executor check | no (stricter, never a higher limit) |
| B | Accumulate per token: carry over surplus as well as debt | basket accuracy (4) | `owedAfter` | no |
| C | Route small legs to a cheaper lane | fees on Ethereum legs at high gas | placement per buy size | yes, ADR |
| D | Wait for cheaper gas | fees when gas is high (5) | scheduler wait rule | yes: maximum wait |
| E | One transaction per batch (Universal Router, Permit2) | ~21k gas per extra leg, all approvals but one | executor, settlement per leg | yes: Permit2 |

**A. Fee-aware planning that skips and merges before quoting.** Already the base (#32); three corrections:
- Plan the floor at the fee × 1.25 (`PLAN_FEE_HEADROOM`: two full blocks of base-fee growth), while the executor still holds each
  buy to `maxFeePct` itself. A stricter plan, not a higher limit.
- Count the approval once per (wallet, input token, spender) per batch: on the largest leg, which must clear swap + approval on its
  own; the other legs clear the swap. The executor counts an approval only when the allowance it reads doesn't cover the buy.
  Measured: approval once + 25% headroom gives the same number of legs as today in every row of the table above (2, 5, 7, 7 at 0.1
  gwei; 0, 0, 1, 5 at 1 gwei), with the spike bounce gone.
- Estimate the gas of the swap actually built (`eth_estimateGas` on the transaction about to be signed; the executor already
  simulates it) and check the larger of that and the model in `checkFee`. After the buy, record the actual fee % and say when it
  went over the limit (a log line and the batch view; nothing to undo).

**B. Accumulate per token.** Hold mode and policy "keep" already accumulate per token. For catch-up off, keep a signed carry-over:
a token bought above its fair share gets a credit that lowers its next scores. Same table and key (`owed:<lane>`), pure function,
no money state.

**C. Route small legs to a cheaper lane.** Measured against the rules, it rarely helps:
- Moving money is not free: Ethereum USDT → BNB Smart Chain USDT is $0.069 fixed + 7 bps (`docs/CHAIN_LANES.md`, Relay quotes
  2026-12-17), more than one Ethereum buy at 0.1 gwei ($0.029). It only pays at high gas, and only batched.
- Rule 3 (native issuance): LINK and UNI on BNB Smart Chain are Binance-Peg copies (`docs/research/2026-12-17-liquidity.md`); their
  round trip at $100 is 0.49% and 0.43% against 0.03% and 0% on Ethereum. For #26's basket there is no other lane.
- Placement is per asset, chosen at basket edit and shown with its reason (ADR 0002). Moving a token's buys between chains by buy
  size splits one position across chains and changes what the owner saw. That is a new ADR, not a planner tweak.
What does fit the rules: rank placement at the size of one leg (typical deposit × weight), not of the batch, so a small weight is
placed on a cheap chain when the basket is edited, in the open.

**D. Wait for cheaper gas.** When the pot can't make a leg at the current fee but could at the cheaper fees of the last 24 h, wait
for the base fee to drop below their 25th percentile (sampled by the scheduler from the snapshots the driver already reads), at
most `maxGasWaitHours`; after that, wait as today (no buy above the limit, ever). The waiting reason says both numbers: "needs
$X more, or gas under Y gwei". Pays with time only.

**E. One transaction per batch.** Several swaps in one Universal Router `execute` with one Permit2 approval. The largest cut
(the 21k base gas of every extra leg, all approvals but one), and the largest change: one signature for several buys, per-leg
accounting from `Transfer` logs, a partial failure reverts all legs. Settlement stays per leg (each buy's `potAmountIn` is
spent or returned once).

## Invariants every option keeps

- The engine never raises `maxFeePct`, and no buy pays more than it of itself (or of its batch under a shared budget). Headroom
  only makes the plan stricter.
- A credit is spent once; money not spent goes back through `settleUnspent` once (UNIQUE source execution). No new money state.
- A signed transaction is stored before it is sent and re-sent, never re-signed (`docs/CROSS_CHAIN.md`, executor).
- Approvals are bounded: never unlimited, at most the wallet's open buys from that token, capped at its balance.
- Bought tokens stay on the chain they were bought on; money moves between chains only as USDT or USDC, between the strategy's own
  wallets (CHAIN_LANES invariants 2 and 3). Option C may only change *where the next buy is made*, never move a bought token.
- A fee that can't be estimated is never zero: the buy waits.
- Weights never change; a token below its weight catches up from later deposits.

## Risks

- Headroom leaves a pot waiting a little longer at the edge of the limit ($1.35 against $1.08 at 0.1 gwei and 2%).
- Approval once depends on the allowance read being current: a node behind the approval's block would see none. #30 already
  simulates at or past the approval's block; the executor's per-buy check must read the same way.
- A gas estimate of the built swap may only raise the fee checked, never lower it below the model; it costs one RPC call per buy.
- D adds a reason to wait that depends on a sampled history: after a restart the history is empty and the rule must fall back to
  today's (no wait for gas).
- E changes what one signature can do; it needs its own guard (every command's recipient is the wallet, every input bounded) and a
  security review before code.

## Recommendation

1. **A now**, in three slices with failing tests first: the approval counted once, the headroom, the route's gas and the actual
   fee % per batch. Together they keep today's leg counts and remove the spike bounces.
2. **B** with A: small, pure, and it makes catch-up off converge on the weights.
3. **The preview** follows the same floor and carry-over (open item 6).
4. **D** after the owner sets the maximum wait. **E** after A has run on mainnet for a while: it is the biggest saving and the
   biggest change. **C** stays out; placement at leg size is a separate, small change to the asset finder.

## Test plan

- Unit (`fee-floor.test.ts`, `allocator.test.ts`): #26's $4.40 over 7 tokens at $0.0216 swap + $0.0072 approval gives 3 legs
  without headroom and 2 with it; the largest leg clears swap + approval; no leg below its floor.
- Executor: the fee rises 20% between plan and run; a leg planned with headroom is bought, without it goes back (today's behaviour,
  kept as the regression). A buy whose allowance is already set is checked without the approval.
- Route gas: a built swap estimated at 300k gas is checked at 300k; one at 100k at the 150k model.
- Carry-over: one leg per batch rotates through all 7 tokens and the holdings end within 2 points of the weights after N batches
  (today they don't).
- D: base-fee history mocked; the pot waits while over the 25th percentile, buys when under it, and after the maximum wait keeps
  waiting with the reason; a restart with no history behaves as today.
- Replay of #26's case on the mock chain: zero buys sent back to the pot, fees ≤ 2% of what was bought.

## Decisions for the owner

Asked 2026-12-19 (#26): default `maxFeePct` on Ethereum, the maximum wait for cheaper gas (answered by ADR 0025), Permit2 and one
transaction per batch, placement per buy size.
