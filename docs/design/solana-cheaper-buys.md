# Solana: fewer and cheaper transactions per buy (research and design, 2026-12-24)

Status: research and proposals; what was built since is marked **Built** under its proposal. Nothing was signed or sent. Live figures were read
on 2026-12-24 between 23:41 and 23:50 UTC from `api.mainnet-beta.solana.com` (Agave 4.5.1, epoch 1124), `lite-api.jup.ag` and
CoinGecko, for a public exchange address as the payer; they are single readings of one calm evening. Scripts, raw answers and the two
tests: `/tmp/claude-0/s/593130167853/scratchpad/solana-fees/` (session scratch: copy what is worth keeping).

## In short

1. **Network fees are not the cost.** A buy pays 5,005 to 15,000 lamports ($0.0003 to $0.0009). 50 buys from $10 pay 0.15% to 0.46%
   of the deposit. Today the priority fee of a stock route at `economy` is 1 to 22 lamports: the fee **is** the 5,000-lamport signature.
2. **Account rent is the cost, and it is a third of what the docs say.** Since 2026-12-10 a token account locks 754,475 lamports
   ($0.046), not 2,039,280. That is still 50 to 150 swaps' fees. A first batch of 50 tokens locks $2.30 on the wallet and, when it
   forwards, another $2.30 on the recipient: 23% to 46% of a $10 deposit, in SOL.
3. **What holds a cheap buy back is the plan, not the chain.** The fee is estimated on the SOL/USDC route, the busiest one: 6,347
   lamports today where a stock swap pays 5,005, and up to 15,000 when that market is hot (D1). A forward is planned at a whole
   signature though a sweep shares one between six (D2). A fill the market maker pays for is planned as a paid swap (D4).
4. **One limit is not held**: the fee limit is checked against that estimate, never against the transaction that is signed (D1).
5. Transaction v1 (4,096 bytes) is live since 2026-09-15, but has no lookup tables and every guard refuses it. Today's single-hop
   swaps are 427 to 533 bytes as v0, so two may already fit in 1,232. The gain is $0.00015 a buy: not first.

## Facts used, with date and source

| Fact | Value | Status, date, source |
|---|---|---|
| SOL | **$61.19**; the tables use $61 | MEASURED 2026-12-24 23:41 UTC, CoinGecko `simple/price` |
| Base fee | 5,000 lamports per signature | DOCUMENTED (allium.so/blog/solana-transaction-fee, data of 2026-11-17); `driver.ts:124`; seen in every fee below |
| Median transaction of the network | 5,385 lamports in all; 90th percentile 18,664 | DOCUMENTED, same page, 147.8M non-vote transactions of 2026-11-17 |
| Rent, 165-byte token account | **754,475 lamports** = $0.046 (was 2,039,280) | MEASURED, `getMinimumBalanceForRentExemption`; 2,575 lamports a byte |
| Rent, Token-2022 account of 170 bytes (`direct.ts:68`) / 179 bytes | 767,350 / 790,525 lamports | MEASURED the same way. Which size an xStock account has: NOT VERIFIED (a mint with a transfer hook and pausable adds about 9 bytes: from the Token-2022 layout, from memory) |
| Rent schedule (SIMD-0437) | 6,960 → 6,333 (2026-09-03) → 5,080 (2026-09-11) → 2,575 (2026-12-10, epoch 1110) → 1,322 (in Agave 4.5, no date) → 696 (no date) | DOCUMENTED: solana.com/upgrades/reduced-rent, solanacompass.com step 1 to 3 articles, anza.xyz/blog/solana-mainnet-activation-update-agave-v4-5; read through web search. The repo read 2,575 itself on 2026-12-10 (`DIRECT_DELIVERY.md:291`) |
| At step 4 / step 5 | 387,346 / 203,928 lamports = $0.024 / $0.012 an account | computed |
| Rent an account opened before 2026-09-03 holds above today's minimum | 1,284,805 lamports = $0.078, withdrawable without closing (`WithdrawExcessLamports`; not wrapped-SOL accounts) | DOCUMENTED: docs.chainstack.com/docs/solana-rent-reduction-reclaim-excess-rent, docs.raydium.io (rent and reclaimable rent) |
| p-token (SIMD-0266) | live since 2026-05-13, epoch 971; token instructions 95% to 98% fewer compute units | DOCUMENTED: x.com/anza_xyz/status/2054549276546470100, solana-improvement-documents PR 638 |
| Compute units of a Jupiter swap now | 81,527 to 108,164 (5 confirmed swaps of other people) | MEASURED, `getTransaction`. `TYPICAL_SWAP_COMPUTE_UNITS = 100,000` (`driver.ts:145`) still fits |
| Jupiter's price per compute unit, "medium" / "high" | USDC → xStock (2 tokens): **3 and 16** / 2,597 and 6,126 micro-lamports; USDC → JUP: 421 / 3,071; USDC → SOL: **13,468** / 14,441 | MEASURED, `/swap/v1/swap` answers (`estimatedMicroLamports`), $10 swaps |
| `getRecentPrioritizationFees`, no accounts | 0 in all 150 slots | MEASURED; agrees with `buy-speed.md` ("said 0 at the median") |
| Size of a single-hop swap as Jupiter builds it (v0, lookup tables) | 427, 447, 492, 533 bytes | MEASURED, the four swaps above |
| A swap whose simulation fails at Jupiter | comes back with a limit of 1,400,000 CU and `simulationError`; its priority fee is price × 1.4M | MEASURED (the public payer's swaps all failed so). The engine refuses any answer with `simulationError` (`driver.ts:1043`) |
| Transaction v1 (SIMD-0296, SIMD-0385) | live since 2026-09-15, epoch 1035: 4,096 bytes, **no lookup tables**, at most 64 accounts and 64 instructions, limits and a total priority fee in the header | DOCUMENTED: solana.com/upgrades/larger-transaction-sizes, helius.dev/blog/solana-transaction-versions, SIMD-0385. Confirmed in the installed `@solana/kit` 8.6.0 (`V1TransactionConfig`). The five sampled swaps were all v0 |
| 8,192 bytes for v1 (SIMD-0742) | draft | DOCUMENTED |
| Jupiter Metis v1, the endpoint the engine calls | "no longer actively maintained", superseded by Swap V2 `/build`; no end date found; it answered today | DOCUMENTED: developers.jup.ag/docs/swap/v1, /docs/swap/migration/metis-to-build |
| `/swap/v2/build` | returns instructions and lookup tables, the caller assembles; no Jupiter fee. Key needed, v1-ready: NOT VERIFIED | DOCUMENTED: developers.jup.ag/docs/swap/build |
| `/swap` priority fee | an integer is a fixed amount; `priorityLevelWithMaxLamports` a level with a cap | DOCUMENTED: developers.jup.ag/docs/api-reference/swap/v1/swap |
| Ultra fee / gasless | 5 to 10 bps; gasless only under 0.01 SOL on the wallet and from about $10 | DOCUMENTED: developers.jup.ag/docs/ultra/fees, /docs/ultra/gasless |
| JupiterZ fills | the maker pays network and priority fee, no minimum; **not** the token-account rent | DOCUMENTED, same page; `order-guard.ts:23,177` |

## What a buy signs today

Default fee level: `economy` (`packages/shared/src/api.ts:812`).

| Transaction | When | Fee, lamports | Rent it locks | Code |
|---|---|---|---|---|
| Swap (Metis) | every buy | 5,000 + price × simulated limit; capped at 10,000 (economy, Jupiter "medium") / 200,000 (standard, "high") / 1,000,000 (fast) | the wallet's account for the token, opened inside the swap, first time: 754,475 | `driver.ts:140-143,1247`; `jupiter.ts:221` |
| Order fill (JupiterZ) | a stock or coin the order venue fills better | **0** for the wallet | the same account, paid by the wallet | `order-guard.ts:177` |
| Forward, alone | forwarding strategy; sweep off (default) or a token with a transfer hook | 5,000 (+ 800 standard, + 8,000 fast: a fixed 80,000 CU) | the recipient's account, first time | `driver.ts:157-158,1585` |
| Sweep | `DIVERSIFY_SWEEP`: up to 6 forwards | 5,000 for all six | 6 recipient accounts at once | `driver.ts:237,1376` |
| Open the recipient's account | direct delivery, first buy of a token: one **per token** | 5,000 | 754,475, the recipient's | `driver.ts:1227` |
| Gas refill (USDC → SOL) | wallet under its reserve, 0.01 SOL = $0.61 | a swap on the busiest route: up to 15,000 | a wrapped-SOL account for the length of the swap; 754,475 must be in hand (`fee-coin.ts:46`) | `scheduler.ts:1626` |
| Close empty accounts | when the owner asks; never a basket's token | 5,000 per 20 accounts | gives back each account's lamports | `driver.ts:167`, `token-accounts.ts:40` |
| Lane transfer in | money arrives from another chain | none on Solana; $0.02 to $0.06 fixed on the source chain (`CHAIN_LANES.md:158`) | the lane wallet's USDC account, once: who pays is NOT VERIFIED | |
| Lane transfer out | money leaves Solana | 5,000 + priority on the named limit | none | `CHAIN_LANES.md:518` |

A buy paid in USDC or USDT needs no wrapped-SOL account. One paid in SOL wraps and unwraps inside its swap and runs alone.

## Ledger

Economy, $61 a SOL, one swap per token. "quiet": 50 lamports of priority (above what the stock and JUP routes paid today);
"cap": 10,000 (what USDC → SOL paid today, and any route in a hot market).

### One buy of one token

| | lamports | USD | of $10 | of $50 | of $500 |
|---|---|---|---|---|---|
| swap, quiet / cap | 5,050 / 15,000 | $0.0003 / $0.0009 | 0.003% / 0.009% | 0.001% / 0.002% | under 0.001% |
| + forward | + 5,000 | + $0.0003 | 0.006% / 0.012% | 0.001% / 0.002% | under 0.001% |
| first time: the wallet's account (refundable) | 754,475 | $0.046 | 0.46% | 0.09% | 0.009% |
| first time, forwarded or direct: + the recipient's (not promised back) | + 754,475 | + $0.046 | 0.92% | 0.18% | 0.018% |

On a $1 buy the two accounts are 9.2% of it, the swap 0.03% to 0.09%.

### A batch once every account exists

| Tokens | Way | Signatures | Fees, quiet | Fees, cap | of $10 | of $50 | of $500 |
|---|---|---|---|---|---|---|---|
| 5 | hold or direct | 5 | 25,250 = $0.0015 | 75,000 = $0.0046 | 0.02% to 0.05% | 0.003% to 0.009% | under 0.001% |
| 5 | forward alone | 10 | 50,250 = $0.0031 | 100,000 = $0.0061 | 0.03% to 0.06% | 0.006% to 0.012% | 0.001% |
| 5 | forward, sweep | 6 | 30,250 = $0.0018 | 80,000 = $0.0049 | 0.02% to 0.05% | 0.004% to 0.010% | under 0.001% |
| 20 | hold or direct | 20 | 101,000 = $0.0062 | 300,000 = $0.018 | 0.06% to 0.18% | 0.012% to 0.037% | 0.001% to 0.004% |
| 20 | forward alone | 40 | 201,000 = $0.012 | 400,000 = $0.024 | 0.12% to 0.24% | 0.025% to 0.049% | 0.002% to 0.005% |
| 20 | forward, sweep | 24 | 121,000 = $0.0074 | 320,000 = $0.020 | 0.07% to 0.20% | 0.015% to 0.039% | 0.001% to 0.004% |
| 50 | hold or direct | 50 | 252,500 = $0.015 | 750,000 = $0.046 | 0.15% to 0.46% | 0.03% to 0.09% | 0.003% to 0.009% |
| 50 | forward alone | 100 | 502,500 = $0.031 | 1,000,000 = $0.061 | 0.31% to 0.61% | 0.06% to 0.12% | 0.006% to 0.012% |
| 50 | forward, sweep | 59 | 297,500 = $0.018 | 795,000 = $0.049 | 0.18% to 0.49% | 0.04% to 0.10% | 0.004% to 0.010% |

Plus one refill swap when the wallet is under its reserve. The share of a buy is the share of the batch.

### The first batch, no account yet

| Tokens | Rent on the wallet | With the recipient's (forward, direct) | of $10 | of $50 | of $500 | Extra signatures |
|---|---|---|---|---|---|---|
| 1 | 754,475 = $0.046 | $0.092 | 0.46% / 0.92% | 0.09% / 0.18% | 0.01% / 0.02% | direct: 1 |
| 5 | 3,772,375 = $0.23 | $0.46 | 2.3% / 4.6% | 0.46% / 0.92% | 0.05% / 0.09% | direct: 5 |
| 20 | 15,089,500 = $0.92 | $1.84 | 9.2% / 18.4% | 1.8% / 3.7% | 0.18% / 0.37% | direct: 20 |
| 50 | 37,723,750 = $2.30 | $4.60 | 23% / 46% | 4.6% / 9.2% | 0.46% / 0.92% | direct: 50 |

A first batch of 50 with direct delivery signs 100 transactions (50 openings, 50 swaps); with a sweep 59. The refill is at most 15% of
the pot's largest coin and three times the reserve (`scheduler.ts:182,1652`): from $10 a first batch opens about 35 accounts, the
other tokens wait for the next deposit (`fitRent`, `scheduler.ts:1508`).

### What dominates

| Deposit | 1 to 5 tokens | 20 tokens | 50 tokens |
|---|---|---|---|
| $10 | rent once (0.5% to 4.6%); then nothing over 0.06% | rent once, 9% to 18%; then 0.06% to 0.24% | rent once, 23% to 46%, more than one batch can open; then up to 0.61%, and a $0.20 buy that forwards is planned at 0.35% to 0.61% of itself |
| $50 | rent under 1% once | rent 1.8% to 3.7% once | rent 4.6% to 9.2% once; fees 0.03% to 0.12% |
| $500 | price impact and the venue's spread decide, not the chain | the same | rent 0.5% to 0.9% once |

The smallest buy a 1% limit lets through, and the deposit that buys a whole basket:

| Planned fee of a buy | lamports | Smallest buy | 20 tokens | 50 tokens |
|---|---|---|---|---|
| hold: today's estimate / at the cap | 6,347 / 15,000 | $0.039 / $0.092 | $0.77 / $1.83 | $1.94 / $4.58 |
| hold: what a stock swap paid today | 5,005 | $0.031 | $0.61 | $1.53 |
| forward: today's estimate / at the cap | 11,347 / 20,000 | $0.069 / $0.122 | $1.38 / $2.44 | $3.46 / $6.10 |
| forward in a sweep, real fee (P1 + P2) | 5,884 | $0.036 | $0.72 | $1.79 |

## What exists already

| Asked about | In the code |
|---|---|
| Compute-unit limit from a simulation | yes for swaps (Jupiter's, `jupiter.ts:221`). Transfers, sweeps and openings name a fixed 80,000 a token (`driver.ts:158`); at economy their price is 0 |
| Priority fee by urgency | three levels with caps; economy is the default and already the lowest level Jupiter has. No escalation |
| No request spent comparing venues | yes (`buy-speed.md`, "What one buy asks Jupiter"); these are HTTP requests, not chain fees |
| Two swaps in one transaction | no (ADR 0015, "Not chosen"). Every guard refuses a version 1 message (`swap-guard.ts:245,436,480,528,571`; scratch test `v1-priority.test.ts`) |
| Direct delivery | yes, the default for new strategies; not for tokens with a transfer hook or permanent delegate (xStocks), not for order fills |
| Forwards sharing a transaction | yes, `DIVERSIFY_SWEEP`, off by default |
| Gasless fills | yes for JupiterZ through the order venue. Ultra's own gasless: not used, rightly (below) |
| Fewer tokens per run | yes: `maxAssetsPerBuy` "auto" (ADR 0016), venue minimums (ADR 0013) |
| Reclaiming rent | closing empty accounts by hand; never automatic, never a basket's token, never the excess over the new minimum |
| Rent read from the node | yes (`driver.ts:1218`): the lower rent already applies. Texts and constants still say 0.002 SOL (D5) |

## Defects found

**D1. The fee limit is held to an estimate from another route, not to the transaction that is signed.** `guardFees`
(`executor.ts:1293`) → `checkFee` (`buy-checks.ts:377`) → `buyFee` → `estimateSwapFee`: 5,000 + the price of a **SOL → USDC**
route × 100,000 CU, up to 30 s old (`driver.ts:145,1297,1312`). The built swap is priced by Jupiter for its own route and limit, up to
the level's cap, and the guard lets it be 1.25 × the cap + 10,000 (`swap-guard.ts:325`). `guardBuiltGas` returns at once on Solana
(`executor.ts:1668`: no stored route, since `noteRoute` leaves at `executor.ts:1656` without `sharesApprovals`, and `simulate` reports
no `gas`), though the simulation knows the fee (`messageFeeLamports`).

- *Too low*: `built-fee-unchecked.test.ts` (scratch): the estimate says 7,000 lamports, the swap the driver accepts pays 215,000.
  Bounds per buy: economy 27,500 lamports ($0.0017), standard 265,000 ($0.016), fast 1,265,000 ($0.077). At standard a $1 buy can pay
  1.6% under a 1% limit. Not seen live: today's routes were all below the estimate.
- *Too high* (measured): the estimate was 6,347 lamports (13,468 micro-lamports × 100,000 CU) while the two stock swaps would have
  paid 5,005 and 5,023 and the JUP swap about 5,045. When SOL/USDC is hot the estimate is 15,000 and a stock swap still about 5,005:
  the smallest buy is planned at $0.092 where $0.031 holds the limit, and small deposits wait in the pot for nothing.

**D2. A forward is planned at a whole signature though a sweep shares one.** `plannedTransfers` is 1 (`delivery.ts:43`),
`estimateDeliveryFee` 5,000 (`driver.ts:1586`); `scheduler.ts`, `fees.ts` and `buy-checks.ts` know no sweep. With the sweep on, six
tokens pay 834 each and are planned and checked at 5,000.

**D3. The recipient's rent is in no plan.** `accountRent`, `fitRent` and the refill ask about the wallet's own accounts only
(`scheduler.ts:1463,1505,1653`). Forwarding 20 new tokens to an address without accounts needs 15,089,500 lamports more than the refill
brings: the forwards wait for SOL (`executor.ts:1932`) over the next batches, about 13 accounts a refill. Nothing is lost; the tokens
stay on the wallet meanwhile. The same SOL is unplanned for direct delivery's openings (only their dollar caps are checked,
`executor.ts:1368`).

**D4. A fill the wallet pays nothing for is planned, checked and compared as a paid swap.** `buyFee` charges every buy a swap; the
order venue wins on output alone (`driver.ts:910-913`; `gasEstimate: null`, `driver.ts:994`). On a $0.20 buy a Metis swap's 5,005 to
15,000 lamports are 15 to 46 bps of the buy, more than `minAdvantageBps` weighs.

**D5. Old rent in constants and texts** (no transaction is affected: they ask the node). `SPEND_RENT_ALLOWANCE_LAMPORTS` 5,000,000
"two token accounts (2,039,280 each)" now lets a program call take 3.4 M lamports ($0.21) beyond two accounts (`driver.ts:283,1676`);
"about 0.002 SOL" in `error-codes.ts:186`, `en.ts:2909` and its translations, `ARCHITECTURE.md:195`, `driver.ts:1257`; "0.012 SOL" in
ADR 0015; the cost table of `DIRECT_DELIVERY.md:287`; `apps/web/src/dev/mock.ts:965,1132`.

**Checked and sound.** Rent is not counted twice: the plan counts a new account once, a parallel leg claims its own
(`executor.ts:1863`), a recipient's account is taken from the caps once (`executor.ts:1011,1372`). A provider's v1 transaction cannot
carry a priority fee past the cap: it is refused for its version (`v1-priority.test.ts`, 4 tests pass). A swap Jupiter could not
simulate (limit 1.4M) is never built into a buy.

## Proposals

Gain per buy at $61 a SOL. S: under a day; M: days; L: weeks, with an ADR and a security review.

| # | What | Gain | Money risk | Size | Owner |
|---|---|---|---|---|---|
| P1 | Hold the fee limit to the built transaction; plan with fees that were paid | closes D1; smallest buy $0.039 to $0.092 → $0.031; 50 tokens from $1.53 instead of $1.94 to $4.58 | lowers it | M | no |
| P2 | Plan and check a forward at its share of a sweep | with P1 the smallest forwarded buy $0.069 to $0.122 → $0.036 | none | S | no |
| P3 | Plan the recipient's rent; open the recipient's accounts together | closes D3; first direct batch of 50: 100 → 55 transactions | none | M | no |
| P4 | Count a maker-paid fill at no fee | 15 to 46 bps of a $0.20 buy, 3 to 9 bps of $1 | none | S | no |
| P5 | Give the rent back: close the wallet's emptied account in the forward; withdraw old excess | $0.046 a token no longer locked on a forwarding wallet ($2.30 for 50); $0.078 once per account from before September | low | M | a setting, off by default |
| P6 | Correct the rent constants and texts | correctness; a tighter allowance | lowers it | S | no |
| P7 | Fixed low priority on busy routes, raised after an expiry | 0 on stock routes today; up to 9,950 lamports ($0.0006) on a refill or a coin of a busy pool | none (a buy lands later) | M | yes: what economy means |
| P8 | Build swaps from Jupiter's instructions; then two in one transaction | 2,500 lamports ($0.00015) a buy; 50 buys: 50 → 25 signatures | high | L | yes: ADR 0015 said no |

### P1. The fee limit holds for the transaction that is signed

- In `signAndSend` (`executor.ts:1930`), after the simulation: for a buy's `swap`, run the fee check with the swap part replaced by
  the built transaction's fee. `checkFee` (`buy-checks.ts:353`) takes `builtFee?: bigint` in place of `buyFee`'s swap part; planned
  sends and fees already paid are added as now. Over the limit: today's verdict (`fee_limit`, back to the pot), nothing signed.
- The Solana driver returns `fee: messageFeeLamports(tx)` from both `simulate` paths (it does on the direct path, `driver.ts:1811`).
- Plan closer: per chain, level and output token, remember the fee of the last built swaps (`executions.txs[].fee` of confirmed
  swaps, 6 h, at least 3); `buyFee` uses their largest × 1.25 when it is below the estimate, the estimate otherwise. The new check
  is what makes a lower plan safe: without it this half must not be built.
- Tests: the scratch test turned round (a 215,000-lamport swap under a 7,000 estimate is refused for a $1 buy at 1%, signed for
  $25); a property test that no signed swap's fee, with what earlier tries paid, exceeds the buy's allowance.
- Files: `engine/executor.ts`, `engine/buy-checks.ts`, `engine/fees.ts`, `chains/solana/driver.ts`, `chains/types.ts`, `docs/FEES.md`.

**Built (2026-12-25)**, with these differences:

- The exact fee is its own field, `SimulationResult.exactFee`: the larger of the message's own figure and the node's
  (`getFeeForMessage`), so it is never unknown and never zero for a transaction the wallet pays. EVM is untouched.
- A swap over the limit is **built once more** after 15 s before the buy is given up: Jupiter's reading swings between two calls.
- **A refused fee reaches the next plan.** It is kept on the buy (`params.builtFee`, `refused`), and for an hour every plan and check
  of the strategy counts at least that fee × 1.25. Without it the plan, still on the estimate, would make the same buy again every
  five minutes.
- The remembered fees are **per strategy and fee level, not per output token** (`Store.seenSwapFees`, `engine/seen-fees.ts`). The
  planner has one smallest buy for a batch; a figure per token needs the per-token planning that only EVM chains have (`legNeeds`).
  A basket with one coin on a busy pool is therefore planned at that coin's fee, or at the estimate.
- The dearest fee of the 6 hours counts whether it was paid or refused; three **paid** ones are needed before the plan goes below
  the estimate. Order fills (fee 0) are not remembered.
- The wallet's SOL budget (`fitRent`, the gas refill), previews of costs and placement still count the estimate.
- Not done: holding the fee of direct delivery's account-opening transaction to the limit before it is signed. Its 5,000 lamports are
  in no plan for `direct_or_defer`, so a check there would refuse the smallest buys every time; today the buy that follows is checked
  with that fee as paid.
- Tests: `test/solana/built-fee.test.ts` (the scratch test turned round), `test/built-fee-guard.test.ts`, `test/seen-fees.test.ts`.

### P2. A forward costs its share of the sweep

- `estimateDeliveryFee(asset, level, { shared })`: Solana returns `ceil(fee of a sweep of `shared` tokens / shared)`, the sweep's own
  formula (`driver.ts:1445`).
- The scheduler passes `min(sweepMax, legs of the batch that forward and can be swept)` when the sweep is on; a token with a transfer
  hook (`hookProgram`) stays at 1. The number is stored on the leg (`params.sweepOf`) and the executor checks with it: one rule.
- A token the simulation then sends alone pays 5,000 where 834 was planned: at most 4,166 lamports ($0.00025) over. Say so in
  `FEES.md`; with `feePolicy` portfolio the batch's allowance already covers it.
- Files: `engine/fees.ts`, `engine/scheduler.ts`, `engine/executor.ts`, `chains/solana/driver.ts`, `docs/FEES.md`.

**Not built (2026-12-25): the premise does not hold, and the fee limit would not either.**

- A sweep's size is not known when a buy is planned or checked. Forwards are swept as they become ready: a forward waits 5 s for
  company while buys of the batch still run (`SWEEP_WAIT_MS`, `wallet-work.ts:117`), then goes with what is there. With four buys in
  flight a sweep of six is the exception; two or three is the rule, and one happens. "Planned at 834, paid 5,000" is then not the
  rare case this proposal names it.
- The forward is its own execution and is not held to the buy's limit: once the buy is made the token has to be sent, whatever the
  send costs. A buy checked with a send of 834 lamports whose send then costs 2,500 or 5,000 paid more than `maxFeePct` of itself: for
  the smallest buy this proposal lets through (5,839 lamports of fees planned) up to 10,005, 71% over its allowance. No other check
  of the engine is optimistic in that way; `FEES.md` says a buy pays at most `maxFeePct` of itself.
- What would make it sound, each an owner's decision: sweeps that wait for all forwards of a batch (later delivery, a known share);
  or a forward that waits for company while sending alone would put its buy over the limit (tokens stay on the strategy's wallet
  longer). With `feePolicy` portfolio the same holds for the batch as a whole.

### P3. The recipient's rent is planned, and its accounts are opened together

- `accountRent` (`scheduler.ts:1455`) also asks `accountSetupCosts(recipient, tokens)` for a strategy that forwards or delivers
  directly (two `getMultipleAccounts` more); `rentWanted`, `fitRent` and the refill count both. The preview shows the two sums apart:
  the wallet's is refundable, the recipient's is the recipient's (`FEES.md`, "Not fees").
- One preparation for a batch: `buildRecipientAccounts(wallet, to, mints[])`, about 12 `createAssociatedTokenAccountIdempotent` a
  transaction (ESTIMATED from the sweep's 6 creations and 6 transfers in 1,232 bytes; a test like `sweep.test.ts:78` settles it). It
  runs before the batch's direct legs; a leg whose account is still missing prepares its own, as today. The `prep` guard takes a
  list: payer the wallet, owner the recipient, the canonical accounts of the planned mints, nothing else. The recipient is checked
  against the address book right before the signature, as today.
- Gain: first direct batch of 50: 100 → 55 transactions, 225,000 lamports ($0.014) and 45 confirmations and re-quotes less.
- Files: `engine/scheduler.ts`, `engine/costs.ts`, `engine/wallet-work.ts`, `engine/executor.ts`, `chains/solana/driver.ts`,
  `chains/solana/swap-guard.ts`.

**Built (2026-12-25): the first bullet, in the plan.** `accountRent` and `fitRent` ask about the wallet's own account and, for a
strategy that sends what it buys on, the recipient's (`Scheduler.rentPayees`); a token's rent is the sum, so the legs that fit and
the gas refill count both. A first batch no longer buys tokens whose forwards then wait for SOL: the tokens the coin can't open
both accounts for stay owed, as before for the wallet's own.

- Not built: the preview showing the two sums apart (the plan's `rent` is one figure; the split is a contract change of the batch
  plan and the panel).
- **Not built: the second bullet** (the recipient's accounts opened in one transaction). It needs a new guard that decodes a list
  of account creations field by field, a preparation step shared by the legs of a batch (ADR 0015's claims and retries for a group)
  and a measured count of creations a transaction holds. It is a change of its own with its own review, not the tail of this one.

### P4. A maker-paid fill is counted at no fee

- `SwapQuote.networkFee?: bigint`: the order venue sets `0n` (`order-venue.ts:199`); Metis leaves it unset.
- `chooseAmong` (`driver.ts:913`): where the caller prices the coin in the output (`types.ts:484`), compare outputs net of the
  fee, as ADR 0008 point 5 says. Without that rate, as today.
- `guardFees` uses a quote's `networkFee` as the swap part. The planner plans a paid swap, except for a token whose last three buys
  were fills: the forward's fee only.
- Files: `chains/types.ts`, `chains/solana/order-venue.ts`, `chains/solana/driver.ts`, `engine/executor.ts`, `engine/fees.ts`.

**Built (2026-12-25)**, except the planner's part:

- `SwapQuote.networkFee` is `0n` on an order's quote. The check before the build counts it as the swap's fee; the check before the
  signature counts the transaction's own (`exactFee: 0n`, P1). The send that follows and what earlier tries paid still count.
- Choosing between the pinned route and the order (`chooseNetOfFees`, `driver.ts`): with the caller's `outPerNative`, the pinned
  route is counted less its 5,000-lamport signature and the order less nothing; the venue's margin is then asked of what is left.
  The pinned route's priority fee is not counted (it is only known once the swap is built), so Metis is never made to look dearer
  than it is. Without that price: by output alone, as before.
- **Not built: planning a token "whose last three buys were fills" at no swap fee.** The plan has one fee for a batch, not one a
  token (see P1), and a plan of no fee for a token that the next quote routes through Metis would make a buy the check then refuses.
  A plan stays a paid swap; the fill only makes the check pass where the fee rose since.

### P5. The rent comes back

One setting, `DIVERSIFY_RECLAIM_RENT`, off by default like ADR 0015's.

- **Close with the forward.** A sweep or single forward that sends the wallet's whole balance of a token appends `CloseAccount`
  (destination and authority: the wallet) for that source account. Conditions, checked at build and proven by the simulation: the
  amount is the account's balance; no other open execution names the token (`tokensInUse`'s execution rule; its strategy rule is
  waived for this case only); no withheld fees, no extension outside the closable ones (`driver.ts:169`); the wallet takes no deposits
  in this token. `assertSafeSweep` learns one close per transferred item, of that item's source, to the wallet. The next buy opens
  the account again inside its swap (the plain guard allows the wallet's own creation, `swap-guard.ts:283`).
- The plan then counts a forwarding wallet's rent as a float, not a sum: `min(legs, parallel legs + sweepMax)` accounts
  (10 × 754,475 = 0.0075 SOL, under the default reserve) in `fitRent` and the refill. Without it every batch would refill for every
  account.
- **Withdraw the excess.** "Close empty accounts" also lists, per account, `lamports − rentOf(size)` when positive and builds
  `WithdrawExcessLamports` (wallet as authority and destination) through the same owner-started flow and guard. Not for wrapped-SOL
  accounts. The instruction's index and account order must be read from the token program's source and pinned in `swap-guard.ts`
  first: here it is known from secondary sources only.
- Gain: 50 tokens' $2.30 no longer locked, a new forwarding wallet needs 0.0075 SOL in hand instead of 0.0377; $0.078 per old
  account, $1.57 for 20; another 367,129 lamports each when step 4 lands.
- Risk: a buy of the same token signed while its account closes fails in simulation or on the chain and is tried again; nothing is
  lost. Direct delivery's pass-through account on the wallet (Jupiter builds that swap) is closed 20 at a time after the batch, same
  conditions.
- Files: `chains/solana/driver.ts`, `chains/solana/swap-guard.ts`, `engine/token-accounts.ts`, `engine/scheduler.ts`,
  `engine/executor.ts`, the panel's token-accounts view.

**Built (2026-12-25), narrower: [ADR 0026](../adr/0026-reclaim-solana-rent.md).** The setting is the owner's switch in the panel
(`settings.reclaimRent`, off by default), not an environment variable. The engine closes, through the existing `close_accounts` path,
only accounts nothing will need soon: `tokensInUse`'s strategy rule is **kept**, and payment coins, deposited tokens and tokens traded
in the last 7 days stay too. At most one transaction of 20 accounts a day per wallet, rent at least 20 times the fee. Not built: the
close inside the forward (with the strategy rule waived and the float in `fitRent`), and `WithdrawExcessLamports`.

### P6. Rent constants and texts

`SPEND_RENT_ALLOWANCE_LAMPORTS` becomes `2 × rentOf(179) + 100,000`, read at use. Texts show the node's figure or say "a refundable
deposit, about 0.00075 SOL in December 2026". `chains.ts:78`: 0.01 SOL covers 13 new accounts. ADR 0015 and `DIRECT_DELIVERY.md` get
a dated note. The web mock's constants follow. `accountSetupCost` should size a Token-2022 account from the mint's extensions once
an xStock account has been read (NOT VERIFIED above).

**Built (2026-12-25).** The rent figures were read again by the owner's coordinator on 2026-12-24 from `api.mainnet-beta.solana.com`:
754,475 / 767,350 / 790,525 lamports for 165 / 170 / 179 bytes.

- The allowance is `2 × rentOf(179) + 100,000` (1,681,050 lamports today), asked of the node only when more than the fee leaves the
  wallet in the simulation (`SolanaDriver.spendProof`). A node that can't name the rent proves nothing: the simulation throws and
  nothing is signed. The fee it counts is the message's own where the node gives none.
- Texts: the error note `DVF-FND-002` and its Ukrainian text, the panel's reclaim dialog (en, uk), the MCP tool description,
  `ARCHITECTURE.md`, a dated note in ADR 0015 and in `DIRECT_DELIVERY.md`, `chains.ts`, the driver's comments. The web mock's new
  recipient account costs 754,475; the accounts its reclaim dialog lists keep 2,039,280, as accounts opened before September do.
- Left as it is: `ORDER_RENT_ALLOWANCE_PER_ACCOUNT` (3,000,000 lamports for each account an order fill opens, `order-guard.ts`), a
  ceiling whose comment now says so; making it follow the node is the same change again in `simulateOrder`. Sizing a Token-2022
  account from the mint's extensions: not before an xStock account has been read. Test fixtures with 2,039,280 are recorded data.
- Contracts: the MCP tool description and the error note changed (`pnpm contracts:update`).

### P7. Fixed low priority on busy routes (owner decides; measure first)

Stock routes already pay next to nothing, so this is for the gas refill and coins on busy pools. `patient`: build with a fixed
`prioritizationFeeLamports: 500`; if the blockhash expires unlanded (proven as today, and only then built again) the next try uses
economy's rule. Plan with economy's estimate, check with P1. Before building: 50 such swaps on USDC → SOL with small real amounts,
share landed before expiry. Under 80% it is not worth its waits. Files: `packages/shared` (FeeLevel), `driver.ts` (`swapPriority`),
`executor.ts`, panel copy, `FEES.md`, an ADR.

### P8. Our own swap transaction, then two swaps in one (owner decides; not now)

Step 1 stands alone, because the endpoint in use is unmaintained: assemble the swap from Jupiter's instructions (`/swap/v2/build`, or
v1's `/swap-instructions`) as our own v0 message. We then place the compute budget, the account creation and P5's close; only the
route instruction is the provider's, checked as today. It repeats the decoding work of `DIRECT_DELIVERY.md` and needs recorded shapes.

Step 2: two swaps of one batch in one transaction. As v0 with lookup tables two single hops look possible (427 to 533 bytes each
today, sharing payer, programs and the USDC account); as v1 the 64 accounts without tables allow two, perhaps three. Record 100
built swaps for the baskets in use and count bytes and accounts before any design. Needed: one intent per route instruction in the
guard, the v1 header in every guard and in `messageFeeLamports`, one transaction on several rows (as sweeps, ADR 0015), a claim per
row, and retries for a group, since one failed route reverts both. The gain is 2,500 lamports a buy and half the confirmations, which
parallel legs already hide.

## Looked at and not proposed

- **Ultra's gasless swaps.** 5 to 10 bps against 0.3 to 0.9 bps self-paid on $10; not offered under $10; its other routers build
  transactions the order guard can't verify.
- **Rent sponsorship.** Nobody pays a self-hosted wallet's accounts; JupiterZ says it does not. P5 is the equivalent.
- **Bundles and tips.** A 0.001 SOL tip is 200 stock swaps' fees.
- **A tighter compute limit on transfers.** 80,000 → 20,000 saves 600 lamports at standard, nothing at economy.
- **A smaller default reserve.** 0.005 SOL frees $0.30 a wallet; it is the owner's setting already.
- **Waiting for rent steps 4 and 5.** Nothing to build: the node is asked. They have no date.

## Not verified

- A swap that simulates for a funded wallet: the public payer's swaps all failed in simulation (token error 17), so the limit
  Jupiter sets and the units an xStock swap uses were not read; the 81k to 108k units are other people's swaps (5 of them).
- Whether a low-priority swap lands at a busy hour; today's reading is one calm evening.
- The xStocks account size; `WithdrawExcessLamports`' encoding; whether `/build` needs a key; a report that a proposal to retire v0
  transactions was merged on 2026-12-01 with activation "no earlier than 2027" (cryptoslate.com, secondary): if true, P8's first
  step has a deadline.
- Who pays the lane wallet's first USDC account on a Relay fill.
- solana.com and developers.jup.ag pages are quoted from search summaries, not read directly.
