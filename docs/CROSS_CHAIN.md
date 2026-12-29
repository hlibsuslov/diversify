# Cross-chain: route planner and USDC bridge (Circle CCTP)

The owner allowed cross-chain and bridges, within limits that are part of the design:

- **Execution is the owner's switch.** `Settings > Cross-chain` (`crossChain.enabled`), on by default since
  [ADR 0005](adr/0005-lane-transfers-on-by-default.md) and changed only by the owner (`PATCH /api/settings/cross-chain`, an owner session: never an API key of any scope, and the general settings route ignores
  the field). While it is off, nothing is ever signed for a bridge; the planner still previews.
- **Never automatic.** A bridge is planned by the owner, approved by the owner for one exact plan (its hash), and only then
  stepped by the engine. No strategy, schedule or agent starts one. MCP has one read-only tool, `preview_cross_chain_route`.
- **Never a silent wrap or unwrap.** Only native USDC moves, through Circle's burn and mint. A token (a stock, WETH, anything
  else) is never bridged, wrapped or unwrapped to make a route work: a balance of it on another chain stays there.
- **Never atomic.** The burn on the source chain and the mint on the destination are two transactions on two chains with
  Circle's attestation between them. A bridge is a persisted state machine that is reconciled after a restart, never re-sent blindly.

## What works, and what is plan-only

| | Planned (preview) | Executed |
|---|---|---|
| EVM to EVM through CCTP V2 (burn, attest, mint) | yes | **yes**, built and verified here against fake contracts; behind the flag |
| Ethereum to or from Solana | yes (fees, time, risks) | **no, plan-only**: "Not executable yet" |
| Anything with BNB Smart Chain | no route | no |
| A test network with a main network | not connected | no |

This installation's chains are Ethereum, BNB Smart Chain, Solana, their test networks and the simulator. CCTP connects
**Ethereum and Solana** (and, on test networks, Sepolia and Solana devnet). **BNB Smart Chain is not a USDC CCTP chain**:
Circle lists domain 17 for USYC only, "USDC: supported on all CCTP domains except BNB Smart Chain", and its attestation API
answers 400 to a USDC fee query for domain 17 (checked live). So with today's chain set the only connected pair has a Solana
side, and the Solana leg is not executable: **no pair can be approved yet**. The EVM adapter is generic over a table of CCTP
chains (`chains/cctp/config.ts`); it carries out a transfer between any two EVM chains listed there, and the tests exercise it
with two synthetic ones. The Solana side (the `receive_message` and `deposit_for_burn` instructions with their many accounts
and PDAs, plus the token-account rent) was not built or verified against a live program, so it is described, priced and refused
with a clear reason (`not_executable_yet`), not guessed.

## Route planner (read-only)

`POST /api/crosschain/preview`, any API key scope; MCP `preview_cross_chain_route`; the panel's "Compare routes".
Input: the chain the money is on, an amount in USD, and the wanted asset (a token on a chain, or an underlying share by
ticker, in which case every listed representation is compared), optionally the paying wallet and the bridge speed.

| Route | What it is | Counted |
|---|---|---|
| A `local_buy` | buy the wanted token on the chain the money is on | price impact and venue fees (a quoted round trip, halved), swap fee, approval fee |
| B `alternative_representation` | another issuer's token of the same share on that chain | the same; **a different instrument**, never substituted unless A can't be bought |
| C `existing_balance` | what an owner's wallet on another chain already holds **free** of the wanted token | nothing: no purchase, nothing moves; only a wallet's free residual (balance less every pot's claim and open trade, the logic of `GET /api/wallets/:id/residuals`), never another strategy's money |
| D `bridge_then_buy` | bridge USDC with CCTP to the chain that lists the token, then buy it there | Circle's fee for the speed, network fees of the approval and burn, of the mint and of the purchase, impact on the destination (from its tradability) |
| F `accumulate` | wait | nothing now; chosen when the cheapest route is over 3% of the amount and mostly fixed network fees |

Each route reports feasibility, whether this engine could run it now, blockers, the cost lines and total (USD and %), time
(Circle's published attestation times: Ethereum about 15 to 19 minutes standard, about 20 seconds fast; Solana about 17
seconds standard, under a second fast), the number of transactions, the steps, the risks, and what data it lacked (`needs`:
run `get_tradability` for that token; the planner reads the last assessment, it does not quote at a rate-limited venue).

**Local first.** The recommendation is the buy the owner asked for, where the money is. A cross-chain route (C or D) is
recommended only if it can run and saves at least `minGainPct` of the amount against it. When no local route works, the
cheapest one that does is recommended. A priced route that can't run (flag off, Solana leg) is not recommended but said, with
what it would save.

Settings (`Settings > Cross-chain`, read by the planner always): `enabled` (default `true`), `maxBridgeFeePct` (default
0.5: a route or a bridge whose fee ceiling is above this share of the amount is refused), `minGainPct` (default 1).

## Bridge operations

Table `bridge_ops` (schema v15). One row is one transfer: the state, both wallets, the recipient, the amount, the plan and
its hash, every signed transaction whole, the burn's hash, the CCTP message as emitted and as attested, its hash and nonce,
the attestation, the destination's mint transaction and measured amount, the purchase's execution id, the deadline, the note
and the error. Wallets are ids without a foreign key: removing a wallet must not erase the record of money in flight.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> PLANNED: owner plans (flag on)
    PLANNED --> APPROVED: owner approves the plan hash (live, flag on)
    PLANNED --> FAILED: cancel
    APPROVED --> SOURCE_SUBMITTED: approval or burn signed and stored
    APPROVED --> FAILED: cancel, or not started in 6 h
    SOURCE_SUBMITTED --> SOURCE_CONFIRMED: burn mined, its message checked
    SOURCE_SUBMITTED --> FAILED: reverted, proven never landed, or unsimulatable: nothing was burned
    SOURCE_SUBMITTED --> RECOVERY_REQUIRED: burn looks expired, without a proof
    SOURCE_SUBMITTED --> RECOVERY_REQUIRED: burn mined but its message is not the plan
    SOURCE_CONFIRMED --> BRIDGE_PENDING
    BRIDGE_PENDING --> DESTINATION_RECEIVED: mint confirmed (or minted by another relayer)
    BRIDGE_PENDING --> RECOVERY_REQUIRED: no attestation by the deadline, a message that is not the burn, repeated failed mints
    DESTINATION_RECEIVED --> DESTINATION_EXECUTION: buy queued (inside bounds)
    DESTINATION_RECEIVED --> REQUOTE_REQUIRED: arrived long after approval
    DESTINATION_RECEIVED --> SETTLED: bridge only
    DESTINATION_EXECUTION --> SETTLED: purchase confirmed
    DESTINATION_EXECUTION --> REQUOTE_REQUIRED: purchase failed, skipped or cancelled
    REQUOTE_REQUIRED --> DESTINATION_EXECUTION: owner re-quotes
    REQUOTE_REQUIRED --> SETTLED: owner keeps the USDC
    SETTLED --> DELIVERED
    RECOVERY_REQUIRED --> SOURCE_SUBMITTED: owner resumes
    RECOVERY_REQUIRED --> BRIDGE_PENDING: owner resumes
```

The moves are the table `BRIDGE_TRANSITIONS` (`packages/shared/src/crosschain.ts`), enforced in the one function that writes
a state (`transitionBridgeOp`): a move outside the table throws, and a move is a single `UPDATE ... WHERE state IN (...)`, so
two writers can't both win. The column has a `CHECK` on the twelve names. **`FAILED` is only reachable while nothing was
burned**; from the confirmed burn on an operation can finish or ask for recovery, never fail.

Owner commands (owner session only; each refuses API keys at the hook and in the handler):

- `POST /api/crosschain/bridges`: plan. Refuses: flag off, a route this engine can't sign, a watch-only wallet or a vault
  contract as the source, an amount above what is **free** on the source wallet (less what other approved bridges of the wallet
  have set aside; checked again at approval and before the first signature), a fee ceiling above the limit, an unknown token.
- `.../approve` with the plan hash and `confirm: true`: the hash is of the chains, wallets, recipient, amount and plan, so a
  changed plan needs a new approval. Refused in paper mode: **a bridge is never simulated**.
- `.../cancel` (nothing sent yet), `.../resume` (after a recovery stop), `.../requote` (buy again within bounds the owner
  names, or keep the USDC).
- `GET /api/crosschain/bridges[/:id]` and `/capabilities` read for any key.

### The stepper, and what it will not do

- **Signs only when the owner's switches allow it.** Starting a bridge (approval, burn, and the first send of either) needs
  `crossChain.enabled`, live trading, the emergency stop off and an unlocked vault. Finishing one that is already burned
  (reading the attestation, the mint) needs the last three but not the flag: turning the flag off stops new bridges, it does
  not strand money in transit. The emergency stop holds the mint too; a signed transaction waits, stored, until it is released.
- **A signed transaction is stored whole before it is sent**, together with the state change in one write. After a restart the
  same raw transaction is re-sent or read; the step is never signed a second time. Once a send has been tried the transaction is
  marked, because a node may hold it whatever the call answered.
- **An unknown status is read again, never replaced.** `getTxStatus` errors back off and retry. A source transaction is signed
  again only if the earlier one was proven expired: three consecutive answers at least 15 s apart. Only an
  approval is ever signed again, never the transaction that moves the money. A reverted burn burned nothing. A burn or a lane
  transfer's deposit that looks expired ends `FAILED` (and gives a lane's credits back) only with the proof of `engine/landing.ts`;
  without it the transfer waits in `RECOVERY_REQUIRED`, is read again by itself, and the owner can settle it as `not_sent`.
- **Circle's answers are checked byte for byte** (`chains/cctp/message.ts`): version, both domains, the sender (source
  TokenMessengerV2), the recipient (destination TokenMessengerV2), the destination caller, finality, the burn token, the mint
  recipient, the amount, the depositor, the fee ceiling and an empty hook must be exactly what the owner approved; the
  attested message may differ from the emitted one only in nonce, finality executed, fee executed and expiry, and the fee
  executed may not exceed the ceiling. Anything else stops the operation for the owner.
- **The wallet's turn is shared with the executor.** The stepper signs inside `Executor.exclusive(walletId)` and only when no
  transaction of that wallet is in flight; the executor starts nothing on a wallet a bridge transaction is in flight on
  (`walletsHeldByOthers`). Nonces stay ordered.
- **The purchase is a normal manual buy** on the destination wallet, with the bounds of the plan (`maxPriceImpactBps`,
  slippage), so every guard of the executor applies. It is created and linked in one transaction (idempotent: a restart
  between the two can't buy twice). It is always live, like the bridge: with live trading off it fails instead of being filled
  on paper. If it fails, or the USDC arrived more than `maxWaitSec` (6 h) after approval, the operation asks the owner
  (`REQUOTE_REQUIRED`); it never buys on a stale plan.
- Errors back off; an operation with money in transit stops after 12 failed attempts and asks for recovery, and one that
  sent nothing gives up as `FAILED` ("Nothing was burned").

## The CCTP adapter

Burn: `TokenMessengerV2.depositForBurn(amount, destinationDomain, mintRecipient, burnToken, destinationCaller, maxFee,
minFinalityThreshold)`, after an **exact-amount** `approve` of USDC to the TokenMessenger (never unlimited; skipped when the
allowance already covers it). `destinationCaller` is zero (anyone may relay, which keeps the transfer alive if our wallet has
no gas; the mint always goes to the planned recipient). Standard transfer: `minFinalityThreshold` 2000, no protocol fee
(`maxFee` 0). Fast: 1000, a fee read from Circle's fee API (the ceiling is that fee plus one basis point; a fast transfer
whose fee rises above the ceiling degrades to a standard one, it never costs more). Mint: `MessageTransmitterV2.receiveMessage(message, attestation)`
on the destination, from the destination wallet. The message is read from the burn's receipt (`MessageSent(bytes)` emitted by
the configured MessageTransmitterV2 only); whether it was already received from `usedNonces(bytes32)`.

Contracts, domains and the attestation API are in `chains/cctp/config.ts` and `chains/cctp/iris.ts`:

| | Ethereum | Sepolia | Solana (plan-only) |
|---|---|---|---|
| CCTP domain | 0 | 0 | 5 |
| TokenMessengerV2 | `0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d` | `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA` | `CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe` (TokenMessengerMinterV2) |
| MessageTransmitterV2 | `0x81D40F21F12A8F0E3252Bccb954D722d4c464B64` | `0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275` | `CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC` |
| USDC | `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` | `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238` | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (devnet `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`) |

Attestation service: mainnet `https://iris-api.circle.com`, test networks `https://iris-api-sandbox.circle.com`; no key; 40
requests a second, beyond which Circle blocks every call for five minutes. `GET /v2/burn/USDC/fees/{src}/{dst}` answers
`[{ finalityThreshold, minimumFee }]` in basis points (live, 2026-12-14, Ethereum to Solana: `1000 → 1`, `2000 → 0`);
`GET /v2/messages/{src}?transactionHash=` answers `{ messages: [{ message, attestation, eventNonce, status }] }` with
`attestation: "PENDING"` and a 404 "Message not found" before Circle has seen the burn. Circle caps one burn at 10 million USDC.

Message layout (header 148 bytes: version, source domain, destination domain, nonce, sender, recipient, destination caller,
min finality, finality executed; burn body 228 bytes: version, burn token, mint recipient, amount, message sender, max fee,
fee executed, expiration block, hook data) is decoded in `chains/cctp/message.ts`. As the source chain emits it the nonce,
finality executed, fee executed and expiration are zero; Circle fills them in.

## Tests

No real transaction anywhere: fake contracts (`test/evm/fake-chain.ts`, fake JSON-RPC), a fake chain and a fake attestation
service (`test/crosschain/harness.ts`), the simulator.

- `cctp-message`: the format, every tampered field refused, which chains are connected (BNB Smart Chain is not).
- `cctp-iris`: fee and attestation parsing, 400/404/429, an unreachable service.
- `cctp-evm`: the calldata of the approval, burn and mint decoded back; allowance, nonce and receipt reads against fake contracts.
- `cctp-adapter`: the exact-amount approval, never a second burn, a message that is not the burn refused.
- `planner`, `preview`: local first, the minimum gain, plan-only and disabled routes, the fee limit, free balances only.
- `bridge`: every state in order, the switches, restart and unknown outcomes (a signed transaction is sent again, never signed
  again), expiry rule, recovery and resume, stale plan, failed purchase, the table and the database check.
- `api`: the flag and every owner-only route refuse API keys, the executor gives way to a bridge's wallet.

## Not done

- The Solana legs (burn and mint), so no pair is executable with today's chain set.
- A panel flow to plan, approve and follow a bridge: it is API-only (the panel has the switch, the bounds and the comparison).
- Re-attestation (`POST /v2/reattest/{nonce}`): a fast transfer's attestation expires after 24 hours; if a mint was held back that
  long the operation asks for recovery, and the owner re-attests with Circle by hand and resumes it.
- Circle's forwarding service and hooks (the destination caller is zero and the hook empty, on purpose).
- Chains beyond this installation's set (Base, Arbitrum, Optimism and the like): they need their driver and a row in the CCTP table.
- Automatic moves between a strategy's own wallets on different chains (one basket across chains): planned in
  [CHAIN_LANES.md](CHAIN_LANES.md), with Relay for the pairs CCTP doesn't connect.

## Sources

Read on 2026-12-14. Every address, domain and signature above comes from these, not from memory.

- Supported chains and domains: https://developers.circle.com/cctp/concepts/supported-chains-and-domains
- EVM contract addresses: https://developers.circle.com/cctp/references/contract-addresses
- EVM contract interfaces (`depositForBurn`, `receiveMessage`, `MessageSent`): https://developers.circle.com/cctp/references/contract-interfaces
- Solana programs: https://developers.circle.com/cctp/references/solana-programs
- USDC contract addresses: https://developers.circle.com/stablecoins/usdc-contract-addresses
- Technical guide (message and burn body format, nonces, API hosts, finality thresholds): https://developers.circle.com/cctp/references/technical-guide
- Finality and attestation times: https://developers.circle.com/cctp/concepts/finality-and-block-confirmations
- Fees: https://developers.circle.com/cctp/concepts/fees
- Attestation API: https://developers.circle.com/api-reference/cctp/all/get-messages-v2 and https://developers.circle.com/api-reference/cctp/all/get-burn-usdc-fees
- Contract source (`usedNonces`, `MessageSent`, `receiveMessage`, the checks of `depositForBurn`, `MessageV2` and `BurnMessageV2`
  layouts): https://github.com/circlefin/evm-cctp-contracts (`src/v2`, `src/messages/v2`)
- Live checks, read-only: the fee API for domains 0 to 5 and 5 to 0, the same for 0 to 17 (answers 400), the fast-transfer
  allowance, and a message lookup for an unknown transaction (404).
