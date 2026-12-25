# Network fees: how a buy's cost is counted

One rule for the planner, the executor, previews and MCP (`apps/server/src/engine/fees.ts`), so a buy that is planned is a buy the
executor lets through unless fees rose since.

## What one buy costs

`buyFee = swap + approval + transfers × delivery`, native base units, about 2.1 times through a contract vault.

| Part | Where it comes from |
|---|---|
| swap | `estimateSwapFee(level)`. Solana: a real Jupiter `/swap` build at the level's priority (base fee per signature plus priority), cached 30 s, a stale value for up to 30 min when Jupiter is slow, never a guess. EVM: typical swap gas × the current gas price; more when the quote, or the simulation of the built swap, says the swap uses more. Less never lowers it. |
| approval | EVM only, for a token-paid swap (exact-amount approvals; two while the Uniswap API venue is on: Permit2 and the router). Solana has none. Once per router in a batch, see below. |
| delivery | `estimateDeliveryFee(asset, level)`: one send of the bought token. Solana: exactly the transfer variant `sign()` picks (5,000 lamports, plus the priority price over the transfer's 2,000 or 80,000 compute units). EVM: 21k gas for the coin, 65k for a token. A chain without it counts a swap's (never less). |

On Ethereum and BNB Smart Chain a buy through KyberSwap pays the recipient of a direct delivery itself (2026-12-25,
[DIRECT_DELIVERY.md](DIRECT_DELIVERY.md)): no send follows, 65k of about 215k gas and one of two transactions less.

`plannedTransfers(destination)`: a forward pays one send; a direct buy whose policy may fall back to forwarding is counted with it;
direct-or-defer never sends; hold never sends.

### On EVM chains: one approval for the buys of a batch, and room for a rising fee (2026-12-24)

The first buy through a router approves what all open buys of the wallet need, so the others pay their swap only. The plan (`legNeeds`)
counts it that way for every token whose router its last quote showed; a token never quoted yet is planned with an approval of its own.
The plan also leaves room for the fee to rise by 25% (`PLAN_FEE_ROOM`) before a buy runs, except where that would cost a leg. The gas of a
route counts for 6 hours and up to 4 typical swaps in a plan. This only makes a plan stricter: the executor holds each buy to `maxFeePct`
itself, and counts an approval exactly when the buy sends one. Not for shared fee budgets and vaults. Numbers and what is left:
[design/evm-small-buys.md](design/evm-small-buys.md).

What a batch really paid is in its trace (`fees`: approvals, failed tries, the gas refill and forwards included, against what was bought), once
its buys confirmed; nothing is shown while a fee that was paid has no known value.

### The coin a batch pays its fees with (2026-12-25)

A buy starts only while the wallet holds a quarter of its gas reserve (`executor.clampToBalance`), and on Ethereum a transaction must
find 1.2 times its gas at twice the base fee plus the tip when it is signed, about 2.4 times what it pays (`ChainDriver.signingRoom`).
So a batch counts its coin before it plans (`scheduler.coinFor`, `fitCoin`, `fee-coin.ts`):

- **The refill** (a swap of part of the batch's largest coin, `gasTopUp`) is planned when the wallet is below its reserve, as before, and
  now also when it holds less than `reserve / 4 + the fees of the batch's buys + the signing room`: then only for that difference. Its
  limits are unchanged and never raised: at most `reserve × refillMultiple`, at most 15% of that coin, its own fee inside the batch's
  fee limit, never for a batch that buys nothing. It is sized again when fewer legs fit than it was asked for.
- **No more legs than the coin pays for.** Where the refill is capped, off, or not affordable, the batch buys the legs the coin (with
  the refill) pays for; the others stay owed or kept like any leg over the fee budget. Nothing is refused half way, the strategy is
  not paused and the owner is not told to send coin. A wallet below the floor for a buy that cannot refill itself is still told so.
- **Shared wallets.** Refills planned and not yet over count as coin coming, and the fees of buys not yet over as coin spent
  (`coinInFlight`), so two strategies on one wallet never both plan the same refill.
- When one buy cannot be signed with what the refill's ceiling allows (a base fee above about 4 gwei at the default reserve of
  0.0005 ETH and a ceiling of 3 reserves), the pot waits and says how much coin a buy must find. The reserve is the owner's setting.

Before: a wallet at its reserve got no refill, and a batch of 20 to 50 legs ran dry (in the test, 16 of 20 bought, 4 refused, a
10-minute pause and a warning to send coin). Numbers: [design/evm-cheaper-buys.md](design/evm-cheaper-buys.md), D1 and D2.

Not fees, and kept apart:

- **Account deposits** (Solana token-account rent): refundable, paid in SOL, sized against the wallet's coin and the trade's USD caps
  (`accountSetupCost`, `rentNative`). Rent paid for a recipient's account belongs to that account's owner: it is not promised back.
- **Price impact, spread, slippage**: in the quote's `amountOut` and checked by `maxPriceImpactBps` and the route's minimum; never added
  to the fee again.

### When Ethereum's fee is high: an advice, not a wait (2026-12-25)

The engine keeps the base fee of Ethereum that its driver read last, one sample per 10 minutes, 7 days of them at most (1008;
`engine/gas-history.ts`, setting `gasHistory:ethereum`). No request is made for it: a stretch in which nothing asked the driver
for a fee has no samples. With a day of samples or more, readiness (`gasAdvice`, and the agent tool's `gas_advice` line) says when
the fee is in the dearest quarter of its last 7 days, with the fee now and the median, and, when the samples show that 13:00 to
18:00 UTC was at least 1.5 times as dear as the other hours, suggests a calendar schedule with run times outside them. Measured:
median 0.24 gwei in those hours against 0.08 in the others over 7 days (block headers to 2026-12-24,
`test/fixtures/gas/ethereum-base-fee-2026-12-24.json`). No batch waits for a fee: that is the owner's decision
([design/evm-cheaper-buys.md](design/evm-cheaper-buys.md), 4.4 step 3).

## Fee limit: per buy or per batch

`maxFeePct` with `feePolicy`:

- `individual` (default; every strategy saved before it): each buy pays at most `maxFeePct` of itself.
- `portfolio`: the buys made now pay at most `maxFeePct` of what they spend, together, shared out equally (each buy carries its share,
  `params.feeAllowanceUsd`, and the executor holds it to it). One buy may pay up to `maxLegFeePct` of itself (three times `maxFeePct` when
  null), so a tiny buy can't take the batch's budget.
- `hybrid`: `portfolio` with the per-buy cap the owner sets.

Money kept for a token (held legs) pays for no other buy: counting it would let fees over time exceed the limit. So with **equal
weights a shared budget buys nothing more** than `individual` (every buy costs the same share of itself); it helps baskets with
small weights. The engine never raises a limit on its own: `executionMode` adaptive/economy wait and accumulate within it;
with `maxAssetsPerBuy` "auto" the money buys fewer tokens at a time instead (ADR 0016).

## The minimum deposit

`GET /api/strategies/:id/readiness` → `basketMinimum`: the batch (the lightest weight's smallest buy over that weight; with a shared
budget also every buy's fee within the limit) and the deposit (the batch over the strategy's share of a deposit) that buy the whole
basket at today's fee. A guide: routes, liquidity and account deposits can still hold a token back.

Example, Solana at economy (swap ~$0.000864, token send ~$0.000288), 20 equal weights, 1%:

| Destination | Cost of one buy | $2 deposit ($0.10 a token) | Minimum for all 20 |
|---|---|---|---|
| hold on the strategy wallet | $0.000864 (0.86%) | all 20 bought | $1.73 |
| forward to a HOLD wallet | $0.001152 (1.15%) | waits in the pot | $2.30 |

## When a swap fails in simulation

`chains/solana/program-error.ts` reads the innermost failing program from the simulation's logs (Jupiter's `simulationError` names
none, and Solana reports an inner call's code at the outer instruction). Jupiter's documented errors are named (6001 slippage, 6014 and
6025 token account, 6017, 6024 funds, 6008); a venue's error inside the route is a route failure; nothing undocumented is guessed.
Slippage, route and unknown failures retry with a fresh quote, then without the venues that failed (slippage is never raised, ADR 0008); once their time is up an automatic
buy sets its token aside with a growing wait (its money kept for it), instead of failing and pausing the whole strategy.
