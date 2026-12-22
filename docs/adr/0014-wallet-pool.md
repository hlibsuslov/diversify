# ADR 0014: Strategies lease wallets from a pool

- Status: accepted; the owner approved the pool and left the details to the engineer (2026-12-22)
- Date: 2026-12-22
- Scope: `apps/server/src/db/lease-store.ts`, `apps/server/src/engine/{wallet-pool,lane-wallets,planner,monitor}.ts`, migration v28

## Context

Every new strategy derived a wallet, and a closed one kept its own for ever. The owner opens and closes strategies all the time, so
wallets, scans and small amounts of the fee coin pile up, and each creation asks which wallet to use.

## Decision

**A strategy leases one wallet per chain it buys on, from its creation until it is archived.** A new one takes the lowest account of the
recovery phrase that is free on every chain it needs, else the lowest free one per chain, else a new account. Nothing is deleted: the
wallet, key, scan position, fee coin and history stay.

- **In the pool**: enabled deposit wallets derived from the phrase, account 1 and up. Never handed out by themselves: account 0 (the first
  address any wallet app shows for the phrase), imported keys, vault contracts, disabled wallets. Also not the chain's primary wallet
  (closed strategies' money returns there) nor a wallet an open strategy sends its purchases to: a strategy there would invest that money.
- **Free** is worked out from the books each time, never stored: no open lease, no unspent credit, no unfinished trade, transfer,
  withdrawal or move between chains from it or to it, no transaction whose end is unknown, no held deposit, no scan gap. A stored state could say "free" too early.
- **Several free**: one without a token worth $1 or more left on it goes first, then the lowest account; a balance that can't be read in
  4 seconds counts as none, and the fee coin never counts.
- **A deposit belongs to a lease from its first block**: the chain's head when the lease was asked for, plus one. If the chain doesn't answer
  in 4 seconds, block times decide, and a deposit without a time isn't counted. A wallet never scanned starts at the head by itself.
- **Money that arrives while the wallet is free**, or before the new lease began, is recorded, never invested, and told once. Like
  what a closed strategy left, it is the wallet's free balance (ADR 0006): the next strategy spends it only if the owner adds it.
- **Later money funds the current strategy.** The address is the same, so the panel names whose it was before and until when.
- **One transaction** picks the wallet, creates the strategy and writes the lease; a unique index refuses a second exclusive lease.
- **Sharing is explicit**: only by naming a wallet that is in use. `shareWallet: false` refuses instead; the panel always says which it means,
  an older client that only sends `walletId` shares, as before. A lane's wallet is never shared.
- **An account is given to one wallet only.** `hd_indexes` keeps every account used, also after its wallet is removed.

## Where this differs from the first design

- No "releasing" state and no job that ends it (see *Free*).
- A list of used accounts instead of the highest one: a lane asks for its strategy's own number first, so a chain can have gaps, and they
  are filled later. For existing databases every number under the highest counts as used.
- Primary wallets and forward destinations are kept out.

## Consequences

- The vault may stay locked for a new strategy while a wallet is free on each of its chains.
- Free wallets are scanned every 10 minutes, so a late deposit is noticed with that delay.
- An older version run against this database ignores the leases; the next start of this one writes what is missing (`syncLeases`).
- An old address in someone's notes pays whoever has it now. That is the price of reuse; naming a wallet by hand avoids it.
- Recovery from the phrase: [RECOVERY.md](../RECOVERY.md).
