# ADR 0015: Legs of a Solana batch run in parallel; bought tokens leave in one transaction

- Status: accepted for the branch; the owner confirms it with the merge and by turning the two settings on
- Date: 2026-12-22
- Scope: `apps/server/src/engine/{wallet-work,executor}.ts`, `apps/server/src/chains/solana/{driver,swap-guard}.ts`
- Builds options 2 and 4 of `docs/design/buy-speed.md`. No database migration. The money rules in AGENTS.md stay as they are

## Context

One wallet runs one transaction at a time, and each bought token is sent on in a transaction of its own. 15 buys and 15 forwards are 30
transactions in a row, each waiting for the chain. A Solana transaction has no nonce, so nothing but shared money forces that order.

## Decision

**1. Parallel legs.** Up to 4 automatic buys of one batch run at once on a Solana wallet, when they are paid in a token. Everything else
(buys paid in SOL or wrapped SOL, top-ups, withdrawals, manual buys, stock conversions, moves between chains, closing accounts, and every
EVM buy) runs alone and never beside a batch in flight. A leg that turns out to need a conversion steps back and runs alone.

- *Reserve, then quote.* A leg claims its input, its network fee and the rent of the accounts it may open before it asks for a quote. The
  balance it may use is what the chain says less every other claim, taken both before and after the read, so a claim released during the read
  still counts. A claim lasts until the leg's transaction is settled; it is on the stored transaction, so a restart keeps it.
- *Short because of others: wait.* If only the others' claims make the money short, the leg waits a moment and is not made smaller. A wallet
  that is really short ends up serial. A read never comes from a node older than the wallet's last confirmed transaction.
- *Caps.* The daily caps are reserved in the same synchronous block as before, now with the rent of a recipient's account.
- *A transaction a node may hold* blocks its own leg only, and keeps its claim until it is confirmed, failed, or proven never to have landed.
- *One transaction per buy.* A claim is checked when the buy is sized, not again when a later, already prepared transaction of the same buy
  is signed. Solana buys are one transaction, or a preparation step after which the buy is sized again. A route that signs a second prepared
  transaction must check its claim again before it may run in parallel.
- *Signing.* Each leg signs, stores, sends, and is never signed again while that transaction can land. Live trading, the emergency stop, the
  vault and a cancel are looked at once more right before the key is used, after the last wait.

**2. Sweep.** Forwards of one batch to the same recipient share one transaction, up to 6 tokens and Solana's 1,232 bytes.

- *One transaction, several rows.* The signed transaction is written to every row it carries in one database transaction, before it is sent.
  What becomes of it is also written to all of them at once. On the chain it is atomic, so they settle together or not at all. Each row alone
  still says everything about it: reconciliation, the trace and a repair read it as they read any other transfer.
- *One bad token never holds up the rest.* A token with a transfer hook, a frozen account or a short balance is left out before the
  transaction is built. One whose instruction fails in the simulation is taken out. Both go alone, on the path every forward took before. If
  the chain refuses a whole sweep, nothing moved, and each token goes alone.
- *When it leaves.* With 6 tokens ready, when no leg of the batch is running or due, or after 5 s. It may run beside legs of its own batch:
  it moves other tokens than they spend, and its fee and rents are claimed like theirs. SOL itself is always sent alone.
- *Before the signature* the transaction is decoded and must hold exactly the planned transfers: own source accounts, the recipient's own
  accounts, exact amounts.

**A transaction that is signed and was never sent goes first** (the emergency stop or live trading off came between the signature and
the send, or the process died there): until it is sent or expires, what it claims is taken, and older work short of that money would
wait for it for ever. While a switch holds it, it is looked at every 10 s and the wallet does other work between the looks.

**3. Two settings,** `DIVERSIFY_PARALLEL_LEGS` and `DIVERSIFY_SWEEP`, read at start: a line in the server's
`.env`, then `docker compose up -d --no-build`. Off by default, on in the tests. Turning one off starts nothing new that way; what is in flight is still followed to its end.

## Consequences

- Four transactions of one wallet can be in flight, so an emergency stop can find up to four already sent, where it found one before.
- The recipient's token accounts are opened in one transaction: a sweep of 6 new tokens needs about 0.012 SOL of rent at once.
  (Note, 2026-12-24: the rent was lowered since; 6 accounts of 165 bytes now need 4,526,850 lamports, 0.0045 SOL.)
- Without a Jupiter key only 5 swaps can be built in 10 s, then one per 2 s: for a large batch that is the limit, not the chain.

## Not chosen

- A table for shared transactions: every reader of `executions.txs` would have to learn it, for a fact that each row can carry itself.
- Several swaps in one transaction: they rarely fit, and checking a mixed provider transaction field by field gets harder (money rule 4).
- Sizing a leg by what the ledger expects in place of the chain's answer: faster at the end of a batch, but blind to money that left.
