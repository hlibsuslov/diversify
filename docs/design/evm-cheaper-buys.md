# Fewer and cheaper transactions for buys on BNB Smart Chain and Ethereum (research and design)

Status: research of 2026-12-24, written against `da12c769`. Built on 2026-12-25: 4.1, 4.2 for KyberSwap, 4.3, 4.4 (each built proposal says what was built and
what was left, under its heading); the rest is not built. It continues
[evm-small-buys.md](evm-small-buys.md) (A and B built; C, D, E open) and does not repeat it: that document explains the fee floor,
this one counts the transactions of whole batches, lists what lowers them, and specifies each step for an implementer.
Proposals marked **owner** change a rule or an ADR and need the owner's decision before any code.

Marks: **measured** (read from a public node or run here on 2026-12-24, read-only, nothing signed), **documented** (a source says
so, linked), **estimated** (computed from a model, to be measured), **not found**. The ledger was computed by running the planner's
own functions. Scripts, raw samples and the two failing tests are in `/tmp/claude-0/s/593130167853/scratchpad/evm-fees/`
(`ledger.test.ts` and `ledger.txt`, `headers.py` and `basefee-headers.json`, `analyze.py`, `reserve-runs-dry.test.ts`); that
folder is temporary, so what is worth keeping has to move under `apps/server/test/` and `docs/research/`.

## 1. Inputs (2026-12-24)

| Fact | Value | Mark, source |
|---|---|---|
| BNB Smart Chain gas price | 0.05 gwei: `eth_gasPrice`, and the 10th-percentile tip of the last 5 blocks, 23:42 UTC | measured (`bsc-dataseed.binance.org`); the minimum since 2025-10-01, documented: [BNB Chain](https://x.com/BNBCHAIN/status/1973334261513031828) |
| Ethereum base fee, now | 0.066 to 0.077 gwei over 10 blocks, 23:42 UTC; median tip 0.009 gwei, 10th percentile 0 | measured (`ethereum-rpc.publicnode.com`, `eth_feeHistory`) |
| Ethereum base fee, 14 days | 1,008 block headers, one in 100, 2026-12-10 to 12-24: minimum 0.039, quartiles 0.063 / **0.089** / 0.168, 90th percentile 0.36, maximum 2.62, mean 0.177 gwei | measured |
| Ethereum, earlier in December | "average gas price" 8.32 gwei on 12-04, 1.05 on 12-12 | documented: [YCharts](https://ycharts.com/indicators/ethereum_average_gas_price). An average over transactions with their tips, not the base fee: the base fee's median on 12-12 was 0.060. 12-04 is outside the sample |
| ETH, BNB | $1,562, $463 | measured (CoinGecko, 23:42 UTC) |
| Gas of one step, the engine's model | swap 150k, approval 50k (100k while the Uniswap API venue is on), token send 65k, coin send 21k | `chains/evm/fees.ts:10-16`, `driver.ts:713` |
| The same, estimated by the nodes today | Ethereum: USDT approve 48.9k, send to a new holder 64.0k, to an existing one 46.5k; USDC approve 56.4k, send 63.1k. BNB Smart Chain: USDT approve 46.5k, send 52.0k new, 34.8k existing; USDC approve 54.2k | measured (`eth_estimateGas` from a large holder; an estimate is an upper bound). Swaps were measured on 2026-12-09 at 110k to 178k (`fees.ts`) and not again |
| Block gas limit; per-transaction cap | Ethereum 60M; 16,777,216 a transaction (EIP-7825; the largest limit in 12 blocks was exactly that). BNB Smart Chain 80M; a cap: not found | measured; [EF blog](https://blog.ethereum.org/2025/10/21/fusaka-gascap-update) |
| EIP-7702 in use | type-4 transactions: 37 of 2,307 in 12 Ethereum blocks, 28 of 2,081 in 40 BNB Smart Chain blocks | measured |
| Next Ethereum upgrade | Glamsterdam, mainnet planned 2027-01-26; reprices state creation (EIP-8037), the calldata floor (EIP-7976), intrinsic gas (EIP-2780) | documented, secondary: [Coininsider](https://www.coininsider.org/news/ethereum-glamsterdam-mainnet-upgrade/), [EF blog](https://blog.ethereum.org/2026/12/01/glamsterdam-hoodi-reschedule). What an approve, a transfer or a swap will cost: not found |

The ledger prices Ethereum at 0.10 gwei (the 14-day median base fee plus the economy tip floor of 0.01), and beside it at 0.46
(the median of the dearest hour, 15:00 UTC), 2.63 (the highest sample) and 8.33 (the documented average of 12-04).

**After Glamsterdam every constant of `chains/evm/fees.ts` has to be measured again**: a first buy of a token and a forward to a
new holder create a storage slot, which EIP-8037 makes dearer, and a lower intrinsic gas would shrink what 4.5 saves.

### Ethereum's base fee by hour and day (measured, 14 days)

| Hour, UTC | 00 | 02 | 04 | 05 | 06 | 08 | 10 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 20 | 22 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| median, gwei | 0.078 | 0.063 | 0.065 | **0.057** | 0.062 | 0.081 | 0.090 | 0.110 | 0.146 | 0.302 | **0.448** | 0.360 | 0.235 | 0.178 | 0.128 | 0.094 |

Medians by weekday: Monday 0.113, Tuesday 0.154, Wednesday 0.115, Thursday 0.110, Friday 0.091, Saturday 0.061, Sunday 0.067.
The dearest hour costs 7.9 times the cheapest; 14:00 to 17:00 UTC (the US morning) is the peak every weekday. 21% of the samples
were above 0.2 gwei, 7% above 0.46, 2.5% above 1 gwei. Two weeks of one month: the shape, not a law.

## 2. Ledger

### One buy

| | approval | swap | forward | refill (swap + approval) | buy + approval | + forward |
|---|---|---|---|---|---|---|
| gas | 50k | 150k | 65k | 200k | 200k | 265k |
| BNB Smart Chain, 0.05 gwei | 0.0000025 BNB, $0.0012 | 0.0000075, $0.0035 | 0.0000033, $0.0015 | $0.0046 | $0.0046 | $0.0061 |
| Ethereum, 0.10 gwei | 0.000005 ETH, $0.0078 | 0.000015, $0.023 | 0.0000065, $0.010 | $0.031 | $0.031 | $0.041 |
| Ethereum, 0.46 gwei | $0.036 | $0.108 | $0.047 | $0.14 | $0.14 | $0.19 |
| Ethereum, 2.63 gwei | $0.21 | $0.62 | $0.27 | $0.82 | $0.82 | $1.09 |
| Ethereum, 8.33 gwei | $0.65 | $1.95 | $0.85 | $2.60 | $2.60 | $3.45 |

Smallest leg at a 1% limit (Balanced), as `legNeeds` plans it: a leg after another one's approval, then the leg that opens a
router. BNB Smart Chain $0.43 and $0.58 ($0.62 and $0.77 forwarded). Ethereum at 0.10 gwei $2.93 and $3.91 ($4.20 and $5.17);
at 0.46 gwei $13.47 and $17.96; at 2.63 gwei $77 and $103; at 8.33 gwei $244 and $325.

A refill is sent only when the wallet is below its gas reserve, so it is not in every batch; it costs one buy.

### Batches: equal weights, `maxAssetsPerBuy: "auto"`, limit 1%, one deposit, every route through one router

"Legs" is what `splitBatch` buys now; the rest is owed and bought from later deposits (ADR 0016). Transactions are one approval,
the swaps and, forwarded, one send each. "One tx" is 4.5, estimated.

**BNB Smart Chain, 0.05 gwei**

| Tokens | Deposit | Legs | Tx, held | Gas | BNB | USD | % of deposit | Legs, tx, USD forwarded | One tx, held |
|---|---|---|---|---|---|---|---|---|---|
| 1 | $10, $50, $500 | 1 | 2 | 200k | 0.00001 | $0.0046 | 0.05%, 0.01%, 0.00% | 1, 3, $0.0061 | $0.0042 |
| 5 | $10, $50, $500 | 5 | 6 | 800k | 0.00004 | $0.019 | 0.19%, 0.04%, 0.00% | 5, 11, $0.026 | $0.016 |
| 20 | $10 | 20 | 21 | 3.05M | 0.00015 | $0.071 | 0.71% | 16, 33, $0.081 | $0.060 |
| 20 | $50, $500 | 20 | 21 | 3.05M | 0.00015 | $0.071 | 0.14%, 0.01% | 20, 41, $0.101 | $0.060 |
| 50 | $10 | 21 | 22 | 3.2M | 0.00016 | $0.074 | 0.74% | 16, 33, $0.081 | $0.063 |
| 50 | $50, $500 | 50 | 51 | 7.55M | 0.00038 | $0.175 | 0.35%, 0.03% | 50, 101, $0.250 | $0.148 |

**Ethereum, 0.10 gwei**

| Tokens | Deposit | Legs | Tx, held | Gas | ETH | USD | % of deposit | Legs, tx, USD forwarded | One tx, held |
|---|---|---|---|---|---|---|---|---|---|
| 1 | $10, $50, $500 | 1 | 2 | 200k | 0.00002 | $0.031 | 0.31%, 0.06%, 0.01% | 1, 3, $0.041 | $0.028 |
| 5 | $10 | 3 | 4 | 500k | 0.00005 | $0.078 | 0.78% | 2, 5, $0.075 | $0.068 |
| 5 | $50, $500 | 5 | 6 | 800k | 0.00008 | $0.125 | 0.25%, 0.02% | 5, 11, $0.176 | $0.107 |
| 20, 50 | $10 | 3 | 4 | 500k | 0.00005 | $0.078 | 0.78% | 2, 5, $0.075 | $0.068 |
| 20, 50 | $50 | 16 | 17 | 2.45M | 0.000245 | $0.383 | 0.77% | 12, 25, $0.411 | $0.326 |
| 20 | $500 | 20 | 21 | 3.05M | 0.000305 | $0.476 | 0.10% | 20, 41, $0.679 | $0.405 |
| 50 | $500 | 50 | 51 | 7.55M | 0.000755 | $1.18 | 0.24% | 50, 101, $1.69 | $1.00 |

**Ethereum at other gas, held on the wallet: legs bought now, and what they pay**

| Tokens, deposit | 0.46 gwei (15:00 UTC) | 2.63 gwei | 8.33 gwei |
|---|---|---|---|
| any, $10 | waits | waits | waits |
| 1, $50 | 1 leg, $0.14 | waits | waits |
| 5 to 50, $50 | 3 legs, $0.36 | waits | waits |
| 5, $500 | 5, $0.58 | 5, $3.29 | 1, $2.60 |
| 20, $500 | 20, $2.19 | 6, $3.90 | 1, $2.60 |
| 50, $500 | 34, $3.70 | 6, $3.90 | 1, $2.60 |

What the ledger says:

1. **On BNB Smart Chain nothing in this document matters in dollars.** 50 buys with forwards cost $0.25. What counts there is the
   number of transactions (101, one after another) and the coin they need (D1).
2. **On Ethereum the hour decides more than anything that can be built into a transaction.** The same $50 into 20 tokens buys 16
   legs at the median fee and 3 at 15:00 UTC; batching saves 10 to 19%. So section 4 ranks time first, then fewer transactions
   per leg, then one transaction per batch.
3. **A forward is a third of a buy's gas** (65k of 215k) and doubles the number of transactions. Where the swap can pay the
   recipient itself it is free; today the two aggregator venues never do (4.2).
4. A deposit under about $3 buys nothing on Ethereum at the median fee; under $0.45 nothing on BNB Smart Chain.

## 3. Defects found

No money is lost in any of them. Two cost time and a false alarm, two make a plan stricter than it need be.

**D1. A batch of 20 to 50 legs runs its wallet dry and the rest of it is refused. Measured: a failing test.**
The refill is planned only when the wallet is below its reserve (`scheduler.ts:1642`, `if (native >= floor) return null`), while a
buy starts only with a quarter of the reserve left (`executor.ts:1846`). A wallet holding its reserve or a little more gets no
refill, and three quarters of the reserve is all a batch may spend: on Ethereum 25 swaps at 0.10 gwei and 5 at 0.46; on BNB Smart
Chain 50 swaps, 35 with forwards. The legs after that are refused ("Not enough ETH for network fees"), their money goes back to
the pot, the strategy pauses 10 minutes (`executor.ts:1850`) and the owner is warned to send coin because "the engine can't buy
the first ETH itself", although the next plan refills by itself.
Trace: `reserve-runs-dry.test.ts` on the simulator, a reserve of 16 transaction fees, a wallet holding exactly that, 20 tokens,
$1,000: **7 buys confirmed, 13 skipped, no refill planned, the warning logged.**

**D2. At high gas a buy within its fee limit cannot be signed. Arithmetic on the code's constants, not run against a node.**
`sign()` gives a transaction 1.2 times the estimated gas at a ceiling of twice the base fee plus the tip (`driver.ts:764`,
`fees.ts:75`), and a node wants the sender to hold that much. The refill is sized by what the swaps will pay (`buyFee`), not by
what a signature must hold, and never goes past three reserves (`scheduler.ts:1652`). So a wallet at its reserve of 0.0005 ETH
cannot send one typical swap above a base fee of 1.38 gwei (0.8% of the 14-day samples), and one refilled to the ceiling of 0.0015
ETH cannot above 4.1 gwei. At 8.33 gwei a $500 leg pays 0.52%, inside a 1% limit, and needs 0.0030 ETH held: it waits for coin
that no refill brings. (`ledger.test.ts`, test "D2", fails with 0.002997 > 0.0015.)

**D3. A leg that will be delivered directly is planned as if it were forwarded.** With delivery `direct_or_forward` the plan adds
a send to every leg (`scheduler.ts:1569`, `delivery.ts` `plannedTransfers`); the executor adds it only when the buy really
forwards (`executor.ts:1297`). The plan's smallest leg is 43% larger than what the executor asks (215k against 150k gas): in the
ledger, $10 into 20 tokens on BNB Smart Chain buys 16 legs where 20 would pass. Deliberate ("counted with the send it may need"),
but the plan already remembers each token's last route and could remember how it was delivered.

**D4. Two approvals are counted for every router while the Uniswap API venue is on** (`driver.ts:713`), also for the on-chain
routers and KyberSwap, which send one of about 49k. The leg that opens a router is planned and checked at 250k gas where it uses
200k. Stricter, never looser. The opposite case is not counted at all: clearing a stale allowance on Ethereum's USDT before a new
one (`approve-reset`, `driver.ts:668`), which happens after a buy was cut or refused once its approval had landed.

Looked for and not found: an approval sent twice for one allowance (the executor reads the allowance before each build and
approves the total of the open buys once, `executor.ts:1506`, `allowance-race.test.ts`); a model figure below what a node
estimates (approval 50k against 46.5k to 56.4k: USDC's approve is 6k over, inside the 25% room; send 65k against 35k to 64k).

## 4. What lowers it, ranked

| # | What | Gain | Money risk | Size | Decision |
|---|---|---|---|---|---|
| 4.1 | Coin for the whole batch (D1, D2) | no refused legs, pause or false alarm in batches of 20 to 50 | none: the refill is an existing, limited step | S | build |
| 4.2 | The aggregator venues pay the recipient | 65k of 215k gas (30%) and one of two transactions for every forwarded leg bought through KyberSwap | low: one more checked field | S | build |
| 4.3 | Plan what is sent (D3, D4) | up to 25% more legs from a small pot with direct delivery; the opening leg 20% smaller | none: the executor's check is unchanged | S | build |
| 4.4 | Buy when Ethereum gas is low (option D) | measured on 14 days: 32% less fee for a wait of up to 6 hours, 58% for up to 12; 5 times more legs from a $50 pot | none (time only) | M | built (ADR 0025: off by default, 12 hours at most) |
| 4.5 | One transaction per batch by EIP-7702 (replaces option E) | estimated 10 to 15% of gas held, 15 to 19% forwarded; a batch in one block at one gas price; no standing allowance | high: the wallet runs delegate code | L | **owner**: ADR, security review |
| 4.6 | CoW Protocol as a venue | no coin needed, nothing paid for a failed order; price unknown until quoted | medium: a new signed object | M to L | step 1 build; then **owner** |
| 4.7 | Fewer, larger legs on Ethereum | fees per dollar fall with the limit: 0.25% in place of 1% is 4 times less | none | none or S | the owner's setting |

Looked at and left out: 4.8.

### 4.1 Coin for the whole batch (built 2026-12-25)

**Built** (`scheduler.coinFor`, `fitCoin`; `fee-coin.ts` `legsCoinPaysFor`, `coinInFlight`; `ChainDriver.signingRoom`; tests
`batch-coin.test.ts`, `evm/ledger.test.ts`). Where it differs from the plan below:

- A wallet below its reserve is refilled as before (back to the reserve plus what the batch spends). At or above it the refill is
  only `need − coin`, so it never brings more than the batch's own buys spend; it is sized a second time when fewer legs fit.
- The leg limit is the executor's own rule, not one leg stricter: a buy starts with a quarter of the reserve left and pays from it,
  so `legs = min((coin − reserve / 4) / fee + 1, (coin − room) / fee)`. A wallet at exactly the floor still buys one token.
- `signingRoom` is also 20% of the fee where the gas price is fixed (BNB Smart Chain): `sign()` gives every transaction 1.2 times
  its gas.
- Shared wallets (not in the plan): refills not yet over count as coin coming and the fees of open buys as spent, so two
  strategies on one wallet never plan the same refill. A refill row carries what it was sized to bring (`params.coinOut`, a
  new key of the database contract).
- A wallet below the floor for a buy keeps today's path (readiness and the warning say how much to send); the warning is left out
  when the pot can refill itself.
- D2 is not removed, only made visible: above about 4 gwei no refill within 3 reserves lets a swap be signed. The pot then waits
  and says how much a buy must find; raising the ceiling or the reserve is the owner's setting.
- Before and after, on the simulator (reserve of 40 transaction fees, a wallet holding exactly that, 20 tokens, $1,000): before,
  16 buys confirmed, 4 refused, no refill, a 10-minute pause and the warning; after, 20 confirmed, one refill of 12 fees, no
  warning. With refills off or capped at the reserve: 16 planned and bought, none refused.
- Not built: the property test on the whole simulator (the rule is tested as a pure function against the executor's rule, 2,000
  random cases); the reserve stated in buys (the owner's question below).

The plan as written:

Rule: a batch never plans more legs than the wallet's coin can pay for, and asks for the refill that lets it plan them all.

- `scheduler.gasTopUp`: the trigger `native >= floor` becomes `native >= floor && native >= need`, with
  `need = reserve / 4 + spent + rent + room`. `spent` is what it already computes for the planned legs (corrected by 4.3). `room`
  is what the largest planned transaction must hold when signed beyond what it pays: a new `ChainDriver.signingRoom(fee, level)`,
  on EIP-1559 chains `fee × (1.2 × (2 × baseFee + tip) / (baseFee + tip) − 1)`, zero elsewhere (`lane-gas.ts` `signingRoom` states
  the same fact for transfers). Target `max(floor, need)`, still under the owner's ceiling (`refillMultiple`) and 15% of the
  largest asset.
- When the target is capped, or refills are off: `maxLegs = floor((native + refill − reserve / 4 − room) / feePerLeg)`, given to
  `splitBatch` as the fee budget of a refill is today. The legs left out stay owed (auto) or kept (hold), like any leg over
  `maxLegs`. With room for no leg the pot waits with a reason that names the coin: "needs 0.003 ETH on the wallet for one buy at
  this gas; the reserve setting allows 0.0015".
- `gas-warning.ts` warns only when `fee-coin.ts` `refillsItself` is false.
- Tests: D1's trace moved into `test/fee-coin.test.ts` (20 legs confirmed, one refill, no warning); a capped refill plans fewer
  legs and none is refused; D2 as a unit test of `signingRoom`; a property test: for random legs, fees and coin, no planned leg
  is refused for coin on the simulator.
- Files: `engine/scheduler.ts`, `engine/fee-coin.ts`, `engine/gas-warning.ts`, `chains/types.ts`, `chains/evm/driver.ts`.
- A question for the owner, outside the build: the reserve is a fixed amount of coin, worth 25 swaps at the median fee and 1 at
  2.6 gwei. A reserve stated in buys ("coin for 20 buys at today's gas") would follow gas, and changes what the setting means.

### 4.2 The aggregator venues pay the recipient (KyberSwap built 2026-12-25; the Uniswap API not)

**Built for KyberSwap** (`kyber-venue.ts`, `kyber-guard.ts`, `driver.buildKyberSwap` and `sign`, `SwapQuoteRequest.recipient`;
tests in `evm/kyber-guard.test.ts`, `evm/kyber-venue.test.ts`, `direct-delivery.test.ts`). Where it differs from the plan below:

- The transaction is built with the quote, so the quote request names the recipient; the venue is offered to a direct delivery
  only then, and only for a token output (the coin's arrival at a recipient is not read from such a receipt).
- It applies to strategies whose delivery is `direct_or_forward` or `direct_or_defer`. Policy `forward` is the owner's choice and
  still buys to the wallet: the saving comes when the owner picks a direct policy.
- `dstReceiver` is checked at the quote, at the build and on the signed bytes; the engine's own address-book check before the
  signature compares the decoded address. A buy falling back to forwarding asks again without the recipient.
- Checked against the live API and by simulation on both chains on 2026-12-25 (DIRECT_DELIVERY.md, "What was verified";
  fixtures in `test/fixtures/kyber/recipient/`).
- The Uniswap Trading API is unchanged (not offered for direct delivery).

The plan as written:

A buy through KyberSwap or the Uniswap Trading API always lands on the wallet and is sent on (`driver.ts:562`, `:607`), while the
on-chain routers pay the recipient themselves (`driver.ts:644`).

- **KyberSwap.** `/route/build` takes `recipient` (`kyber-api.ts:146`), and the pinned router enforces the minimum by the balance
  of `dstReceiver` (`kyber-guard.ts:17-21`, read from the verified source), so a token that takes a fee on transfer cannot
  deliver less unseen. Change: `buildKyberSwap` passes the buy's recipient; `kyber-guard.ts:140` compares `dstReceiver` with
  `intent.recipient` (the wallet, or the address-book recipient chosen for this buy) in place of `intent.wallet`; the rest of the
  guard stays. What arrived is already measured at a recipient for direct buys (`getTxStatus` with `watch`). The rule of
  `driver.ts:644-651` (a V3 route pays a third party only for tokens that cannot change their transfer rules) is not needed
  here: the check is the recipient's balance, as on V2.
- **Uniswap Trading API.** The guard already reads each command's recipient (`uniswap-guard.ts:130`). Whether `/quote` takes a
  recipient other than the swapper for classic routes: not verified (no key). Read the OpenAPI document of `PROVIDERS.md` [37]
  first; leave the venue as it is if it doesn't.
- Tests: the guard with a recipient (accepted when it is the chosen one, refused for any other, refused when the build names
  the wallet though a recipient was asked); `direct-delivery.test.ts` with the Kyber venue and with a fee-on-transfer token.
- Money rule 4 holds: one more field is checked, none less. Files: `chains/evm/{driver,kyber-guard,kyber-venue}.ts`.

### 4.3 Plan what is sent (built 2026-12-25)

**Built** (`fees.ts` `routeFee`, `legNeeds`, `legsFeeUsd`; `scheduler.ts` `feeParts`, `seenRoute`; `executor.ts` `noteRoute`,
`noteForwarded`; `ChainDriver.approvalsThrough`, `estimateApprovalFee(level, count?)`; tests in `shared-approval.test.ts`,
`direct-delivery.test.ts`, `evm/ledger.test.ts`, `fees.test.ts`). Where it differs from the plan below:

- The delivery is kept with the route of the latest buy that knew it, refused ones too, not of the last confirmed buy: a buy
  that fell back to forwarding and was refused for its fee must make the next plan count the send, or the same leg would be
  planned again. "Direct" is written only once the swap that pays the recipient is built; a buy refused before that says
  nothing about delivery.
- The driver takes a count, not a router: the plan asks `approvalsThrough(router)`, and the executor passes the number of
  approval transactions it built (a cleared allowance among them).
- Left as it was: the pot's first gate (`feeFloor`, one whole buy with its send), the coin budget of a batch (counts the send),
  the slice floor of a cut buy, shared fee budgets. All stricter than what is paid, none looser.

The plan as written:


- **Delivery by history.** `Store.lastSwapRoutes` gains `delivery: "direct" | "forward"` from the last confirmed buy of the token
  on this wallet (`executor.noteRoute`). A token never bought is planned as today; one whose last buy was delivered directly is
  planned without the send, for 6 hours, like its gas. The executor still checks the buy it builds.
- **Approvals per router.** `estimateApprovalFee(level, router?)`: two only for `uniswap-api`, one otherwise; `legNeeds` has the
  router. The executor's check adds an `approve-reset` when the built transactions hold one.
- Tests: `shared-approval.test.ts` cases for both; the ledger row "$10 into 20 tokens, forwarded, BNB Smart Chain" buys 20 legs
  with a history of direct delivery and 16 without.
- Files: `engine/{fees,scheduler,executor}.ts`, `chains/evm/driver.ts`, `db/store.ts`.

### 4.4 Buy when Ethereum gas is low (built 2026-12-25)

The engine does not do this: a pot waits only for more money, and a schedule is a clock (no rule in `engine/` reads a fee
history). Option D of evm-small-buys.md proposed it; here is the measurement and a design in three steps.

What waiting would have paid on the 14-day sample (`analyze.py`): a buy due at every sample, bought at the first sample within
the wait whose base fee is at or under a line drawn from the 7 days before, else at the end of the wait. Buying at once paid
0.176 gwei on average (median 0.100).

| Longest wait | at or under the 7-day median: mean paid | at or under the lower quartile: mean paid |
|---|---|---|
| 3 h | 0.151 (15% less) | 0.167 (5% less) |
| 6 h | 0.120 (32% less) | 0.154 (13% less) |
| 12 h | 0.075 (58% less) | 0.084 (52% less) |
| 24 h | 0.070 (60% less) | 0.056 (68% less) |

The median line with 12 hours takes nearly all there is; the lower quartile needs 24. A buy due in the cheap hours waits for
nothing. For a small pot this is more than a price: $50 into 20 tokens buys 16 legs at 0.10 gwei and 3 at 0.46.

**Steps 1 and 2 built 2026-12-25** (`engine/gas-history.ts`, `ChainDriver.lastBaseFee`, readiness `gasAdvice`; tests in
`gas-history.test.ts` on the 14-day sample as a fixture). Where they differ from the plan: Ethereum only; 7 days kept, not 14, as at most 1008 samples whatever their stamps (the
advice reads 7, and the list is rewritten whole in the settings table: step 3 can widen it); no request of its own, so an idle
server has gaps; the advice does not count the tokens the batch would buy, and the hours are named only when the samples show
them (1.5 times or more). Shown by the API and the agent tool; the panel does not show it yet.

**Step 3 built 2026-12-25** ([ADR 0025](../adr/0025-wait-for-cheap-ethereum-gas.md); `engine/gas-wait.ts`, `gasWait` in
`engine/gas-history.ts`; tests `lanes/gas-wait.test.ts`). Where it differs from the plan: the setting is `gasWaitHours`, 0 to 12, not
`gasWait.maxHours` up to 72; the chains are those marked `costlyGas`, not every EIP-1559 chain; a batch with stock legs is bought 30
minutes before its session ends at the latest; the panel has a switch (12 hours), not a number.

1. **Record (build).** The scheduler stores one base-fee sample per chain with a floating fee every 10 minutes, 14 days kept, in
   one small table (the driver reads the fee market every 30 s anyway). `engine/gas-history.ts`, pure: quartiles of a window.
2. **Advise (build).** Readiness says for an Ethereum lane "gas is in the dearest quarter of the last 7 days: this batch buys 3 of
   16 tokens now", and the strategy window suggests a calendar schedule (ADR 0021) outside 13:00 to 18:00 UTC. That is the
   owner's zero-code version of step 3, available today.
3. **Wait (owner).** `strategy.gasWait: { maxHours: 0..72 }`, 0 by default and for every stored strategy; 12 suggested for a
   strategy that buys daily or less often. A batch due on a chain with `feeModel.type === "eip1559"` waits while the base fee is
   above the median of the last 7 days of samples and it has been due for less than `maxHours`; then it buys under the usual
   limits. Never above the fee limit in either case. With less than 24 hours of samples there is no wait. The reason carries both
   numbers: "gas 0.42 gwei; buys at 0.09 or lower, or at 14:00 UTC at the latest". A stock leg is never moved out of the US
   session it was due in. A lane transfer towards a waiting lane is not held back.
- Tests: those listed for D in evm-small-buys.md; the samples survive a restart; a stock leg never leaves its session;
  `maxHours: 0` changes nothing (`pnpm behavior`); the table above as a fixture for the pure rule.
- Files: `engine/scheduler.ts`, `engine/gas-history.ts`, `db/store.ts`, `packages/shared` (strategy schema, readiness), the
  strategy window.

### 4.5 One transaction per batch by EIP-7702 (owner: ADR and security review)

Option E planned several swaps in one Universal Router call under one Permit2 allowance: one router only, a guard for a new
calldata layout, and a standing allowance. EIP-7702 does it for every router with less to trust: **the wallet itself executes
the calls the engine already builds and checks one by one.**

**Status.** Live on Ethereum since Pectra and on BNB Smart Chain since Pascal, 2025-03-20 (documented:
[ethereum.org](https://ethereum.org/roadmap/pectra/7702.md), [BNB Chain](https://bnbchain.org/en/blog/bnb-chain-announces-pascal-hard-fork)),
and in use on both today (section 1). The installed `viem` 2.58.13 signs authorizations for local accounts and has ERC-7821
helpers (`node_modules/viem/_types`). A delegation is set once by a transaction of type 4 and stays until the key changes it.

**What a batch becomes.** One transaction from the wallet to itself, `execute(mode, calls)`, with
`calls = [approve(router, total)] + swaps + sends`.

| | today | one transaction | saved |
|---|---|---|---|
| a leg, held | 150k | about 127k | 15% |
| a leg, forwarded | 215k | about 173k; 127k where the swap pays the recipient (4.2) | 19%; 41% |
| 20 legs forwarded | 41 transactions, about 8 minutes on Ethereum | 2 to 3 transactions, a block each | |

Estimated: 21k of intrinsic gas less for every call but the first, about 4k less a swap for accounts and a balance slot already
touched, about 2k more a call for the executor. To be measured on a fork before anything else. Setting the delegation costs
25,000 gas once per wallet and chain, 12,500 of it refunded ([EIP-7702](https://eips.ethereum.org/EIPS/eip-7702)). In dollars:
$0.18 on a 50-leg Ethereum batch at the median fee, $0.80 at 15:00 UTC, $0.03 on BNB Smart Chain. **What is not gas weighs
more**: every leg at one gas price (no leg sent back by a fee that rose during the batch, the bounce of #26), a batch in a
block, and an allowance that exists only inside the transaction.

**The delegate.** Requirements, each one checkable: no storage (nothing to initialise or collide); `execute` callable only by
the wallet itself (`msg.sender == address(this)`), so only a transaction signed by the wallet's key runs calls; no upgrade, no
owner, no ERC-4337 entry point, no session keys; the same verified bytecode on both chains; a published audit.

| Candidate | Fits | Open |
|---|---|---|
| BEBE, Solady's basic ERC-7821 executor ([repo](https://github.com/Vectorized/bebe)) | stateless, self-call only; adds an ERC-1271 check by the wallet's own key | audit and deployed addresses: not found |
| OpenZeppelin Contracts 5.x account with ERC-7821 ([docs](https://docs.openzeppelin.com/contracts/5.x/accounts)) | an audited library | deployed by us: the deployment is not audited |
| MetaMask's stateless delegator, Uniswap Calibur ([list](https://github.com/Arvolear/awesome-eip-7702-delegations)) | audited (from memory, not verified here) | far more surface: delegations to third parties, ERC-4337, key management |
| Coinbase's EIP-7702 proxy | | upgradeable: excluded |
| An own 30-line contract | exactly what is needed | no audit: excluded |

The review picks one and pins its address and code hash per chain in `chains/evm/dexes.ts`, with the source, as routers are
pinned. Before every batch the engine reads the wallet's code and requires exactly `0xef0100 ‖ delegate`.

**Each inner call is still checked field by field (money rule 4).** Nothing new is trusted from a provider:
- The engine assembles the batch from the `PreparedTx` lists `buildSwap` returns today, each past its own guard (`kyber-guard`,
  `uniswap-guard`, the on-chain encoders, the transfer builder) and simulated alone first.
- A new `batch-guard.ts` decodes the outer calldata before the signature and requires: the target is the wallet; the mode is the
  plain batch; the calls are exactly the planned ones, in order, same target, value and bytes; every target is a pinned router,
  Permit2 or a token of this batch; the approval is exactly the sum of the swaps' inputs; no call targets the wallet itself.
  This is the check ADR 0015 makes for a sweep ("decoded and must hold exactly the planned transfers").
- The whole batch is simulated; afterwards the wallet may have lost at most the planned input and every token's minimum must
  have arrived, at the wallet or the recipient.

**State machines (money rule 1).** As a sweep: one signed transaction is written to every row it carries, in one database
transaction, before it is sent; its outcome is written to all of them at once; it is never signed again while it can land
(`executor.ts` `broadcast(e, record, rows)` and `claimUnsent` already take several rows). A buy's amount comes from the
`Transfer` logs of its output token (`getTxStatus` with `watch`), so a batch carries at most one leg per output token.

**A failed leg.** The batch is atomic: one leg under its minimum reverts all of it, and the gas used up to there is lost. So a
leg that fails the simulation is left out and goes alone, on today's path; a batch holds at most 10 legs (a setting) and 10M
gas (Ethereum's cap is 16.7M; BNB Smart Chain's is not known, the same limit is used); a batch refused on chain moved nothing,
and each of its legs then goes alone under ADR 0008. What a failed batch paid is shared over its legs and counts against their
limits, as failed tries do.

**What the delegation risks for the wallet.**
- A flaw in the delegate is a flaw in every wallet that uses it: hence the requirements, the pin and the review.
- The authorization is signed for one chain id, never 0: one without a chain can be replayed wherever the nonce fits
  ([ePrint 2026/2060](https://eprint.iacr.org/2026/2060.pdf)). The same address on the other chain is delegated separately.
- The address now has code. Not verified, to be simulated per token before a wallet is switched: issuers' transfer rules that
  treat contracts differently (Ondo, xStocks on EVM), safe transfers of NFTs, senders that pay coin with 2,300 gas. Deposits and
  the scan read logs and balances and are unaffected.
- It is reversible: the key delegates to the zero address in one transaction. The key stays the only authority.
- Signing a delegation is a new kind of signature: its own owner switch, off by default, per wallet, by the owner's session and
  master password, never by an API key, checked before every batch like live trading.

**Phases.** (1) The fork measurement and the choice of delegate; no engine code. (2) The ADR; forwards only (a sweep of sends:
the simplest calls, and the sweep path exists). (3) The approval and the swaps. Files: `chains/evm/{driver,batch-guard,dexes}.ts`,
`engine/{executor,wallet-work}.ts`, `chains/types.ts`, settings, the wallet window, the README's diagram of a buy's steps.
Phase 1 should wait for Glamsterdam (2027-01-26): it changes the number that justifies the rest.

### 4.6 CoW Protocol as a venue (step 1 built 2026-12-28; then owner)

**Step 1 is built**: CoW's price stands in `readOnlyQuotes` ([liquidity-providers.md](liquidity-providers.md), section 9). Whether solvers fill Ondo's tokens is answered: yes, on Ethereum, and some xStocks too
([measurements](../research/2026-12-28-stock-routes.md)). There is a practical minimum of about $10 on Ethereum. Step 2 is ADR [0033](../adr/0033-orders-signed-off-chain.md), proposed. The text below is of 2026-12-24.

Why this one of the intent venues: the order is typed data the engine writes itself (sell token, buy token, receiver, sell
amount, minimum buy amount, expiry, kind), so nothing a provider built is signed, which is stricter than rule 4 asks; solvers pay
the gas and take it from the sell amount, so the wallet needs no coin and an order that fails or expires costs nothing; the
receiver can be the address-book recipient. It is listed on BNB Smart Chain as well as Ethereum; settlements cost solvers about
$0.017 there and about $1.12 on Ethereum on average, and a volume fee of about 2 bps is reported, with sources disagreeing
(documented, secondary: [Bitquery](https://bitquery.io/investigations/cow-swap-solver-auctions), [Dexsheet](https://dexsheet.com/cowswap/)).
No protocol minimum was found. At $5 to $100 on Ethereum the solver's gas is the same gas, so at a low fee the price is not
expected to beat an own swap. Whether solvers fill Ondo's tokens: not found.

Step 1 (read-only): quote the baskets' tokens at $5, $20 and $100 through CoW's quote endpoint beside the venues in
`readOnlyQuotes`, `executable: false`, and record net output against the on-chain routes for a week. Step 2 only where it wins:
an ADR. It needs one exact approval per batch to CoW's vault relayer (as today's), an order state machine modelled on the
Solana order venue (`PROVIDERS.md`, "How `/swap/v2/order` is executed": signed, stored, submitted, read from the chain), and the
rule that an order is replaced only once its expiry has passed on chain.

### 4.7 Fewer, larger legs (the owner's setting)

"auto" already buys as many tokens as the pot is worth and rotates through the rest (ADR 0016); `maxFeePct` sets how many. On
Ethereum at the median fee, $50 into 20 tokens: 16 legs and 0.77% in fees at a 1% limit; 3 or 4 legs and about 0.2% at 0.25%, each
token bought every fifth deposit, the weights within the bound ADR 0016 proves. Economy mode halves the limit the same way.
Nothing to build; readiness could show "fees per deposit at this limit" for an Ethereum lane (S, the panel only).

### 4.8 Looked at and left out

| What | Why not |
|---|---|
| EIP-2612 permit in the swap's multicall (`selfPermit`) | of the four pot coins only USDC on Ethereum is known to have it (from memory, to be read on chain); it would save under 10k gas (estimated) of a 200k buy |
| Permit2 by signature in the Universal Router | removes one of the Uniswap venue's two approvals, and needs a standing allowance to Permit2, which "never more than the open buys" forbids. A decision of its own; 4.5 removes both without it |
| EIP-3009 | gasless sends of USDC through a relayer; nothing for a swap |
| ERC-4337 | a bundler and an entry point add gas per operation and a third party. Paying gas from the pot's coin is what it would bring, and the refill does that with one swap for many buys |
| EIP-5792 | an interface between an app and a wallet; the engine is the wallet |
| UniswapX | about $300 and up per order (`PROVIDERS.md` [21]) |
| 0x Gasless | a key, stocks on request; smallest trade about $10 on Ethereum and $1 elsewhere ([0x FAQ](https://docs.0x.org/docs/introduction/faq)); the swap is the provider's transaction |
| 1inch Fusion, PancakeSwap X | 1inch needs a key; the smallest order of either: not found (PancakeSwap's limit orders start at $50, [docs](https://docs.pancakeswap.finance/trade/limit-orders)) |
| BNB Chain's "0 Fee Carnival" | free wallet-to-wallet sends of USDC, USD1 and U from partner wallets; contract calls are excluded, so no swap and no forward of a bought token. The last extension found ends 2026-07-31; whether it runs now: not found ([BNB Chain](https://www.bnbchain.org/en/blog/move-your-stablecoins-for-free-0-fee-carnival-for-usdc-usd1-u-transfers-extended), [Blockchain.News](https://blockchain.news/news/bnb-chain-extends-zero-fee-stablecoin-transfers-april-2026)) |
| Several buys in flight with nonces in a row (`buy-speed.md` #4) | speed only; 4.5 gives the speed with one nonce |

## 5. Invariants every proposal keeps

Those of evm-small-buys.md, and: the engine never raises a limit; a signed transaction or order is stored before it is sent and
never signed again while it can land; an approval is exact and never outlives what it was made for (4.5 shortens it to one
transaction); every recipient is the wallet or the address-book recipient of that buy; a wait (4.4) only delays a buy, by at
most what the owner set.

## 6. Not verified

- Swap gas on today's routes (last measured 2026-12-09) and anything about aggregator routes; the base fee before 2026-12-10.
- The 7702 saving (needs a fork), the delegates' audits and addresses, how issuers' tokens treat an address with code.
- Glamsterdam's effect on an approve, a transfer and a swap; whether BNB Smart Chain caps a transaction's gas.
- The Uniswap Trading API's recipient parameter; CoW's prices at $5 to $100 and its coverage of tokenized stocks.
- Whether BNB Chain's fee programme still runs.
- D2 against a real node (the simulator does not model what a signature must hold).
