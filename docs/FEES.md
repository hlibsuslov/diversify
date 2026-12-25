# Network fees: how a buy's cost is counted

One rule for the planner, the executor, previews and MCP (`apps/server/src/engine/fees.ts`), so a buy that is planned is a buy the
executor lets through unless fees rose since.

## What one buy costs

`buyFee = swap + approval + transfers × delivery`, native base units, about 2.1 times through a contract vault.

| Part | Where it comes from |
|---|---|
| swap | `estimateSwapFee(level)`. Solana: a real Jupiter `/swap` build at the level's priority (base fee per signature plus priority), cached 30 s, a stale value for up to 30 min when Jupiter is slow, never a guess; less where the strategy's own swaps paid less, see below. EVM: typical swap gas × the current gas price; more when the quote, or the simulation of the built swap, says the swap uses more. Less never lowers it. |
| approval | EVM only, for a token-paid swap (exact-amount approvals; two while the Uniswap API venue is on: Permit2 and the router). Solana has none. Once per router in a batch, see below. |
| delivery | `estimateDeliveryFee(asset, level)`: one send of the bought token. Solana: exactly the transfer variant `sign()` picks (5,000 lamports, plus the priority price over the transfer's 2,000 or 80,000 compute units); a whole signature also when `DIVERSIFY_SWEEP` then shares one between several sends, because how many is only known when they go. EVM: 21k gas for the coin, 65k for a token. A chain without it counts a swap's (never less). |

`plannedTransfers(destination)`: a forward pays one send; a direct buy whose policy may fall back to forwarding is counted with it;
direct-or-defer never sends; hold never sends.

### On EVM chains: one approval for the buys of a batch, and room for a rising fee (2026-12-24)

The first buy through a router approves what all open buys of the wallet need, so the others pay their swap only. The plan (`legNeeds`)
counts it that way for every token whose router its last quote showed; a token never quoted yet is planned with an approval of its own.
The plan also leaves room for the fee to rise by 25% (`PLAN_FEE_ROOM`) before a buy runs, except where that would cost a leg. The gas of a
route counts for 6 hours and up to 4 typical swaps in a plan. This only makes a plan stricter: the executor holds each buy to `maxFeePct`
itself, and counts an approval exactly when the buy sends one. Not for shared fee budgets and vaults. Numbers and what is left:
[design/evm-small-buys.md](design/evm-small-buys.md).

### On Solana: the limit is held to the transaction that is signed (2026-12-25)

The estimate is read on the SOL to USDC route for a typical 100,000 compute units. The swap Jupiter builds is priced for its own route
and its own limit, up to the level's cap, so the two differ: on 2026-12-24 the estimate was 6,347 lamports where stock swaps paid 5,005
and 5,023, and a long route on a busy market may pay 215,000 at `standard` where the estimate says 7,000.

- **The check before the signature.** A Solana transaction names its whole fee (signatures and compute budget). After the simulation
  and before the key is used, a buy's swap is checked again with that fee in place of the estimate (`Executor.guardBuiltFee`,
  `SimulationResult.exactFee`), with the sends it still plans and what its earlier tries paid, against `maxFeePct` or its share of a
  shared budget. A fill its market maker pays for counts 0. Over the limit, the swap is built once more 15 s later (Jupiter's reading
  swings between two calls); over it again, nothing is signed and the buy goes back to the pot (`fee_limit`).
- **What a refusal teaches.** The fee that refused a buy is kept on it. For an hour the strategy's plans and checks count at least
  that fee and a quarter more, so the same buy is not planned again at once. After the hour the plan is back at the estimate, and one
  build tells whether the route is still that dear.
- **A plan made of fees that were paid.** Once three buys of the strategy confirmed within 6 hours, the plan and the check before a
  build count the dearest swap fee the strategy saw in those 6 hours and a quarter more, where that is below the estimate
  (`plannedSwapFee`, `engine/seen-fees.ts`). One dear swap among them brings the estimate back. The estimate is still asked for every
  time: no estimate, no plan.
- **A fill its market maker pays for costs the wallet no network fee** (a Jupiter order, `SwapQuote.networkFee` 0): both checks count
  the swap at 0, the send that follows and earlier tries still count. Where the caller prices the coin in the output, the order and
  the pinned route are compared by what they leave after fees: the pinned route less its 5,000-lamport signature. Plans still count
  a paid swap for every token.
- The plan is one number for a strategy, not one per token: a basket with one coin on a busy pool is planned at that coin's fee. The
  wallet's SOL budget (account rent, the gas refill) still counts the estimate, which is the higher of the two.

Before, the limit was checked against the estimate only. Bounds of what a buy could pay over its limit then: 27,500 lamports at
economy, 265,000 at standard, 1,265,000 at fast. Measurements and the design: [design/solana-cheaper-buys.md](design/solana-cheaper-buys.md).

What a batch really paid is in its trace (`fees`: approvals, failed tries, the gas refill and forwards included, against what was bought), once
its buys confirmed; nothing is shown while a fee that was paid has no known value.

Not fees, and kept apart:

- **Account deposits** (Solana token-account rent): refundable, paid in SOL, sized against the wallet's coin and the trade's USD caps
  (`accountSetupCost`, `rentNative`). Always asked of the node: 754,475 lamports for a 165-byte account on 2026-12-24 (2,039,280 until
  2026-09-03). A strategy that sends what it buys on is planned with two deposits a new token, its wallet's account and the
  recipient's: the legs that fit the wallet's coin and the gas refill count both. Beyond its fee a swap may take the rent of two accounts and 100,000 lamports, no more (`spendProof`). Rent paid for a recipient's account belongs to that account's owner: it is not promised back.
- **Price impact, spread, slippage**: in the quote's `amountOut` and checked by `maxPriceImpactBps` and the route's minimum; never added
  to the fee again.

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
