# Chain lanes: one basket across chains

The owner's question (2026-12-17): can a basket ignore chains and liquidity altogether? Money arrives as USDT or USDC on any
chain; the engine moves it, through a bridge or a swap, to whatever chain each token is best bought on, picks the cheapest
way every time, and the owner runs **one** strategy, not one per chain.

Short answer: yes, and it does not have to cost much, on one condition: **money between chains moves in batches, not per
buy**. A move has a fixed part (network fees, a provider's flat fee) that a $2 buy can't carry, and a share of the amount that
is small (0 to 0.1%). So each chain's share of a deposit is owed to that chain and moves once it is big enough for the fixed
part to fit inside the owner's fee limit, and, for a strategy that buys on a schedule or once a pot is big enough, only when the
chain needs it; until then it waits and grows with the next deposits. Measured, this makes moving money cost about 0.05 to
0.5% of what moves, once it moves (below).

This document is the protocol. What is built today is marked; the rest is the plan, in phases.

## Terms

| Term | Meaning |
|---|---|
| lane | the part of a strategy on one chain: its wallet there, the basket's tokens on that chain, the pot on that chain |
| share | a lane's weight: the weights of the basket's tokens on its chain, summed. The `cash` item is no lane's: it stays wherever money lands |
| owed | a lane's share of a deposit that landed on another chain and hasn't moved yet |
| lane transfer | one move of owed money from one chain (and coin) to another: a route, or a route and a swap on arrival |
| route | one way to move stablecoins: `local_swap` (USDT↔USDC on one chain), `cctp` (Circle burn and mint, USDC), `relay` (an intent filled by Relay's solver) |
| minimum transfer | the smallest amount a route moves within the limit: `fixed / (limit − bps)` |

## Invariants

These hold in every phase. A change that breaks one is a bug.

1. **One strategy, one basket, one pot.** The owner never creates one strategy per chain. A basket may list tokens on several
   chains; a strategy has one lane per chain its basket touches, and one per chain it only takes deposits on (ADR 0031).
2. **Money moves only between the strategy's own addresses.** A lane transfer's recipient is the same strategy's wallet on the
   other chain, derived from the same recovery phrase (the EVM address is the same on Ethereum and BNB Smart Chain; Solana has
   its own). No lane transfer ever names an outside address, not even the owner's cold wallet: delivery is each lane's own buys going
   to an address of its chain family, never a move between chains (phase 6, below).
   A refund (a Relay intent that wasn't filled) goes back to the sending wallet.
3. **Only stablecoins move.** USDT and USDC (the addresses of `CHAIN_STABLES`). A bought token is never bridged, wrapped or
   unwrapped. A position on one chain stays there.
4. **Local first.** A lane's share that is already on its chain never moves. A deposit's own chain buys at once, as today.
5. **Bounded cost, never raised.** A transfer moves only when a quote read right before signing costs at most
   `crossChain.maxBridgeFeePct` of what it moves (default 0.5%). The cost is what the quote keeps plus the origin network fee: the
   quote's figure, our own estimate (`engine/lane-gas.ts`) or, on Solana, what the quoted transaction itself pays, whichever is the
   largest, in the funder, when the owner approves and before every signature. A fee that can't be read, or a coin price older than 15
   minutes, is never taken as zero: the money waits. An EVM transaction is signed under a ceiling: what the limit leaves after the quote
   and the other transaction (`SignOptions.maxFee`). It is signed with the room over the base fee every transaction has, or not at all, and
   on Ethereum a transfer without that room isn't started. The price and the quote are held to their age again right before the key signs. The model in this document decides only *when to ask*; the
   fresh quote decides. The model follows the chains' network fees (below, "The route model") and counts that room, so the smallest
   transfer it names is the one that is started; it sets no amount, and nothing raises a limit on its own.
6. **Never atomic, always accounted.** A transfer is two transactions on two chains with someone (Circle, a solver) in between.
   It is a persisted state machine (the bridge's, `docs/CROSS_CHAIN.md`): a signed transaction is stored before it is sent and
   re-sent, never re-signed; money in transit is counted in the strategy's books until it is credited on arrival or refunded.
7. **Switches.** Automatic lane transfers need: `crossChain.enabled` and the owner-only `crossChain.autoLanes` (both on by
   default, ADR 0005), the strategy's own switch "Moves between chains" (off for a new strategy, ADR 0011), live trading, the kill switch off and an
   unlocked vault. A strategy's first live transfer, and the first after a policy change or a new lane, waits for one owner approval
   of its exact quote. Finishing a transfer already started needs the last three only, so turning the feature off never strands
   money in transit. Caps: `maxInTransitUsd` (all lanes, all strategies) and `dailyTransferUsd`.
8. **The quote is untrusted.** A provider's API builds the transaction; the engine checks it against what it asked for before
   signing (below, "Checks before signing"), like the Jupiter and Uniswap guards do today.

## How a deposit flows

This is a strategy with "Moves between chains" on. With it off (where a new strategy starts, ADR 0011) nothing is split: a deposit,
less the basket's stablecoin share, belongs to the lane it lands on and nothing is owed to another. Turning it off frees what was owed
in the same transaction (`switchLaneTransfers`) and ends a waiting proposal; a transfer already started finishes, and what it gives
back is free too. The funder's tick frees what an older version left owed by a strategy that is off, paused ones included. A deposit
held for an open transfer is planned by the switch as it is when the transfer ends. Turning it on changes only later deposits,
and the money on a chain that only takes deposits (below).
An edit that takes a strategy from one chain to several turns the switch off in the same transaction (`movesOffOnNewChain`); the answer
names the strategies in `movesTurnedOff`.

**Chains that only take deposits** (`depositChains`, ADR 0031). A strategy may have a wallet on a chain its basket buys nothing on. What lands there is
owed to the chains it buys on; nothing is ever owed or moved to it. Money there that is owed to nobody (it came while moves were off, was put into
the pot by hand, or its chain left the basket) is split for the buying chains before each round of the funder, while moves are on (`engine/deposit-chains.ts`).

```mermaid
flowchart LR
    dep["Deposit<br>USDT or USDC<br>on chain X"] --> split["Split by lane shares"]
    split -- "lane X share" --> buyX["Lane X pot<br>buys now (as today)"]
    split -- "lane Y share" --> owed["Owed to Y<br>(credit on X, reserved for Y)"]
    owed -- "sum ≥ minimum transfer,<br>Y needs it (next buy near, or pot reaches its minimum batch),<br>and fresh quote ≤ limit" --> xfer["Lane transfer<br>X → Y (state machine)"]
    owed -- "below, or not needed yet" --> wait["Waits for the next deposits"]
    xfer -- "arrived, measured" --> potY["Lane Y pot<br>(credit on Y)"]
    xfer -- "not filled" --> refund["Refund to X<br>owed again"]
    potY --> buyY["Lane Y buys"]
```

1. **Deposit.** The monitor sees USDT or USDC arrive at any lane wallet of the strategy. Every lane wallet is a deposit address:
   the panel shows one EVM address (Ethereum and BNB Smart Chain) and one Solana address, both taking either coin.
2. **Split** (`planDeposit`). The deposit is credited in parts in the same database transaction: the deposit chain's share as a
   normal credit; each other lane's share as a credit on the same wallet and asset, **reserved for that lane**
   (`credits.reserved_for_lane`); the basket's stablecoin share (`cash`) as a credit **reserved for `cash`**, which stays on the
   wallet it landed on and is owed to nobody. The scheduler of the deposit chain never spends a credit reserved for another lane
   or for cash.
3. **Decide** (the lane funder, a loop like the scheduler). Per strategy, per (source wallet, coin, destination lane): sum the
   reserved credits; price the cheapest route with the model; below the minimum transfer it waits. Above, it reads a fresh quote;
   over the limit it waits (and backs off); within, it creates a lane transfer and consumes those credits **in one database
   transaction** (the same guarantee as a batch: a credit is spent once). A part of a deposit below `minDepositUsd` is never moved:
   the funder sets the whole deposit aside first. Money is moved when it is needed (below, "Decide").
4. **Move.** The transfer runs its state machine on the source wallet's turn (`Executor.exclusive`, as bridges do today), so
   nonces stay ordered and the executor yields to it. Two transfers of one wallet never have a transaction with a nonce in flight at
   the same time: the second signs once the first one's is mined.
5. **Arrive.** What the destination wallet measurably received is credited to the same strategy's pot on that chain, once
   (`credits.transferred_from`, unique per transfer). From there the lane's scheduler buys as today.
6. **Refund or fail.** A Relay intent that isn't filled within its time is refunded to the source wallet; the refund is credited
   back as owed to the same lane. A transfer that sent nothing gives its credits back. The first retry is immediate; after two
   transfers of a lane in a row that failed or were refunded, the next waits 1, 2, 4... minutes, up to 30. A transfer with money in an unknown place
   stops for the owner (`RECOVERY_REQUIRED`), never retries blindly.

### Which coin a lane is paid in

Each lane buys with the coin its tokens are cheapest in (USDC for Solana stocks, through JupiterZ; usually USDT on BNB Smart
Chain). A route may deliver that coin directly (Relay swaps USDT to USDC in the same intent for 0.01%), or deliver the other
coin and a swap follows on arrival; the planner prices both and takes the cheaper (`lanePaths`).

### Weights over time

Phase 2 splits each deposit by the target shares. A lane that drifts (a price moved, a share waited) is brought back by
buy-only rebalancing, as today: the share of the next deposits a lane gets follows its distance from target
(`catchUpBps`), computed over the whole basket rather than per chain. Nothing is ever sold to rebalance.

## Costs

### Measured (read-only Relay quotes, 2026-12-17 and 2026-12-24)

Every pair of the six stablecoins (USDT and USDC on Ethereum, BNB Smart Chain and Solana) through Relay's `/quote/v2`, keyless,
with a public address as user; nothing signed. Read twice: at $10 and $1,000 on 2026-12-17
(`apps/server/test/fixtures/relay-quotes-2026-12-17.jsonl`, 60 quotes, the swaps on one chain included) and at $10, $100 and $1,000
on 2026-12-24 (`relay-quotes-2026-12-24.jsonl`, 96 quotes, Base included, with Relay's own split of each fee). Cost = what goes
in − what comes out + the origin network fee (approval included). Fixed and share are the straight line through $10 and $1,000;
the $100 quote lies within $0.009 of it on every pair.

The second reading (Ethereum gas 0.067 to 0.070 gwei, ETH $1,560, BNB $463, SOL $61), and the model of `lane-routes.ts` beside it:

| From → to | $10 | $100 | $1,000 | Fixed | Share | of it Relay's fee | Model at $10 / $1,000 | Time | Txs |
|---|---|---|---|---|---|---|---|---|---|
| bsc.USDC → eth.USDC | $0.046 | $0.140 | $1.04 | $0.036 | 10.0 bps | 10.0 bps | $0.046 / $1.04 | 4 s | 2 |
| bsc.USDC → eth.USDT | $0.039 | $0.120 | $0.85 | $0.031 | 8.2 bps | 11.0 bps | $0.044 / $0.86 | 4 s | 2 |
| bsc.USDC → sol.USDC | $0.035 | $0.145 | $1.22 | $0.023 | 12.0 bps | 12.0 bps | $0.035 / $1.22 | 1 s | 2 |
| bsc.USDC → sol.USDT | $0.033 | $0.122 | $1.04 | $0.023 | 10.2 bps | 13.0 bps | $0.034 / $1.04 | 1 s | 2 |
| bsc.USDT → eth.USDC | $0.050 | $0.203 | $1.67 | $0.034 | 16.4 bps | 11.0 bps | $0.052 / $1.66 | 4 s | 2 |
| bsc.USDT → eth.USDT | $0.041 | $0.140 | $1.03 | $0.031 | 10.0 bps | 10.0 bps | $0.046 / $1.04 | 4 s | 2 |
| bsc.USDT → sol.USDC | $0.042 | $0.207 | $1.82 | $0.024 | 18.0 bps | 13.0 bps | $0.042 / $1.84 | 1 s | 2 |
| bsc.USDT → sol.USDT | $0.034 | $0.142 | $1.22 | $0.022 | 12.0 bps | 12.0 bps | $0.035 / $1.22 | 1 s | 2 |
| eth.USDC → bsc.USDC | $0.044 | $0.110 | $0.74 | $0.037 | 7.0 bps | 7.0 bps | $0.046 / $0.74 | 1 s | 2 |
| eth.USDC → bsc.USDT | $0.043 | $0.091 | $0.56 | $0.037 | 5.2 bps | 8.0 bps | $0.044 / $0.56 | 1 s | 2 |
| eth.USDC → sol.USDC | $0.039 | $0.072 | $0.34 | $0.036 | 3.0 bps | 3.0 bps | $0.041 / $0.34 | 1 s | 2 |
| eth.USDC → sol.USDT | $0.036 | $0.051 | $0.16 | $0.034 | 1.2 bps | 4.0 bps | $0.039 / $0.16 | 1 s | 2 |
| eth.USDT → bsc.USDC | $0.037 | $0.162 | $1.32 | $0.024 | 13.0 bps | 8.0 bps | $0.052 / $1.36 | 1 s | 2 |
| eth.USDT → bsc.USDT | $0.031 | $0.101 | $0.73 | $0.024 | 7.0 bps | 7.0 bps | $0.046 / $0.74 | 1 s | 2 |
| eth.USDT → sol.USDC | $0.034 | $0.123 | $0.92 | $0.025 | 9.0 bps | 4.0 bps | $0.047 / $0.96 | 1 s | 2 |
| eth.USDT → sol.USDT | $0.026 | $0.059 | $0.33 | $0.023 | 3.0 bps | 3.0 bps | $0.041 / $0.34 | 1 s | 2 |
| sol.USDC → bsc.USDC | $0.030 | $0.105 | $0.85 | $0.022 | 8.2 bps | 8.2 bps | $0.031 / $0.85 | 1 s | 1 |
| sol.USDC → bsc.USDT | $0.029 | $0.084 | $0.67 | $0.022 | 6.4 bps | 9.2 bps | $0.029 / $0.67 | 1 s | 1 |
| sol.USDC → eth.USDC | $0.033 | $0.046 | $0.12 | $0.032 | 0.8 bps | 0.8 bps | $0.035 / $0.11 | 4 s | 1 |
| sol.USDC → eth.USDT | $0.029 | $0.025 | -$0.07 | $0.030 | -1.0 bps | 1.8 bps | $0.033 / -$0.07 | 4 s | 1 |
| sol.USDT → bsc.USDC | $0.039 | $0.194 | $1.72 | $0.022 | 17.0 bps | 12.0 bps | $0.040 / $1.74 | 1 s | 1 |
| sol.USDT → bsc.USDT | $0.033 | $0.132 | $1.12 | $0.022 | 11.0 bps | 11.0 bps | $0.033 / $1.12 | 1 s | 1 |
| sol.USDT → eth.USDC | $0.043 | $0.150 | $1.17 | $0.032 | 11.4 bps | 6.0 bps | $0.045 / $1.15 | 4 s | 1 |
| sol.USDT → eth.USDT | $0.035 | $0.089 | $0.53 | $0.030 | 5.0 bps | 5.0 bps | $0.039 / $0.53 | 4 s | 1 |

A swap between the two coins on one chain was read on 2026-12-17 only (Relay's same-chain quote, a stand-in for one DEX swap):

| Chain | USDT → USDC, $10 / $1,000 | USDC → USDT, $10 / $1,000 | Of it network fee | Time | Txs |
|---|---|---|---|---|---|
| Ethereum | $0.292 / $1.22 | $0.241 / -$0.29 | $0.25 to $0.43 | 12 s | 2 |
| BNB Smart Chain | $0.020 / $0.91 | $0.003 / -$0.70 | $0.010 to $0.013 | 0.45 s | 2 |
| Solana | $0.009 / $0.90 | -$0.006 / -$0.70 | under $0.001 | 0 s | 1 |

What the tables say:

- **The fixed part is Relay's $0.02 and the network fees of both sides.** $0.022 between Solana and BNB Smart Chain; $0.030 to
  $0.037 to or from Ethereum at 0.07 gwei, $0.058 to $0.069 a week earlier at about 2.75 times that fee. Ethereum gas was 8 gwei on
  2026-12-04, more than a hundred times the second reading. Time: 1 to 5 seconds.
- **The share is Relay's own fee first, and it is not zero for the same coin.** By direction: Ethereum → Solana 3 bps, Solana →
  Ethereum 5 (USDT) and 0.8 (USDC), Ethereum → BNB Smart Chain 7, BNB Smart Chain → Ethereum 10, Solana → BNB Smart Chain 11 (USDT)
  and 8.25 (USDC), BNB Smart Chain → Solana 12; another coin on arrival adds 1 bps. Relay's documents call it the solver's
  rebalancing cost. It did not move between the two readings (within 0.1 bps on every pair): it is a price list.
- **On top of it comes the price between the coins**, which did move: USDT → USDC cost 9.3 bps on 12-17 and 5.0 to 5.4 on 12-24;
  USDC → USDT gave back 7.1 bps, then 2.8. No bridge avoids it.
- **A swap on Ethereum is the expensive step**: $0.25 or more of network fee for USDT ↔ USDC there on 12-17. A lane on Ethereum
  should receive the coin it buys with straight from the route (Relay swaps in the intent), never convert on arrival; the planner
  does that.
- Circle CCTP (USDC, Ethereum ↔ Solana): no share, the network fee of a burn and a mint, 15 to 19 minutes from Ethereum; a burn on
  Solana also locks about $0.09 of rent for five days. Plan-only on this engine (`docs/CROSS_CHAIN.md`,
  `docs/research/2026-12-24-bridge-routes.md`).

### The route model

`packages/shared/src/lane-routes.ts` holds these facts apart, each with its date, in place of one fitted line per pair:

| Part | Value | Moves with |
|---|---|---|
| Relay's flat fee | $0.02 | Relay's price list |
| Relay's fee by direction | the basis points above, +1 for another coin | Relay's price list |
| Origin network fee (approval and deposit) | Ethereum $0.0172, BNB Smart Chain $0.0022, Solana $0.0006 on 2026-12-24 | the chain's network fee |
| Destination network fee (the solver's fill) | Ethereum $0.0137, BNB Smart Chain $0.0017, Solana $0.0011 on 2026-12-24 | the chain's network fee |
| Price between the coins | USDT → USDC +5.2 bps, USDC → USDT −2.8 bps on 2026-12-24 | the market, by the day |

- **It reproduces both readings**: every quote between chains within $0.02 and 0.2 bps of the amount, with the network fees and the
  coin price of its day (`apps/server/test/lanes/route-model.test.ts`). The widest gap is Ethereum USDT as origin, where Relay's
  own fee figure was too low (its deposit carried no gas limit) and the model counts the fee of a USDC deposit.
- **The network fees follow the chain.** The server scales them by what a send of a stablecoin costs there now, by the driver's own
  estimate (`engine/lane-route-gas.ts`): read when routes are asked for and the last reading is five minutes old, never on a timer.
  The origin's fee is the larger of Relay's figure and the engine's own estimate of an approval and a deposit, as the quote's check
  counts it. Callers that ask while a read runs share it; a caller waits 3 seconds at most and a later answer is kept; a read that
  failed is tried again when routes are next asked for, half a minute later at the earliest. While a chain can't be read its last
  reading stands for an hour; past that, or with no reading, the figures of 2026-12-24 stand.
- **The highest reading of the last 15 minutes counts.** A fall in the fee counts once it has lasted that long, so a dip of a few
  blocks makes no waiting sum "big enough" and asks nobody for a quote that the fee, back up, would refuse. A rise counts at once
  (its quote would be refused anyway) and is forgotten 15 minutes after it ends: no sum is held to a spike that is over.
- **A route never counts on a gain.** The coin bought at a discount today adds nothing to a route's share: the price moved 4 bps
  in a week, and a route that counted on it would ask for quotes that can't pass.
- **From Ethereum the smallest transfer leaves room for the signature.** A transfer there is started only while the limit has room
  for twice the engine's own network fee (invariant 5). A route carries that as `roomUsd`, and `minTransferUsd` counts it: the
  figure the strategy's state names, the preview shows and the funder asks a quote from is one figure. At the fees of 2026-12-24
  and a 0.5% limit: $11.81 to $13.05 from Ethereum, $6.97 to $8.97 to it from Solana or BNB Smart Chain, $5.34 to $6.13 between
  those two.
- **The model still only decides when to ask** (invariant 5). It sets no amount and raises no limit; the fresh quote, checked
  against the limit, decides.

### Scenarios: three chains, two coins

Cost of the moves as a share of the deposit, now / over time (a share that waits moves later, at the limit at most), limit 0.5%
per move, computed by `previewLanes` with the model above at the fees of 2026-12-24 (the panel shows the same table at the fees
it reads). A preview prices every known route: the Ethereum USDC rows count Circle's burn and mint to Solana, which this engine
can't run yet, and say so.

| Deposit lands as | $2 | $10 | $100 | $1,000 |
|---|---|---|---|---|
| | *basket 60% Solana, 20% BNB, 20% Ethereum* | | | |
| Solana USDT | 0 / 0.20% | 0 / 0.20% | 0.09% | 0.04% |
| Solana USDC | 0 / 0.20% | 0 / 0.20% | 0.07% | 0.02% |
| BNB USDT | 0 / 0.40% | 0 / 0.40% | 0.15% | 0.10% |
| BNB USDC | 0 / 0.40% | 0 / 0.40% | 0.15% | 0.10% |
| Ethereum USDT | 0 / 0.29% | 0 / 0.29% | 0.11% | 0.04% |
| Ethereum USDC | 0 / 0.37% | 0.19 / 0.27% | 0.07% | 0.02% |
| | *basket 1/3 on each* | | | |
| Solana USDT | 0 / 0.33% | 0 / 0.33% | 0.11% | 0.06% |
| BNB USDT | 0 / 0.33% | 0 / 0.33% | 0.13% | 0.08% |
| Ethereum USDT | 0 / 0.24% | 0 / 0.24% | 0.11% | 0.04% |
| Ethereum USDC | 0 / 0.29% | 0 / 0.29% | 0.08% | 0.03% |

Small deposits settle at "limit × the share outside the deposit's chain", less from Ethereum, where the smallest transfer keeps
room for the signature and so costs under the limit: the limit is what the owner pays for not waiting longer. A lower limit makes
transfers wait for bigger amounts and costs less (0.3% takes 40% off the small-deposit column), but not below Relay's own fee
on the route: at 0.12% or less, USDT from BNB Smart Chain never moves to Solana. Sending each
share straight to its chain costs nothing.

### What else exists, and why it isn't the default

| Provider | What it moves | Cost (docs) | Why not the default |
|---|---|---|---|
| Circle CCTP V2 | USDC only, Ethereum ↔ Solana (BNB Smart Chain is not a USDC CCTP chain) | standard: no protocol fee; fast: 1 bps from Ethereum | the best route where it exists: burn and mint, no solver. Already built for EVM ↔ EVM; the Solana legs are not (`CROSS_CHAIN.md`) |
| Relay | USDT, USDC and cross-swaps between all three chains | $0.02 flat + destination gas (its fee page: 0% platform fee for the same token, 0.01% stablecoin swap); measured on top, 0.8 to 12 bps by direction for the same coin, which its fee page calls the solver's rebalancing cost | the default for every pair CCTP doesn't cover. An intent: the solver fills on the destination, then claims the deposit; unfilled is refunded |
| deBridge DLN | both coins, all three chains | 4 bps + a flat fee in the source chain's coin: 0.001 ETH, 0.005 BNB, 0.015 SOL | the flat fee is $2 to $4: fine for $5,000, wrong for $50 |
| USDT0 (LayerZero) | USDT, Ethereum ↔ Solana (legacy mesh, 0.03%) | | no BNB Smart Chain; a second integration for one pair |

### How much fees grow

The deposit chain's share moves nothing. Every other chain's share pays one move, once, when it is big enough. With a limit of
0.5% per move, the most a deposit can pay for moves is `0.5% × (1 − deposit chain's share)`; in practice it is the route's
measured cost, which is lower for amounts above a few dozen dollars. The panel shows it per deposit asset and size
(Settings › Cross-chain › Basket across chains), as "cost over time": the share of each deposit once waiting shares move.

What does not change: each buy still pays its own swap fee on its own chain, under the strategy's fee limit (`docs/FEES.md`).
This is the real constraint for tiny buys, not the bridge: a $0.40 leg on Ethereum costs more in gas than it buys, so a small
basket should keep Ethereum legs few and large, and put small weights on Solana or BNB Smart Chain. The planner can't make a
tiny leg on an expensive chain cheap; the readiness check (`basketMinimum`) says the deposit size at which every leg buys.

### $2 deposits

They work: the deposit chain's share buys at once; the other shares wait, then move once they reach the minimum transfer. A $2
deposit into a basket 60% Solana, 20% BNB Smart Chain, 20% Ethereum, landing on Solana as USDT: $1.20 buys now; $0.40 waits for
BNB Smart Chain until $5.72 (after 15 such deposits) and $0.40 for Ethereum until $7.63 (after 20) at the fees of 2026-12-24.
Moving $0.40 each time would cost 5.7% and 8.6%; batched it costs 0.5% of what moves at most, about 0.2% of each deposit. The alternative the owner
suggested, sending each share straight to its chain, costs nothing, and the panel shows those amounts ("split deposit").

## Checks before signing (phase 3)

A Relay quote (`POST /quote/v2`) returns steps: an exact-amount `approve` of the token to Relay's contract, then a deposit
call (EVM), or one Solana transaction. Before signing, the engine requires:

- the quote's `user`, `recipient` and `refundTo` are this strategy's own wallets (source, destination, source);
- the origin and destination chain and currency are the ones asked for, the amount is exactly the transfer's amount;
- EVM: the approval's spender and the deposit's `to` are Relay's Depository pinned in code for that chain; the approval is the
  exact amount, never unlimited; the deposit's calldata names the same depositor, token and amount, and the id of the order that
  was read (below); `value` is zero for a token;
- Solana: every instruction belongs to an allowed program (compute budget, associated token account, token program, Relay's
  depository program pinned in code), and the transfer is of the asked token and amount from the wallet's own account;
- the simulation succeeds and moves exactly the amount out;
- the quote's output, after fees, is at least `amount × (1 − limit)`, and the order's own deadline is not past (a quote has no
  timestamp: the client notes when it arrived, and the funder re-quotes right before signing).

Anything else refuses the transfer with the reason; the credits stay owed. Status is read from Relay's status endpoint and
confirmed on the destination chain by the wallet's measured balance change, never from the API alone.

CCTP already has its checks (`chains/cctp/message.ts`): every field of the burn message and the attestation.

## Delivery and withdrawals

**Built (phase 6).** A forward destination keeps `address` as the address of the strategy's own chain family (so every stored
strategy reads unchanged) and gains an optional `family: { evm?, solana? }` for the other family's address:
`{ mode: "forward", address, delivery, family?: { solana: address } }`. A strategy that forwards needs an address for every chain
family its baskets touch (a rotation's baskets all count); hold needs none. One EVM address covers Ethereum and BNB Smart Chain,
and it must be in the address book on each of those chains. The check runs at strategy save and at a basket edit that adds a chain
family to a forwarding strategy (the edit is refused as a whole, the lane wallet is not made). Each address is checked for its family
and against the address book of its chain; the strategy's own family is never in `family`. An address for a family the baskets
don't touch yet may be kept, if valid and in the book, so a token of that family can be added later.

Each lane delivers what it buys on its own chain to its family's address, under the strategy's one delivery policy (direct,
forward, direct-or-forward, as on one chain); the lane view (`laneView`) carries that destination, and a lane whose family has no
address holds. Nothing bought is moved across chains to reach a cold wallet. The configuration fingerprint reads the strategy's
own destination, so it is the same from every lane and changes with any family's address. An API key may resend the destination
unchanged but never change any of its addresses or its policy (`sameDestination`). An address-book entry can't be removed while
any strategy uses it for a family. The panel asks for one address per family in the destination settings (and, for an EVM family on
two chains, offers to save the address for the second chain); MCP's destination takes `family` too.

Closing a strategy: lane transfers in flight finish first (the strategy waits in `settlement_pending`); then its pot is released
(a strategy with lanes only releases, as in phase 2): the money stays on each chain's wallet.

## What changes in the code (plan)

Phase 1, **built**:
- `packages/shared/src/lanes.ts`: contracts and the pure planner (`planLanes`, `previewLanes`, `minTransferUsd`).
- `packages/shared/src/lane-routes.ts`: the route model, built from the measurement above ("The route model"), with `executable`
  for same-chain swaps and the providers the engine runs (the others say why they can't run).
- `POST /api/crosschain/lanes/preview` (any key scope, arithmetic only), MCP `preview_chain_lanes`, and the panel's
  "Basket across chains" calculator in Settings › Cross-chain.
- Asset placement (`docs/ASSET_PLACEMENT.md`, binding rules in `AGENTS.md`): which issuer's token on which chain an asset is
  bought as, `POST /api/assets/placement`, MCP `recommend_asset_placement`, and the panel's "Find an asset" (Baskets).

Phase 2, multi-chain baskets and lanes (no money moves between chains yet). Lanes follow placement: a basket's chains are where
its assets are best bought, not a choice the owner makes first.
- Schema v19: `baskets.chain` stays the basket's home chain (a basket is multi-chain when an item names another chain); basket
  items name `chain` (an item without one is on the basket's chain, so every stored basket reads as before). Table
  `strategy_lanes (strategy_id, chain, wallet_id)`; `strategies.wallet_id` stays the primary lane. `credits.reserved_for_lane`.
- The scheduler runs once per lane on a **lane view** of the strategy (`chain`, `walletId` and a sub-basket of that chain's items,
  weights renormalized), so its code, the executor and settlement stay per chain as they are. Executions keep the strategy id.
- `planDeposit` splits by lane shares; owed credits are visible in the strategy's state ("waits for $10 to move to BNB Smart
  Chain").
- Panel: the basket editor adds assets through the asset-first picker (kind → asset → issuer; the chain is the placement's, shown as
  a chip with its reason); "Find an asset" becomes that picker. The strategy configurator shows the deposit addresses per family
  and the cheapest place to deposit (the chain holding most of the basket's weight).
- The picker runs `get_tradability` for the options it shows, so a recommendation never waits on a manual check; saved baskets
  are re-checked on a schedule and a row whose placement no longer passes (a market thinned) is flagged with the better option.
- Lane shares come from the placed items; consolidation counts: a chain holding a small weight pays a lane's moving cost, so the
  placement's funding part is computed against the basket's other lanes.

Phase 2, **built** (backend; the panel is the next step):
- `baskets.chain` is the home chain, not `multi`: the primary wallet lives there. The stablecoin share (`cash`) lives on no chain of
  its own: it stays on the wallet a deposit landed on and is never moved (below). An item on another
  chain says so (`BasketItem.chain`, never on `cash`); a token is a chain and an address everywhere (basket validation, the diff
  and history of a basket, holdings, statistics, the alternatives, the liquidity queue, stock pricing holds).
- Migration v19: `credits.reserved_for_lane`; the credits guard is now (deposit, strategy, lane), so a split deposit is several
  credits and the same part still can't be credited twice; `strategy_lanes` has a row per lane, the primary included, and only for a
  strategy with a multi-chain basket. A single-chain strategy has no rows and runs exactly as before. A lane's wallet can't be deleted.
- Lane wallets (`engine/lane-wallets.ts`): made at strategy save and when a basket in use gains a chain, in the same transaction, from
  the same recovery phrase (the EVM account is shared by Ethereum and BNB Smart Chain; a Solana lane has an address of its own): the
  account of the strategy's own wallet when that is free on the chain, else the lowest free one, else a new one (ADR 0014). Refused: a locked vault (423), a primary wallet that isn't derived from the phrase (a vault
  contract, an imported key), a chain this server doesn't run. A lane's wallet belongs to its strategy: another strategy can't be saved
  on it (409 `lane_wallet_taken`, at create and at an edit that names it), since each deposit there is split and credited by the first.
- Deposits (`planDeposit`): only USDT and USDC are credited on a lane wallet (other assets are recorded, never planned; the strategy's
  triggers name the coins, the same on every chain). After the strategy's share of deposits, `splitDeposit` gives each other lane its
  floored share of the tokens' weight as a credit reserved for it; the lane the money landed on takes the rest, and of that rest the
  basket's stablecoin share (`laneShares` leaves `cash` out, `cashBps` is its weight) is a credit of its own, reserved for `cash`: a
  lane with no token of the basket keeps all of it, so rounding strands no dust where nothing is bought. Never split twice, whatever
  the shares are by then.
- **A dust deposit is set aside whole.** A deposit worth less than the strategy's `minDepositUsd` has none of its parts spent or
  moved: whoever sees one part first, a lane's scheduler or the lane funder, consumes every open part of it as `ignored:` (the lane's
  own, what is owed to other lanes, the cash share), with one log line (`engine/dust.ts`). Without this the owed parts would be bridged
  and spent on arrival, where the delivered credit no longer names its deposit. The value is the monitor's (`usdValue`), else the
  coin's price (the funder reads a stablecoin at its face value).
- **Cash stays where it landed.** A lane's scheduler books its wallet's cash credits as a batch of its own before it plans anything
  (`keepCash`): the credits are consumed and the batch records their value (`cashKeptUsd`; 0 for test money), so the strategy's cash
  total (`cashHeldUsd`, the books' `cashKept`) counts it once, on the chain it sits. The batch has no basket, so it is not a run of the
  lane and moves no interval schedule. A lane's plan, preview and catch-up see its tokens only (`subBasket` leaves `cash` out, the lane's
  holdings carry no cash), because what a lane spends is never cash: the cash share was set aside where the deposit landed, so money
  that arrives for a lane by transfer buys its tokens in full. A lane holds no cash of its own, so catch-up measures its tokens
  against one another; only the strategy as a whole (`holdingsUsd` of the strategy) holds cash.
- The scheduler runs once per lane on a lane view (`engine/lanes.ts`). A lane spends only its wallet's credits that aren't owed to
  another lane (`spendableCredits`); money owed to a lane just waits where it landed, and the strategy's state says how much, with
  what it would take to move it (`minTransferUsd`: the smallest amount that moves within the fee limit; `null` only when no route ever
  does, so money already above it carries a number at or under what is owed, and the panel reads that as ready). Per lane: why it waits, what its tokens are owed, its interval schedule, its holdings. The
  configuration fingerprint is the strategy's, the same from every lane, so one edit of any chain's items replans every lane.
- A pause is a lane's own: a buy sent back to the pot (no gas for the fee, a fee over the limit, a recipient it can't deliver to), a failing
  outside service and a retry storm (30 buys of the lane's chain in an hour, none confirmed) hold back that lane alone, kept under
  `cooldown:<strategy>:<chain>`; the others go on. The daily cap counts the strategy's buys on every chain and pauses every lane
  (`cooldown:<strategy>`, as on one chain). A strategy on one chain keeps its one key, and a forced run (owner or agent) ignores
  pauses as it always did. An error a lane's run throws is that lane's reason to wait (the strategy's state names its chain), and the
  other lanes still run.
- Closing a strategy with lanes only releases its pot (the money stays on each chain's wallet); a basket across chains isn't assessed
  in one go (`POST /api/tradability` per chain). Settings: `crossChain.autoLanes` (on by default since ADR 0005), `maxInTransitUsd`,
  `dailyTransferUsd` exist and are the owner's alone (phase 4 reads them).
- The preview and the plan state show every lane. `POST /api/strategies/:id/preview` keeps its top level for the strategy's own
  chain and adds `lanes`: each other lane planned as its scheduler plans it, on its own wallet and chain, from what that wallet
  can spend, quoted and checked there, with its costs in its chain's coin, its delivery to its family's address, its status, why it
  waits and what is owed to it. The plan state lists the same per lane; MCP `preview_batch` prints them. A one-time run names the
  wallet it pays from and runs on that lane. The panel (Preview next buy) shows one section per lane, the strategy's own chain
  first: the chain, what is owed to it and what that waits for, then size, fee, buys and delivery, or, for a lane with nothing to
  buy, why. A strategy on one chain shows one plan, as before (`previewSections` is empty for it). The preview's top level carries
  no `owed`, so what is owed to the strategy's own chain is read from the strategy's state.
- Not built in phase 2: any transfer between chains (phase 4), the panel's picker.

Phase 3, Relay adapter. **Built, standalone** (`apps/server/src/chains/relay/`, not wired into the engine): the quote and status
client (`client.ts`), the pinned addresses (`contracts.ts`), the checks above (`checks.ts`, `verifyRelayQuote`, refusals carry a
code) and the order-id hash they rest on (`order.ts`); tests against eight real quotes recorded 2026-12-18
(`apps/server/test/fixtures/relay/`, three origin chains, 6 and 18 decimals). Wired in by phase 4: the verified steps are signed through
the existing drivers (EVM: calldata as verified; Solana: `ChainDriver.buildInstructions` over the verified instructions), status is
read and believed only with the destination wallet's measured deposit, refunds are credited back.

- **Client.** With a key, `POST /quote/v3` (header `x-api-key`), one quote per 1.3 s; without one, `POST /quote/v2` keyless, one
  per 20 s. A 429 waits Relay's `Retry-After` or 5, 10, 20 s and retries three times, a call over 20 s is abandoned. The client
  takes a new key (or none) while it runs (`setApiKey`), with the spacing that goes with it, so a key saved in Settings ›
  Connections reaches the adapter and the funder at once. `GET /intents/status/v3?requestId=` needs no key (`submitted` is a status,
  Relay's `"N/A"` reason reads as none). Answers are cut by zod to the fields used.
- **v3 with a key.** A `/quote/v3` answer is parsed on a strict schema of its own (`schema.ts`, `RelayQuoteV3Schema`) and turned into
  the same `RelayQuote` a `/quote/v2` answer parses to, so the checks, the order hash and `bridge-relay.ts` do not know which
  endpoint answered; the request is v2's plus `includeProtocolData` (Relay's input-validation guide has an integrator pass it to
  receive the settlement order). Refused, not guessed: a step id other than `approve` then `deposit` (so `authorize`, `swap`, `send`,
  repeats), a signature step, a deposit that is not open, a step with `items` or any key the schema does not know, a deposit
  address, an app fee or a sponsorship (`fees.app`, `fees.sponsored`, `feeSponsorship`), a fee component it has no name for,
  `warnings`, another `hubType`. A 401 on a keyed call says the key is refused (never the key itself), a 401 without one says a key is
  needed. **Not seen live:** `/quote/v3` needs a key and none was available, so the test fixtures (`test/fixtures/relay-v3/`) are the
  eight recorded v2 quotes mapped by Relay's migration guide, marked derived in their README, and a test requires each to normalise
  to its original and to verify with the same order id and the same verdict. Record real v3 answers once a key exists.
- **The recipient is bound by a hash, not by a field.** The deposit carries the id of Relay's settlement order, and that id is a
  hash of the whole order: recipient, output floor, refunds, the fill contract. `order.ts` recomputes it (viem `hashStruct`, a port
  of `getOrderId` of Relay's settlement SDK, which Relay's input-validation guide prescribes; no new dependency) and the deposit
  has to carry it. It reproduces all eight recorded order ids.
- **The floor is bounded too.** An order guarantees only its `minimumAmount`, 2% under the quote by default. The client asks for
  30 bps; the checks require the quoted output to cost at most `maxFeePct` and the floor to be at most `maxSlippagePct` (0.5%)
  under it. Cost is compared in dollars with the coins' decimals pinned (USDC and USDT are 6 on Ethereum and Solana, **18 on BNB
  Smart Chain, both of them**).
- **Refused by default:** same-chain moves, Router and ApprovalProxy flows (calldata that cannot be read), signature steps,
  orders with fees or destination calls, any fill or refund contract that is not a pinned router, a quote without an order. The
  quote's gas fields and lookup tables are not carried into what is signed.

Pinned (read 2026-12-18; each also has its source in `contracts.ts`):

| What | Address | Source |
|---|---|---|
| Relay Depository, Ethereum and BNB Smart Chain (approval spender, deposit target) | `0x4cd00e387622c35bddb9b4c962c136462338bc31` | `GET https://api.relay.link/chains`, `protocol.v2.depository` (the endpoint Relay's docs name as canonical: docs.relay.link/references/protocol/addresses); 8,628 bytes of code on both chains |
| Routers v3 and v3.2 (the fill and refund contract an order names) | `0xb92fe925dc43a0ecde6c8b1a2709c170ec4fff4f`, `0x0729e2a4716d9f7dd17858d5d504426d228697f7` | `/chains` `contracts`; docs.relay.link/references/api/api_resources/contract-addresses |
| Solana Depository program (`deposit_token`) | `99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2` | `/chains` (chain 792703809) `protocol.v2.depository`; an executable program on-chain, **upgradeable** (BPFLoaderUpgradeable) |
| Solana vault PDA | `7uTT8Xi5RWXzy7h9XL244GRgEycDYDhLjr3ZyNdXi8pZ` | `/chains` `protocol.v2.depositoryVault`; the deposit's vault token account has to be its associated account |

Not pinned: the `relay_depository` config account of the Solana instruction (not in `/chains`; Anchor checks its owner and type),
and Relay's solver address (the order's floor, not the solver, protects the amount).

Found while building, for the owner:

- **`/quote/v2` is being retired.** Relay deprecated it on 2026-11-25, throttles keyless calls since 2026-12-11, cuts its rate in
  stages from 2027-01-09 and shuts it on **2027-02-23**. It still answered keyless on 2026-12-18 (Relay's API-keys page says a key
  has been required since 2026-10-02; the live endpoint did not ask for one). Its successor `/quote/v3` **requires an API key**
  (a free key from the Relay dashboard). The client now asks v3 whenever it has a key and normalises the answer (above); the checks
  did not change, and a v2 quote result still carries Relay's `Sunset` header. Without a key, the "keyless" default of this phase
  ends in February, and Settings warns until there is one: **set the key (Settings › Networks & keys › Relay API key, or `DIVERSIFY_RELAY_API_KEY`) before 2027-01-09.**

Phase 4, the lane funder. **Built** (`engine/lane-funder.ts`, `engine/bridge-relay.ts`, `engine/lane-holds.ts`; schema v20). All
transfers go through Relay (CCTP has no USDC on BNB Smart Chain, and its Solana legs are phase 5).

- **Decide.** Every 30 s, and at once when money was credited (a deposit, a transfer's arrival or its refund), a deposit is proven
  never to have landed or the owner answered a proposal, per strategy with lanes, the funder sums the open credits owed to another lane per (source wallet, coin,
  destination lane, real or simulated). It first asks whether the money is needed yet. A strategy that spends deposits as they come
  (`per_deposit`) needs it now, so the sum goes on to the next step at once. A strategy on an interval doesn't: the destination lane
  can't spend before its next buy, so the money waits where it landed, grows with the next deposits, and goes on once that buy is
  within `LANE_FUNDING_LEAD_MS` (30 minutes) or already due. The next buy is the scheduler's own (`nextRunOf`: the first time of the schedule after the
  lane's last batch, or after the strategy was made if it never bought), and a lane that was never funded is due at once, since the
  money would be spent the moment it arrives. The lead covers what a transfer needs besides Relay's fill (1 to 12 s): the funder's
  tick, the source chain's confirmations (about 2.5 minutes on Ethereum), the monitor seeing the fill, and a few rounds of waiting
  out a quote over the limit (10 minutes each). A `threshold` strategy buys once the lane's pot reaches its minimum batch (the
  larger of the schedule's and the strategy's own, `minBatchOf`, the scheduler's formula): the money is needed when the lane's open
  spendable pot (the scheduler's `potUsd`) plus what would arrive of everything owed to the lane, from every wallet and coin of the
  strategy, reaches it. What would arrive is the owed sum less the most a move may cost (`maxBridgeFeePct`), as for the other
  schedules below: a sum that only just reaches the minimum would land under it, a paid move that buys nothing ($25.00 moved,
  $24.96 arrived, `docs/research/2026-12-24-scenarios.md`, finding 1).
  That sum is read once before any transfer of the pass starts, so the groups of one lane move together, and real money and test
  money are judged apart. A group too small to move within the fee limit justifies no move of the others: when the whole sum is enough,
  it is read again with only the groups that can move now (`movableOwed`), and if those are not enough they wait for the pot (`pot`)
  while the small ones say their size (`size`, with the amount that ends it). The next deposits make up the sum, and everything goes.
  Nothing is started towards a chain whose node doesn't answer, by the monitor's last look at it (`ChainRegistry.down`): the money
  stays where it can still be withdrawn or planned again, and the owed sum says so. A look older than 10 minutes (or three idle
  polls, if that is longer) counts for nothing, so a monitor that stopped holds no money; a transfer already started is not asked
  and finishes. Without the rule on what can move a lane was sent the one coin large enough to move, below what it buys from, with the rest left behind. On any other schedule the lane's own plan is asked with that same sum, the owed part less the most a move may
  cost (`shortOnArrival`, ADR 0016), and again with only what can move: money that would buy nothing on arrival stays where it landed, with the wait code `pot`. Paper does the same; a waiting sum asks nobody for a quote, and the strategy's state says why ("Moves
  shortly before the lane's next buy", "Moves when the lane's pot reaches $X"). Then the
  route model only says whether it is time to ask (below the smallest transfer the limit allows it waits, asking nobody; the next
  deposit changes the sum). Above, it reads a Relay quote of exactly that sum, runs `verifyRelayQuote` on it, and a quote over
  `maxBridgeFeePct` waits (10 minutes, then asks again; the limit is never raised). A quote that can't be read backs off 1, 2,
  4... minutes, up to 30.
- **Debts are netted first** (`engine/lane-netting.ts`, ADR 0028), before any quote and in one transaction. A lane that is owed money
  and owes money keeps its own: between two lanes each keeps what it owed the other, and where a debt passes through a lane
  (Solana owes BNB Smart Chain, which owes Ethereum) the lane in the middle keeps its money and Solana's debt points at Ethereum.
  Every lane ends with the same total, no debt grows and two debts never become three. Nothing moves on a chain and nothing is
  signed, so it runs with the switches for moves off too (the strategy's own must be on, the emergency stop off); it is no approval
  of a first transfer. The same coin first; USDT against USDC at face value only while, for each coin, two sources (the believed pools' price
  and DefiLlama) are at most 15 minutes old and within 0.25% of $1, no source of the last day says otherwise, and the coins are
  within 0.25% of each other; else not at all. A debt is never cut in two, and only chains the baskets still have are netted. Each lane keeps the coin it holds. Real and test money
  apart, in whole millionths of a dollar with the rest still owed. A credit is split in two where the sums meet; one the books find
  by its origin (a refund, a withdrawal's change, a conversion's output, a key's funding) is freed whole or not at all and never
  pointed at another lane.
- **Why it waits** is told in one place (`engine/lane-waits.ts`): `gateOf` reads what can be read again (switches, the strategy's state,
  an open proposal, the schedule, the sum, the caps) and nothing of it is stored; what an attempt found out (a quote over the limit, no
  answer) is kept per group under `lane-waits:<strategy>`, with the sum and the policy it was found under, and stops counting when either
  changes or the money is gone. The funder decides by it and the strategy, preview, deposit split and MCP show it, as `reason` and as
  `wait` (`WaitRecord`: a code, figures, a time). A lane's pot has the same record from its scheduler (`potWait`).
- **Start, in one database transaction:** the gates are read again (`crossChain.enabled`, `autoLanes`, live trading, the emergency
  stop off, an unlocked vault), the caps are summed in SQL (`maxInTransitUsd` over live lane transfers not yet delivered, failed or
  settled; `dailyTransferUsd` over those created since 00:00 UTC, a transfer that failed before it signed anything not counted), the
  quoted credits are checked to be still open and adding up to the amount, they are consumed (`batch_id = lane:<id>`, a count short
  of the list rolls everything back), the operation is inserted (`kind = lane`, `approved_by = policy`, the policy's hash, the lanes'
  hash, its USD value for the caps) and approved. A deposit that lands while the quote is read is another credit and waits for the
  next round.
- **The owner's approval (ADR 0005).** The same transaction also reads the strategy's switch (`strategies.lane_transfers`) and, for a
  live transfer, looks for an approval of the strategy's lanes and policy (`lane_approvals`, keyed by strategy, `lanesHash` = its
  sorted chains, `policyHashOf`). Without one, the transfer is stored as a proposal instead: `PLANNED`, its credits consumed, the
  verified quote in its plan, audited `lanes.proposal` and pinged on Telegram. The funder starts nothing else for a strategy with an
  open proposal, and proposes again 6 hours after the owner said "Not now" (the cancel of a `PLANNED` transfer). The owner approves
  it (`POST /api/crosschain/bridges/:id/approve`, owner session only): the switches, live trading, the strategy, both hashes and the
  stored quote are checked again, and one transaction records the approval and approves the transfer (10-minute start deadline). A
  changed policy or lane set ends the proposal (409); a stale quote records nothing, ends the proposal with nothing sent (409
  `quote_expired`), and the next round proposes afresh. The owner's answer (approved, ended, "Not now") wakes the funder: that round is now. An unanswered proposal ends after 24 hours; open proposals count against
  no cap. A strategy keeps one approval, and a settings change drops those of another policy (no revival). The stepper never makes a
  new signature for a live lane transfer without an approval of the strategy's current lanes and policy, or while the strategy's
  switch is off; the switch is read once more after `sign()` has read the nonce and the gas, right before the key signs. A signed
  transaction a node may hold is always sent again. One never sent is dropped when the strategy's switch goes off or its source wallet is
  disabled (the transfer ends FAILED, its money free; a disabled wallet signs nothing new either): its bytes never leave, so its nonce is simply the next transaction's. Marking it as sent
  and dropping it are one compare-and-set on the stored row (`claimUnsent`), so of two engines on one database only one decides.
- **Carry out** (the bridge stepper, unchanged for CCTP; adapters are found by the id stored in the operation). Before every signature
  `RelayBridgeAdapter` verifies the stored quote again against the operation alone: the chains and coins, the exact amount (also
  held against the sum of the consumed credits), the source wallet as sender and refund address, the destination wallet as recipient,
  both wallets being lanes of the operation's strategy, the pinned depository and programs, an exact approval, the output floor and the
  cost within the limit as it is now. A quote that no longer passes, or is older than 10 minutes, ends the operation before anything
  is signed: FAILED, and its credits are open again in the same write. A deposit proven never to have landed wakes the funder at once (any
  other failure waits for its tick), and a transfer whose deposit is proven never to have landed, up to the second failure in a row, carries `retry` (`pending`, `done`).
  Every other failure, and the third in a row, is an error at once; after two in a row the next transfer waits 1, 2, 4... minutes, up to 30
  (`failurePause`, wait code `provider`). A transfer Relay refunded counts in that row like a failed one (its credit is on its source
  wallet): its money is owed again, and each try pays the origin's fees again. One that arrived ends the row; so does one the owner
  cancelled or settled by hand (its credit's note says so for good: `lane:<id>:owner`), or a switch stopped.
  The approval is followed by the deposit in the step that sees it mined, after the same checks as any signature. The node asked
  next may be a block behind the one that gave the receipt, so the allowance is read first (a node that doesn't show it is asked
  again 2 s later; nothing fails for it), and the deposit is simulated at the approval's block and signed above its nonce
  (`atBlock`, `minNonce`, as the executor does for a swap after its approval).
  A minute after the approval was seen mined a missing allowance is no late node: the transfer ends ("its allowance is gone"),
  nothing deposited, its money owed again.
  **One approval per coin and spender:** an ERC-20 approval is one number per spender, so a second transfer's approval would replace
  the first one's and its deposit would spend it. From an approval's signature until its transfer leaves `SOURCE_SUBMITTED` (the
  deposit is mined, or the transfer ends, at its order's deadline at the latest whatever holds it back) no other operation of the
  same wallet, coin and adapter signs (`approvalHolder`, read from the stored rows). A held transfer signs nothing, so it holds
  nobody; two that both have an approval out are ordered by age. Another coin, a swap or another adapter's spender is not held.
  **One transaction with a nonce per wallet:** a source transaction is signed only when no other bridge operation under way has one
  signed or sent and not mined on that wallet (`nonceHolder`, read from the stored transactions, so a restart sees the same). The
  wallet's turn alone did not give that: the executor's "in flight" knows its own executions, and a node that doesn't hold the first
  transaction reports the same nonce for the second. The waiting transfer says what it waits for and looks again every 3 s; a
  transaction without a nonce (Solana) holds nothing.
  With `retry`
  the panel, Telegram and agent tools say it didn't go through and is tried again, not that it failed. Signed transactions are stored before they are sent and re-sent,
  never re-signed. A transaction (the approval too) that was signed and held back (a switch was off) is not sent for the first time within a minute of its
  order's deadline: when no send was ever tried and the chain shows its nonce unused (or taken by another transaction) the transfer
  ends FAILED instead; one a send was tried for is followed as before. Starting needs the flag and `autoLanes`; finishing needs only live, the emergency stop off and the vault, so turning
  the feature off never strands money.
  Every step that ends, frees or credits a transfer is written only if the row is still the one it was decided on (all but the note,
  the error and the retry times), and FAILED, which opens the credits again, is refused while a signed, sent or mined transaction may
  hold the money. A revert is stored in the write that ends the transfer, so it is never signed a second time.
- **An EVM transaction nobody mines.** Signed with a fee ceiling, it can wait for ever if the network's price stays above it, and it
  holds the wallet's nonce, its money and the deposits that land meanwhile. Nothing replaces it: a replacement is a second signature of
  the same step, which money rule 1 forbids. After 30 minutes the transfer says so, is listed among the stuck operations and names the
  way out: a transaction of the owner's own from that wallet with the same nonce and a higher fee, after which the stored one can never
  land and the transfer ends with its money free. Another transfer of that wallet waits behind it unsigned and ends at its start
  deadline (its quote is stale by then, its money owed again); so that it is not started over and over, the funder starts nothing
  from a wallet whose nonce has been held for more than a minute (`NONCE_HELD_AFTER_MS`), and the strategy's state says why. **Open, the owner's decision:** whether the engine may do that itself.
- **Arrive.** Relay's status says what happened; it is believed when the monitor has recorded the money: a fill on the destination
  wallet (at least the order's floor) is credited there, a refund on the source wallet is credited back as owed to the same lane.
  A payment the monitor stores as held makes the transfers waiting on that wallet due at once (`arrivalSeen`), not at the stepper's
  next look (2 s in the first minute, 15 s after it, 60 s after five). A refund short of what was sent by more than the transfer was
  quoted to cost is credited as it came and told to the owner (`lanes.refund_short`).
  One credit per transfer (`credits.transferred_from` is unique), written in the write that settles it. The order Relay builds also
  names a refund on the destination chain (to the destination wallet, in its coin: every recorded quote has it, so quotes with it are
  not refused); money that lands there is credited as an arrival, without the fill's floor. A payout is never more than the transfer
  could pay (a fill: the quote and 1%; a refund: what was sent) nor, for a refund, less than 90% of it (Relay keeps only the refund's gas;
  the 90% is a guess on the safe side), and one transaction pays one transfer. The payment itself has to be Relay's by our own scan: sent
  by one of its pinned solvers, routers, depository or vault (`RELAY_PAYERS`, from `/chains`, read 2026-12-22) and no earlier than the
  transfer's deposit. Anything else may be the owner's own deposit: it stays held and listed, and the owner says which it is. A solver
  address Relay adds later stops transfers the same way until it is pinned. Status `failure` without a
  refund, a fill below the floor, or a payout above its ceiling, and no fill or refund by the deadline (6 h) stop the transfer for
  the owner (`RECOVERY_REQUIRED`).
- **The owner settles a stopped transfer** (`POST /api/crosschain/bridges/:id/resolve`, owner session only, never a key): `arrived` or
  `refunded` name the held deposit that paid it (its transaction and its amount, which must be the deposit's and within the ceiling),
  credited as the stepper would have; `lost` credits nothing. One transaction ends the transfer (SETTLED) and releases the deposits
  held for it, so a stop never holds a wallet's deposits for ever.
- **Held deposits.** While a live transfer may still pay into a wallet and coin (from its deposit being signed until it is credited,
  and while it waits for the owner), new deposits there are stored `pending` with the note `lane:held` and planned by nobody. The
  deposit of the transaction that paid the transfer is marked ignored (`lane:<id>`), the others are released and planned. The funder's
  tick releases what no transfer holds. A deposit of another coin or on another wallet is not held.
- **A chain that leaves the basket.** An edit that takes a chain's tokens out of every basket of a strategy (a basket edit, or the
  strategy pointed at another basket) frees, in the same transaction, what is owed to that chain's lane: the lane the money landed on
  spends it, and nobody pays to bridge it to a wallet that would wait for tokens that are gone. The funder frees it the same way on
  every pass (a refund that came back after the edit), and never starts a transfer to a chain no basket touches. A transfer already
  under way still lands there: that money is the lane's free money (ADR 0011), counted once, in that lane's pot. Nothing pays to move
  it back; the lane says "No basket of this strategy has tokens on <chain>" with the sum until the owner withdraws it (as a
  strategy's money, ADR 0006) or a basket buys there again. A closing or archived strategy is left out of a basket edit
  altogether (no wallet made, no check of the vault, nothing freed: its pot is released with the close). The lane's wallet stays (it holds its money and history). A released credit keeps its row and its
  `reserved_for_lane` as `released:<chain>`: the guard against crediting a part of a deposit twice is unique on (deposit, strategy,
  lane), and the deposit's own part holds the empty lane.
- **Money in transit is counted.** The credits of a transfer no longer claim its money, so a wallet's free balance (withdrawals,
  transfer requests, manual bridges, fundings: `engine/lane-claims.ts`) subtracts the transfer's amount on the source wallet until its
  deposit is mined, the quoted floor on the destination until it is credited, both while it waits for the owner, and every deposit
  held for a transfer.
- **Closing a strategy** waits for its lane transfers like it does for buys: it stays `settlement_pending` and can't be archived
  until they have landed or been settled; an approved one that signed nothing is cancelled and its credits are released with the pot.
  The funder funds only an active strategy, checked inside the transaction that starts a transfer.
- **Paper.** Credits of a simulated deposit move on paper: the same transaction records the transfer as delivered at once
  (`mode = paper`, nothing signed or sent) and credits the simulated arrival, at Relay's quoted output (the route model when no quote
  could be read); no real balance is touched, no cap is used and no approval is needed. What a real deposit owes another lane never
  moves on paper (ADR 0005): with paper trading on it waits, owed, until live trading is on.
- **Solana deposits.** The priority fee is priced on the limit the transaction names, else on what the runtime gives it (200,000 units
  per instruction that is not a budget one, at most 1,400,000); each budget instruction and the account-opening instruction may
  appear once.
- **Relay key.** Optional until 2027-02-23, slower without it from 2027-01-09: `DIVERSIFY_RELAY_API_KEY` (wins) or Settings › Networks & keys (owner only, masked, applies
  at once), sent only as Relay's header, never logged. It is one entry of the table of service keys (`engine/key-providers.ts`),
  which also checks it: Test sends a small read-only `/quote/v3` request that Relay answers 401 for a bad key, and passes only if the
  engine can read the quote. With the key, quotes
  go to `/quote/v3`; `/quote/v2` still answers without one until it is retired.

The panel shows them: Activity > Transfers lists lane transfers (strategy, chains, coin, amount, state, Paper) beside the owner's bridges,
a strategy's overview its latest ones, a stopped transfer (`RECOVERY_REQUIRED`) offers the owner Resolve (the deposit that paid it is
picked from the wallet's pending deposits), and Settings > Cross-chain shows what the live ones use of the two caps, counted from the
bridge list the way the funder counts them (the server sends no total).

Telegram reports them (`notify/telegram.ts`), every figure read from the transfer's row: a bridge that stopped (`RECOVERY_REQUIRED`,
a lane transfer or the owner's) and a proposal ping, with strategy, chains, coin, amount and why, under "Buy failed or skipped", and
the alert closes itself once the transfer goes on; every live lane transfer is one line on the day's card, on its way, then arrived,
returned or failed, under "Buy confirmed". Paper transfers are left out, and one the owner settled as lost says so, not that it arrived.

Not built: Solana-origin transfers have the transaction builder and its test but no live run yet.

Phase 5, the Solana legs of CCTP (USDC Ethereum ↔ Solana without a solver), and catch-up over the whole basket.

Phase 6, delivery per chain family (**built**, above) and the strategy configurator's last parts; paper mode simulates lane transfers
(an instant fill at the quoted output) so a multi-chain strategy can run on paper end to end before live.

## Risks

| Risk | Bounded by |
|---|---|
| A solver never fills (Relay) | the intent's refund to the source wallet; money in transit is capped (`maxInTransitUsd`) |
| A provider's API returns a harmful transaction | the checks before signing; pinned contracts and programs; exact approvals |
| Circle or Relay is down | transfers wait; local buys go on; nothing is retried blindly |
| A de-peg between USDT and USDC | the price between the coins is in the quote; a quote over the limit waits. Debts in two coins are netted only inside the peg band (ADR 0028): at its edge a lane holds $0.025 less per $10 netted |
| Fees jump (Ethereum gas) | the fresh quote is checked against the limit before every transfer |
| The model is stale | it only decides when to ask for a quote; it never sets an amount or a minimum |

## Sources

Read on 2026-12-17.

- Relay fees: https://docs.relay.link/references/api/api_core_concepts/fees ; quote API: https://docs.relay.link/references/api/get-quote
- deBridge DLN fees: https://docs.debridge.com/dln-details/overview/fees-supported-chains
- Circle CCTP chains and fees: see `docs/CROSS_CHAIN.md` (BNB Smart Chain has no USDC CCTP route, checked live 2026-12-14)
- USDT0 legacy mesh and fees (secondary): https://solanaguides.com/bridge-usdt-to-solana
- Relay, phase 3 (read 2026-12-18): contract addresses https://docs.relay.link/references/api/api_resources/contract-addresses ;
  settlement protocol addresses https://docs.relay.link/references/protocol/addresses ; input validation (the order id)
  https://docs.relay.link/references/api/api_core_concepts/input-validation ; status https://docs.relay.link/references/api/get-intents-status-v3 ;
  `/quote/v2` sunset https://docs.relay.link/references/api/api_guides/migrating-to-quote-v3
- Live, read-only: Relay `/chains`, `/quote/v2` for every pair of the six stablecoins at $10 and $1,000 (no key, a public
  address as user, nothing signed); Jupiter `/swap/v1/quote` USDT → USDC on Solana.
