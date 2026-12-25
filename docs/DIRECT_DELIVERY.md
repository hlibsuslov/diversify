# Direct delivery: paying the destination in the swap

A strategy can send what it buys to a saved address (a cold wallet, say). The original way costs two transactions per
buy: the swap pays the strategy wallet (A), then a second transaction forwards the tokens to the destination (B).
Direct delivery lets the swap itself pay B where that can be proven safe, so the second transaction, its fee and the
wait for it disappear. A still spends the input and signs; B only receives and needs no key, connection or signature.

Nothing here enables live trading, deploys a contract or touches real funds. Everything below that is marked
"needs a connected network" was not exercised against a public chain.

## What the owner does, once

1. Put B in the address book (unchanged: needs the master password).
2. In the strategy, under *Bought assets* choose *Send to saved address*, pick B and pick how it gets there. This is
   the only decision. Later buys follow it and never ask again.

| Choice (`destination.delivery`) | A buy whose route can pay B directly | A buy whose route can't |
|---|---|---|
| `direct_or_defer` (only for baskets whose every route can pay directly; Solana xStocks, for example, can't: they carry a transfer hook and a permanent delegate, so such a strategy would never buy them) | the swap pays B | the money goes back to the pot with the reason, nothing is signed, the strategy pauses 30 minutes and tries again |
| `direct_or_forward` (default for new strategies) | the swap pays B | buys to A and forwards afterwards, if the fee limit (below) still holds |
| `forward` (what every stored strategy has) | buys to A, forwards (the original behaviour, unchanged) | the same |

A saved strategy keeps `forward` until the owner edits it; the editor shows a one-time note explaining the cheaper way.
Saving applies from the next batch; buys already planned keep the recipient and policy they were planned with.
Hold, no destination, gas top-ups, a stablecoin pot that is left as it is, and plain withdrawals keep their meaning.

## What decides the delivery of one buy (`engine/delivery.ts`, `chooseDelivery`)

The recipient `to_address` and the policy `params.delivery` are copied from the strategy when the batch is planned
and never looked up again, not even as "the last address".

| Case | Delivery |
|---|---|
| no destination (hold), gas top-up, anything that is not a buy | `none` |
| destination = the strategy wallet (A = B, any letter case) | `none`, no self-transfer |
| contract vault wallet (DiversifyVault), any policy | `forward`: the vault can only pay out through its own route; its ABI and checks are untouched |
| policy `forward`, or a row planned before policies existed | `forward` |
| policy `direct_*` | `direct`, then the fallback column above if the driver throws `DirectUnsupportedError` |
| manual buy with `to` (owner session only, address book only) | `direct`; policy `direct_or_defer` (the buy is refused) unless the request says `direct_or_forward` |

`executions.delivery` stores the mode that was used (`direct | forward | none`), written together with the quote
before anything is signed. `NULL` means a row from before this existed: forward if `to_address` is set, nothing
otherwise. The signed transaction records the mode and recipient too (`txs[].delivery`, `txs[].recipient`), so a
transaction that turns up after a restart or a replacement is read by what it was signed as, and its output is
measured where it was paid.

## Support matrix

| Wallet / network | Input | Output | Route | Direct? | How B is paid, how delivery is proven |
|---|---|---|---|---|---|
| EOA, Ethereum / BNB Chain | ERC-20 | ERC-20 | Uniswap V2, PancakeSwap V2 | yes | `swapExactTokensForTokensSupportingFeeOnTransferTokens(…, to = B)`: the router compares B's own balance gain with `minOut`, so the net amount (after any transfer fee) is enforced at B |
| | native | ERC-20 | V2 | yes | `swapExactETHForTokensSupportingFeeOnTransferTokens(…, to = B)`, value = amountIn |
| | ERC-20 | native | V2 | yes | `swapExactTokensForETHSupportingFeeOnTransferTokens(…, to = B)`; B receives the coin from the router |
| | any | any, multi-hop | V2 | yes | same calls with a longer path; only the last hop pays B |
| | ERC-20 / native | ERC-20 | Uniswap V3 (SwapRouter02), PancakeSwap V3 | **only for tokens that can't change their transfer rules** | `exactInput` with `recipient = B`. V3 checks what the pool paid, not what arrives, so a fee-on-transfer token would deliver less unnoticed. Allowed: the wrapped coin, the configured stablecoins, and tokens with code, no upgradeable-proxy slot and no active `owner()`. Anything else throws `DirectUnsupportedError`; unless the owner pinned a DEX, the engine then quotes the buy again through the chain's V2 routers (which check B's own gain) and uses that route if it passes the same guards (price impact, minimum liquidity, `minOut`), and only if there is none applies the policy. The preview shows a leg that cannot be paid directly as "waiting" (or "bought, then sent on") with the reason |
| | ERC-20 | native | V3 | yes | `multicall[exactInput(recipient = router), unwrapWETH9(minOut, B)]` (SwapRouter02 uses the `address(2)` sentinel); `minOut` is enforced twice |
| | any | any, multi-hop | V3 | same rule as above | encoded path, only the final recipient changes |
| | ERC-20 / native | ERC-20 | KyberSwap (the venue, when the owner turned it on) | yes, since 2026-12-25 | `/route/build` is asked with `recipient = B` (the quote request names it, `SwapQuoteRequest.recipient`); the pinned router's `swap` compares the balance of `dstReceiver` with `minReturnAmount`, so the net amount is enforced at B as on V2. The guard decodes `dstReceiver` and requires exactly B; everything else it checked stays checked (`kyber-guard.ts`). A build that names the wallet or anyone else is not used, and the buy takes the on-chain routes |
| | any | native | KyberSwap | no | the coin's arrival at B is not read from a KyberSwap receipt; the venue is not offered and the on-chain routes above deliver it |
| | any | any | Uniswap Trading API (the venue) | no | not offered for a direct delivery: whether its `/quote` takes another recipient was not verified |
| Token input (any route above) | ERC-20 | | | unchanged | the approval stays the wallet's own (spender = router, exact amount, USDT-style reset first when needed); it is a separate fee line, not part of the swap |
| Contract vault (DiversifyVault) | any | any | V3 through the vault | no, stays `forward` | the vault's swap needs the output in its own balance (TWAP, `minOut`). A variant with an on-chain allowlisted recipient and a net-balance check would need a new contract version, an audit and a migration; it is described here and not built |
| Simulator (`mock`) | any | any | in-memory pool | yes | outputs are credited to the recipient and show up as transfers in the recipient's scan, like on a real chain |
| Solana, SPL token | | | Jupiter | see the Solana section | |
| Solana, native SOL | | | Jupiter | see the Solana section | |

Before signing, in this order, nothing is signed if any step fails:

1. the recipient is in the address book (checked when the buy is prepared **and** again right before `driver.sign`,
   after the last simulation, for the swap and for the transaction that opens the recipient's token account; a revoked
   address defers an automatic buy to the pot and fails a manual one);
2. the driver states who the swap pays (`PreparedTx.recipient`) and it equals the chosen recipient (or the wallet). A
   direct swap that states nobody is refused, never taken as "fine";
3. the driver's own checks: network, configured router, quote age, amounts, `minOut > 0`, deadline, fee-on-transfer rule;
4. the simulation's output is not below `minOut`; strategy USD limits, price impact, fee guard and the emergency stop
   still apply. A signed transaction is never re-routed: after a restart it is re-sent as it was, whatever the book says now.

For a KyberSwap swap the recipient is read three times from the bytes themselves, never from what the API says about them: when the
quote is taken, when the swap is built for the buy (`PreparedTx.recipient` is the decoded `dstReceiver`, which step 2 compares with the
address chosen from the address book), and inside `driver.sign` on the payload that is signed (`assertKyberPays`). A quote built for
the wallet is never turned towards a recipient (`DirectUnsupportedError`, the owner's policy applies), one built for a recipient is
never signed for the wallet, and a buy that falls back to forwarding asks for its quote again without the recipient.

Proof of delivery: for a direct buy the receipt is read at B (ERC-20: the `Transfer` logs to B; native: the lower of the
wrapped-coin `Withdrawal` event and B's balance change). If that can't be read, `actual_out` holds the guaranteed
minimum and `params.outMeasured = false`; the panel, Telegram and the MCP then say "at least", never "received". A
measured amount below the guaranteed minimum (a token that charges a fee on the way) is logged as a warning.

## Operations and who pays

| | Original (`forward`) | Direct |
|---|---|---|
| Approval (token input, first time) | A pays | A pays |
| Swap | A signs and pays | A signs and pays |
| Second transaction (transfer to B) | A signs and pays | none |
| Signatures per buy | 2 (+ approval) | 1 (+ approval) |
| Recipient's account (Solana: token account) | A pays rent for A's account and for B's | rent is a deposit on B's account, shown apart from fees |
| Output at B | tokens after the transfer | tokens after the swap, measured at B |

`Execution.feeNative` is the sum of network fees; `approveFeeNative` is the part that paid approvals; `rentNative` is a
deposit locked in an account opened for B (a preparation transaction with `requoteAfter`): it stays on that account,
and is shown separately. A preparation transaction sends the buy back to quoting once it lands (at most twice), so the
swap is built against the state that exists then.

## Fee limit over the whole operation

`feeGuard` runs before building (swap fee), and again with the forward's fee when a direct route fell back to forwarding
(a transfer is counted at most as a swap). Above twice the strategy's `maxFeePct` of the buy the money goes back to the
pot unsigned. Rent is a deposit, not a fee, so it is **not** part of that share: a $15 Solana buy whose recipient needs
a $0.40 account is not deferred for it.

Rent is still money the operation spends, so while one buy is sized its own rent is counted, for automatic and manual buys
alike: input plus rent stays within the max trade and what is left of the daily cap, own and global. The day's total itself is
money spent on buys and gas top-ups (`usd_value`; the panel says "the most this strategy buys in one day"): rent an earlier buy
paid is not in it, so a day at its cap can lock up the rent of the accounts it opened on top. A preparation
transaction is only signed if its rent fits (otherwise an automatic buy goes back to the pot and a manual one is
refused, unsigned); once the account exists the buy is quoted again with the rent already paid taken out of what the
limits still allow, so a trade clipped at a limit shrinks by the rent. An unavailable price makes a limited trade wait,
it never waves it through. The preview shows that a direct plan on Solana may add one preparation transaction per bought
token when the recipient has no token account for it yet (`setupTransactions`; the plan can't tell which without reading the chain).

## Comparing the two ways fairly

Compare only at the same input, time and conditions, and count the same things on both sides: what reaches B after
every deduction, the number of signatures/transactions, swap fee, network fee (base + priority), approval, account
creation and rent. Rent is a deposit, not a cost. Do not call the difference of two quotes a saving: the pools,
routes and prices differ. On one quote the forward path adds exactly one transaction and its fee (at most about one
swap's fee), the direct path adds none; the preview shows both numbers for the strategy's next batch.

## Monitoring the destination

If B is also a watched deposit wallet, the output of our own buy or forward arriving there is stored as an **ignored**
deposit ("Delivered by your own buy; not a deposit") and plans nothing, so a direct delivery never starts a chain of
buys. The match is by transaction hash (the execution's latest hash is indexed; earlier ones are found in its `txs`).
A genuine third-party deposit to B is unchanged.

## Who may change it (agents)

Only the owner session can: set or change a strategy's destination address or delivery policy (also by editing an
enabled strategy; an API key may create a strategy only on `hold` and may edit other fields only with the destination
sent back unchanged), move a strategy that has a forward destination to another wallet (the buys would be paid for, and sent, from there), and buy with `to`. An API key of any scope is refused by the server (`403 owner_required`); the
enable/disable call rejects a body that carries anything else. MCP tools gained no rights; `update_strategy` re-sends
the current destination, so an agent's edit of other fields still works.

## Networks and what each dependency does

| Needed | For | If it is off or unreachable |
|---|---|---|
| RPC of the chain | state, simulation, sending, receipts | nothing is signed or sent; signed transactions wait and are re-sent; status is recovered by hash |
| A quote source: on-chain quoters (EVM), a hosted or local aggregator (Solana/Jupiter) | the route and `minOut` | the buy fails and retries with back-off; no route is invented. A local RPC alone does not replace the aggregator |
| USD prices (DexScreener, token lists, CoinGecko) | USD limits, fee guard, reporting | a trade with USD limits waits ("USD price unavailable"); without limits it can still run; no check is skipped silently |
| Token lists, ranks, stock lists | token search, risk badges | nothing is bought differently; lists stay as last stored |
| Explorers | links in the panel and Telegram | links are missing, nothing else |
| Telegram, MCP, web panel | notifications, agents, UI | optional; none of them can change a destination without the owner |

On an isolated network switch the three data-source toggles off in settings and use only the simulator (or a local
chain). `test/offline-delivery.test.ts` runs deposit, batch and direct buys, with the monitor, executor and scheduler
loops started, while `fetch`, `WebSocket`, DNS and socket connects throw: no outbound call is made. Paper mode is not a
guarantee of no outbound traffic; the engine still reads chain state and quotes.

## Verified here, and what still needs a connected environment

Verified locally (simulator and decoded calldata, no public network): the whole engine path (plan, prepare, sign,
broadcast, confirm, restart, measure at B, no forward child, unique forward guard), every EVM router form's decoded
destination, amounts, deadline, router and approval, the V3 transfer-rule refusal, the policies and their fallbacks
(including on retry), the pre-sign recipient re-check, the declared-recipient check, requote after a preparation tx,
legacy rows and pending forwards, the monitor ignoring our own deliveries, and the owner-only rules.

KyberSwap to a recipient was checked against the live API on 2026-12-25 (read-only, public addresses of others): on BNB Smart Chain
and Ethereum, a stablecoin to a liquid token and to a stock token, $10 and $100, each built once for the sender and once for another
recipient (`test/fixtures/kyber/recipient/`, 8 pairs). The guard accepts all 16 as they came, for exactly the address asked for; the
router and executor are the pinned ones; the two builds of a pair differ in `dstReceiver`, in that address inside the executor's data,
and in the build's own signature, deadline and client note. Simulated with `eth_simulateV1` (balance and allowance by state override),
7 pairs: the output arrived at the recipient and none at the sender; the router reverted with "Return amount is not enough" when
`minReturnAmount` was doubled, and when `dstReceiver` named the sender while the executor still paid the recipient, so the minimum is
measured at `dstReceiver`. The eighth (a prop AMM's quote, three minutes old) reverted for the sender's build and the recipient's alike.
Seen on the way: the API refuses some senders ("wallets invalid", an exchange's hot wallet on Ethereum), as any failed build the buy
then takes the on-chain routes.

Needs a connected environment: real Uniswap/PancakeSwap routers on a public chain or fork (the calldata is decoded, not
executed against a router here), measured amounts from real receipts, the behaviour of real fee-on-transfer tokens,
Jupiter and the Solana rows, and live trading in general (which is off and was not enabled).

## Solana

See the Solana section (written with the Solana driver).

## Tests

`apps/server/test/direct-delivery.test.ts` (engine, API, monitor), `apps/server/test/evm/direct.test.ts` (calldata per
router form, V3 rule, measuring at B), `apps/server/test/offline-delivery.test.ts` (no network, price guards),
`apps/mcp/test/delivery.test.ts`, plus additions to `db-performance.test.ts` (migration v8) and the Telegram format test.

## Solana, in detail

Code: `apps/server/src/chains/solana/` (`driver.ts`, `direct.ts`, `swap-guard.ts`, `jupiter.ts`). The engine sees only the
driver contract: `buildSwap(quote, A, B)` with B different from A means direct delivery.

### What happens for one buy to B

1. The mint's token program is the owner of the mint account, read from **our RPC** (SPL Token or Token-2022).
   Token-2022 mints may carry only metadata/group pointers, token metadata/group, a mint-close authority and a default
   account state of `initialized`. A transfer fee, transfer hook, non-transferable, confidential transfer, permanent
   delegate, pausable, interest-bearing or scaled amounts, a frozen default state, or any extension not listed, throws
   `DirectUnsupportedError`; so do native SOL and wSOL as the output.
2. B's canonical account is `ATA(B, mint, program)`. It is read from our RPC: owner program, mint, owner field, state,
   account extensions (only `immutableOwner` is accepted).
   - valid and initialized: Jupiter is asked for the swap with `destinationTokenAccount = that account`;
   - nothing there (or only lamports sent to the address): `buildSwap` returns **one** transaction, ours, that creates
     the account (`createAssociatedTokenAccountIdempotent`, payer A, owner B), with `requoteAfter: true` and
     `costs.rentNative` = the RPC's `getMinimumBalanceForRentExemption` for the account's size (165 bytes; 170 for a
     Token-2022 associated account: base + account-type byte + the `ImmutableOwner` header). The engine confirms it,
     reads the account again and quotes again; a restart, a retry or someone else creating the account first is
     harmless because the instruction is idempotent;
   - exists but is not exactly that account (another owner, mint, token program, frozen, unreadable): `DirectUnsupportedError`.
3. The swap Jupiter returns is **untrusted**. `assertSafeSwap` decodes it before anything else (see below), `simulate`
   proves its effect, and `sign` checks the very message it signs against the intent stored in the payload.
4. After the swap lands, `getTxStatus(signed, {owner: B, asset})` reports what B's account gained, or `null`.

`PreparedTx.recipient` is set on every swap (B, or A for an ordinary buy) so the engine can compare it with what it chose.

### What was observed on the live API (2026-12-10, `api.jup.ag/swap/v1`, keyless, throwaway keys, nothing signed)

With `destinationTokenAccount` set Jupiter answers with:

| Case | Instruction | Accounts that matter |
|---|---|---|
| SPL output | `route` (`e5 17 cb 97 7a e3 ad 2a`) | `[1]` authority = A, `[2]` source = A's input account, `[3]` A's **own** associated account for the output mint, `[4]` the destination = B's account, `[6]` platform fee = the program id (absent). Before it, an idempotent creation of A's own output account. The mint and token program are behind a lookup table. |
| SOL input | the same, wrapped by create wSOL account, `SystemProgram.transfer`, `SyncNative` and closed by `CloseAccount` to A | source = A's wSOL account |
| Token-2022 output | `sharedAccountsRoute` (`c1 20 9b 33 41 d6 9c 81`) | `[2]` authority = A, `[3]` source, `[6]` destination = B's account, `[9]` platform fee absent; mints behind a lookup table |

Three consequences. A's own account for the output mint is opened (rent, paid by A, kept by A, refundable by closing
it) exactly as in the original flow, where the swap pays A first, so this is not a new cost of direct delivery. The
output passes through that account on its way to B; the simulation therefore checks that A's balance of the output
mint never falls (dust staying behind is accepted). Fixtures of these three answers are in
`test/solana/fixtures/jupiter-direct.json` and `direct-live-shapes.test.ts` runs the guard on them.

### Checks before signing (`swap-guard.ts`)

Everything of the original guard stays (fee payer A, programs allowlist, no transfer/approve/authority change/close to
anyone else, no foreign system transfer, priority cap). For a direct swap it adds, against an intent
`{A, B, input and output mint, token programs, amountIn, minOut, B's account, priority cap}`:

- exactly one signature, A, who is also the fee payer;
- exactly one Jupiter instruction, identified by its Anchor discriminator: `route` or `sharedAccountsRoute`. Exact-out,
  token-ledger and any other discriminator are `unsupported`;
- authority = A; source = A's associated account for the input mint (under the input mint's real token program);
  destination = B's canonical account; the user destination is A's own output account or B's; platform fee account is
  the program id; every one of them a **static** key. A destination behind an address lookup table is `unsupported`
  (resolving tables through the RPC was not built, so it is not claimed). Mints and the token program may sit behind a
  table (they do on the live API): they are compared when static, and otherwise left to the simulation;
- `inAmount` = amountIn, platform fee 0 bps, slippage ≤ 100%, enforced minimum (`quotedOut × (1 − slippage)`) ≥ minOut
  (one unit of slack: Jupiter rounds its own quoted figure up);
- accounts the swap may open: A's own wSOL account (SOL input) and A's own account for the output mint, nothing else;
  never B's, which only our own transaction creates; a system transfer only into A's wSOL account and not above
  amountIn; `SyncNative` and `CloseAccount` only on that wSOL account, closing to A;
- compute budget: only limit, price, heap, loaded-data limit.

`unsupported` becomes `DirectUnsupportedError` (the owner's fallback policy applies); `unsafe` (a destination that is not
B's, an extra signer, a fee, more input, a lower minimum, a priority fee over the cap) is a plain error: the buy is
refused and nothing is signed, because the aggregator contradicted what was asked.

The arguments are parsed **forward**, the way Anchor reads them: discriminator, `id` (`sharedAccountsRoute` only), the route
plan (a u32 count, then per step a `Swap` variant with its payload, `percent`, `input_index`, `output_index`), then `in_amount`
u64, `quoted_out_amount` u64, `slippage_bps` u16, `platform_fee_bps` u8, and the data has to end exactly there. Anchor ignores
bytes after the last argument, so a reader that took the arguments from the end could be shown a copy of the approved
ones while the program honoured different ones in front. The payload size of each `Swap` variant comes from the program's
on-chain IDL (229 variants when it was read, December 2026; the recorded live responses use variants in it). A variant outside that table, or one whose
payload has no fixed size here (candidate lists, RFQ bytes), cannot be walked, so what follows it cannot be located: that is
`unsupported` and the owner's policy applies. Extending the table from a newer IDL is the way to support a new DEX.
The simulation below, run on the same bytes, remains the second line (tests: "the arguments are parsed the way the program
reads them", "a route whose real arguments differ from the approved ones").

### Proof by simulation (`simulate`, `direct.ts: proveDirectDelivery`)

`simulateTransaction` runs on the exact message, with `accounts = [A's input account, A, B's account, A's own output
account]`, and the same four accounts are read just before. Required: the simulation succeeds; B's account is an
initialized account of the right mint, owner and program before and after, and gained at least `minOut` (measured from
the higher of our read and the simulation's own starting balance, so a deposit that arrived in between does not pass as
swap output); A's input account lost at most `amountIn` and kept owner and authorities; the SOL held by A, its wSOL
account and its output account fell by at most the message's fee (plus the input for a SOL swap); no other token
balance of A changed, and none of its output-mint balance was taken. `simulate` returns `ok: false` with the reason for
a refusal. If the RPC cannot supply the account states or token balances the call **throws**, so the engine retries
and nothing is signed. `amountOut` is the gain at B, not at A.

### Measuring what landed (`getTxStatus`)

For a confirmed transaction read after any restart: B's token balances in the transaction's own pre/post balances, found
by account index and mint; the amount is the net change of that one account. It is `null`, not a guess, when the
balances are missing, when more than one of B's accounts of the mint changed, when the account is named by anything but
the single Jupiter instruction of the signed message, or when it did not gain. The fee belongs to A and is never part of
B's amount. The account-creation transaction reports `null`.

### Cost example (illustrative; not a quote)

Fixture values, not market data: rent from the default formula `(128 + size) × 3480 × 2` lamports (the code never uses
it; it asks the RPC), 5,000 lamports per signature, a swap priority fee of 200 (1,000 µ-lamports × 200,000 CU), and the
priced-like-a-transfer transaction (creation or forward) at the standard level: 10,000 µ-lamports × 80,000 CU = 800.
SPL token, 10 USDC in, same quote on both sides.

| Lamports | Forward, B has the account | **Direct, B has the account** | Forward, B has no account | **Direct, B has no account** |
|---|---|---|---|---|
| Transactions / signatures | 2 / 2 | **1 / 1** | 2 / 2 | **2 / 2** |
| Swap (5,000 + 200) | 5,200 | 5,200 | 5,200 | 5,200 |
| Second transaction (5,000 + 800) | 5,800 (transfer) | 0 | 5,800 (account + transfer) | 5,800 (account creation) |
| **Network fees** | 11,000 | **5,200** | 11,000 | **11,000** |
| Rent deposit on B's account (165 bytes) | 0 | 0 | 2,039,280 | 2,039,280 |
| Rent on A's own output account, if A has none yet (kept by A, refundable) | 2,039,280 | 2,039,280 | 2,039,280 | 2,039,280 |

The deposit rows are the rent of before 2026-09-03. Read on 2026-12-24 (`getMinimumBalanceForRentExemption`, api.mainnet-beta.solana.com):
754,475 lamports for 165 bytes, 767,350 for 170, 790,525 for 179.
A Token-2022 account for B is 170 bytes: 2,074,080 then. On mainnet the rent per byte was lowered: on 2026-12-10 the
rent sysvar read 2,575 lamports per byte, so a 165-byte token account cost 754,475 lamports and an empty system account
329,600. The fee lines above do not change; only the deposit rows shrink. The engine always asks the RPC
(`getMinimumBalanceForRentExemption`) for the size it is about to create. Direct delivery removes the second transaction only when B's account
exists; when it has to be created the number of transactions and the fees are the same and what changes is that the
swap itself pays B. Rent is a deposit, not a fee. A SOL input moves `amountIn` through A's wSOL account, which the swap
closes again.

### Not supported, and what happens

| Case | Result |
|---|---|
| native SOL or wSOL output to B | `DirectUnsupportedError` ("native SOL delivery unverified"): Jupiter's `nativeDestinationAccount` needs `instructionVersion=V2`, which the v1 reference does not document |
| Token-2022 transfer fee, hook, non-transferable, confidential, permanent delegate, frozen default, pausable, unknown extension | `DirectUnsupportedError` |
| B's account exists but is someone else's, another mint or token program, frozen | `DirectUnsupportedError` |
| devnet (no Jupiter) | `DirectUnsupportedError` "route unavailable" |
| exact-out quote, unknown Jupiter instruction, destination behind a lookup table, two route instructions | `DirectUnsupportedError` |
| a destination that is not B's, an extra signer, a platform fee, more input, a lower minimum, an expensive priority fee | refused (error), nothing signed |
| input token with a transfer fee or hook | not checked on the input side; the simulation shows what A pays |

### Still to be checked in a connected environment

Everything above was run against fixtures, a faked RPC and three recorded Jupiter responses; no transaction was signed
or sent and no swap was simulated by a real node. Not exercised: a real simulation of a direct swap (the field names the
proof relies on, `accounts`, `preTokenBalances`, are in kit's RPC types and used by the existing code), the real behaviour
of the hand-over from A's output account to B's (read from the account layout, proven only by the simulation), a real
Token-2022 output end to end (only its transaction shape was recorded), the real rent of a Token-2022 associated account
(170 bytes is computed from the layout), and the Metis v1 API itself, which Jupiter has deprecated in favour of Swap V2
(`/build`): moving to it means repeating the decoding and these checks.

Tests: `test/solana/direct.test.ts` (account states, missing account and requote, Token-2022, native SOL, devnet, expiry),
`direct-proof.test.ts` (hostile answers, simulation proof, signing, measuring), `direct-guard.test.ts` (the guard),
`direct-live-shapes.test.ts` (recorded responses), helpers in `direct-world.ts`.
