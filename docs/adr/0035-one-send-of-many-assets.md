# ADR 0035: The transfers of one send share the wallet

- Status: accepted 2026-12-29 by the owner
- Date: 2026-12-29
- Changes: "at most one step per wallet" (ARCHITECTURE, Executor), for one case. ADR 0006 (free balance), 0009 (keys) and 0015 (legs and sweeps) stay
- Scope: `engine/{wallet-work,executor,send-planner,send-group}.ts`, `api/routes-send-group.ts`, `transferFacts` of the chain drivers. Numbers, research
  and the panel's contract: [send-many.md](../design/send-many.md)

## Context

A wallet has one transaction in flight, so that nonces stay in order and no two steps count the same money. A send of 20 assets and the coin therefore
took 66 s on Solana, 15 s on BNB Smart Chain and 252 s on Ethereum on healthy nodes, and the owner's real one of 9 assets took 192 s. The
transfers of one send are the easy case for sharing: each moves a different asset, their amounts and fees are known and set apart before the first is
signed, and none depends on what another brings.

## Decision

1. **The exception.** Withdrawals that the owner's own session queued under one group id, from one wallet, may be in flight together. They are marked when they
   are queued. Nothing else gains a place: buys, conversions, bridges, top-ups, forwards and every other withdrawal (a key's, a closing strategy's, an approved
   transfer request's, group or not) wait until the send is over, and the send waits for what is already in flight.
2. **Solana.** Up to 6 tokens a transaction, built, checked and settled as a sweep of ADR 0015; up to 4 such transactions in flight.
3. **EVM.** One transaction an asset on consecutive nonces, up to 16 in flight, the places geth guarantees an account (`legacypool.go`, read 2026-12-29).
   Four are prepared at a time. **A nonce is taken only when the transaction before it is stored and marked as sent**, so a stop can't leave a hole below a
   transaction that is out. A sent one ends only with its receipt, or with its nonce used by another. One that a node forgets is sent again
   as the same bytes, lowest nonce first, and what waited behind it lands. **Nothing is signed that the coin doesn't cover** at the most it may cost, beside the
   most of all that still waits: a node refuses such a transaction for ever (geth, `core/txpool/validation.go`). It waits for those, or fails by name.
4. **The coin goes last**: on EVM on the last nonce, on Solana once the tokens are over. "Max" is what the fees of the whole send leave. If gas has risen
   since the send was queued and it no longer fits behind the tokens, it waits for them and is measured again, and less of it goes. On Solana it
   also takes what the tokens left of the fees set apart for them (or pays what a failed transaction cost), because an account can't be left with less than its
   rent. Coin that arrives during the send stays: it may be a deposit that is not credited yet.
5. **One request queues the group in one write**, after one password check and one read of the wallet. What can't go is refused by name and reason, the rest
   goes. The read has 12 s; past that nothing is queued. The same group id again returns the same group; with other contents it is refused.
6. **Each asset keeps its own row**, so the state machine, the books, ADR 0006 and a restart see what they see today. A shared transaction that fails moved
   nothing: each of its assets is sent alone, with the proof of rule 1 of `AGENTS.md`. An asset that goes alone and fails doesn't stop the others. Of a shared
   transaction's fee each asset pays the rent of the account it opened and an even part of the rest. The recipient's accounts are looked at again before the
   signature: a rent that nobody set apart comes out of free coin, or that asset fails by name.
7. **What stops a send**: a cancel, live trading switched off, a locked vault or a disabled wallet, looked at before every signature, as is the recipient. **The
   emergency stop does not**, as for any withdrawal of the owner's: it must stay possible to move money out during one. What is signed and sent stays out, and
   is followed until it ends whatever the switches say. What was confirmed live and meets live trading switched off fails: it is never filled on paper.

## Consequences

- Whatever stops a send can find up to 16 transfers of it already out, all to the recipient the owner named. A cancel is refused for the up to four assets that
  are being signed at that moment, and says so; every other asset ends.
- A buy due during a send waits for all of it: up to about 17 s for 60 assets on Solana and 48 s on Ethereum, measured, longer on a slow chain.
- A transfer that doesn't land keeps those on later nonces waiting. Nothing is lost and nothing is sent twice, but it is as slow as the slowest one.
- Contract wallets send one asset at a time, as before: their operator's nonces are shared with other work.
- API keys gain nothing: the routes are for the owner's session, and `/api/send/*` with its limits is as it was.

## Not chosen

- **A batch contract, `multicall` or EIP-7702.** An approval per token, or a contract in control of the wallet, and one place in geth's pool instead of 16.
- **Lookup tables and v1 transactions on Solana.** A table has to be made and to age before each send. v1 (4,096 bytes) would take about 18 tokens, but not
  every node and explorer reads it yet; worth another look when they do.
- **All nonces given at once.** Faster by about a second on BNB Smart Chain, and a stop between two signatures could leave a gap.
