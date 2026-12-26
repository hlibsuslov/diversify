# ADR 0006: A withdrawal takes only a wallet's free balance

- Status: accepted (owner decision 2026-12-19)
- Date: 2026-12-19
- Scope: `apps/server/src/api/routes-trading.ts` (`POST /api/withdraw`, manual buys, retry), `apps/server/src/engine/withdrawals.ts`,
  `apps/server/src/engine/settlement.ts`, `apps/server/src/engine/executor.ts` (a withdrawal of the chain's coin),
  `apps/server/src/engine/reconcile.ts`, `apps/server/src/engine/deposit-split.ts`, `apps/server/src/api/routes-transfer-requests.ts`,
  `apps/server/src/engine/lane-claims.ts` and `apps/server/src/engine/bridge.ts` (manual bridges), the panel's Send dialog (`apps/web/src/features/wallets/`)
- Money rule 5 in `AGENTS.md`

## Context

A wallet holds money of several owners in the books: deposits credited to strategies (their pots), money owed to a strategy's lane
on another chain, open buys and lane transfers, and what no strategy claims (left-overs, unassigned deposits, gas). `walletResiduals`
(`engine/residuals.ts`) already works this out per asset, and convert, transfer requests and manual bridges spend only its `free` part.
A withdrawal did not: it sent any amount up to the balance, so one Send of "everything" took strategies' money and owed-to-lane
money out of the wallet while their credits stayed open. Their next batch or lane transfer then planned money that was gone.

## Decision

1. `POST /api/withdraw` sends at most the asset's free amount (`walletResiduals`: balance less open credits, open buys and
   withdrawals, unresolved withdrawals, and every open bridge's claim), read inside the wallet's turn (`walletTurn`), like convert and funding. Open operations are read
   before and after the balances and counted at the larger, so one that settles during the read never inflates the free amount. A
   withdrawal pays its network fee in the chain's coin, out of the free coin (`transferFeeReserve`: for the coin what the engine
   keeps when it sends it, `nativeFeeReserve`; for a token its transfer's fee with the same margin, Solana including the recipient
   token account's rent when the transfer opens it). A token's withdrawal whose fee
   the free coin can't pay: 409 `fee_not_free`. A token the engine never saw on the wallet is read too (all of it is free). Over the free amount: 409
   `committed_funds` with the free amount. More than the balance outside open operations: 409 `not_available`. Retrying a failed
   withdrawal or manual buy checks it again: by then a strategy may own that money.
2. To take more, the owner sends `spendCommitted: { password }`: the owner's session (`requireOwner`; an API key of any scope gets
   403, and `/api/withdraw` is owner-only for keys anyway), the master password (403 `bad_password`), live mode only (409
   `paper_mode`: a paper withdrawal sends nothing, so taking credits would leave the books without money the wallet still holds).
   The same confirmation lets a token's withdrawal pay its fee from strategies' coin (`params.committedFee`), and a withdrawal of
   the coin whose free part can't pay its fee take the rest of the fee with the amount (amount + fee − free). Each such withdrawal
   is audited as `withdraw.committed` (who, IP, wallet, amount, the extra amount and fee, strategies and credits) in the same
   database write that takes the credits; a wrong password answers only "Wrong master password" (the vault's error stays in the log).
3. The extra amount is taken from the wallet's open real credits of that asset, oldest first (credits owed to lanes included), in
   the same database transaction that queues the withdrawal: `credits.batch_id = withdraw:<execution>`, the pattern of a lane
   transfer (`lane:<transfer>`). A credit taken only in part gives the rest back at once as a credit of its own (change,
   `source_execution_id = withdraw-change:<execution>`). If the credits no longer cover it, nothing is queued.
4. The money goes back through the settlement state machine (`settleUnspent`), in the same transaction as the withdrawal's final
   status, only when nothing can have been sent (no signed, submitted, landed or expired-unverified transfer): the credits it took
   are open again and its change is removed, so the books are exactly as before. If the change was spent meanwhile, the part of
   the last credit that was taken comes back as one credit (`withdraw-return:<execution>`). Retrying such a withdrawal is refused
   (409 `committed_returned`): a new one asks for the password again. Every return is audited as `withdraw.returned` in the same
   write. A token withdrawal's fee coin comes back the same way (`withdraw-fee-change:` / `withdraw-fee-return:`), unless its
   transfer reached the chain (a revert pays the fee): then it is kept as spent (`batch_id = withdraw-fee:<execution>`). Strategies'
   coin pays the fee reserve, not the fee: once the transaction is mined, what was kept beyond the fee paid (`feeNative`), up to
   what they paid (`params.feeTake`; for the coin sent past its free part, the whole reserve up to the amount taken), goes back to
   them once (`withdraw-fee-refund:<execution>`). On Solana a token transfer that opens the recipient's account counts the rent
   with its fee (`feeNative`), so it is not given back as unspent.
8. A withdrawal that ended unconfirmed while its transfer may have gone (given up as expired, or landed but not confirmed) keeps
   its credits taken **and its whole amount reserved**: `flyingOn` counts it as in flight, so it is neither the strategies' nor free,
   not even with the password, not to fundings or one-time runs, and the strategy is not archived; the part of its fee strategies'
   coin paid is reserved too. Reconciliation lists it with the uncertain buys; the owner checks it on an explorer and repairs it:
   `expiredVerified` (nothing was sent, also for a contract wallet's withdrawal whose first transaction landed) returns the
   credits once through `settleUnspent`; `sentVerified` keeps them taken (`withdraw-sent:<execution>`) and ends the hold.
9. One function says what is free: `walletResiduals` (`engine/residuals.ts`). Withdrawals, convert, transfer requests, bridges
   (unclamped, so an over-claimed wallet stays short), fundings and one-time runs (`fundingSources`, less the gas reserve) all read
   it, so what counts as claimed can't drift between them.
   A queued withdrawal, transfer or conversion also counts the coin it was let in on for its network fee (`params.feeReserve`) until
   it ends, so two of them never count on the same coin. A conversion's preview checks its fees against the free coin, a plain
   transfer in it by the same reserve as `POST /api/withdraw`. Not kept: the gas of plain buys, of strategies' own forwards and of a
   close that converts the pot.
10. What is queued keeps the trading mode its request started in. If the mode changed while the request was read: 409 `mode_changed`,
   nothing queued or closed.
5. Such a withdrawal is all or nothing and real only: a withdrawal of the chain's coin that can't pay its fee beside the full
   amount fails before signing (the engine otherwise sends "the balance minus the fee"), and so does one whose execution would be
   a paper fill (live trading turned off since it was queued); its money goes back.
6. A closing strategy whose credits an open withdrawal took is archived only once that withdrawal settled, so money coming back
   finds its pot (and is then released with the rest).
7. Reconciliation counts the money as `withdrawn` (net of change and returns); a deposit's part taken this way shows `withdrawn`
   (the whole credit, though its change went back to the pot as a credit without the deposit's link).

## Withdrawals: other paths that move a wallet's money

- **Send several / Send all / sweep** (panel): each asset is one `POST /api/withdraw`, so each passes rule 1. "All" plans each
  token's free amount; strategies' money is taken only when the owner types more and confirms it on Review.
- **Manual buys** (`POST /api/trade/execute`, open to admin API keys): spend only the free balance (409 `committed_funds`), and their
  network fee (approval, swap, delivery, opened accounts) must fit in the free coin and is kept there while they are open (409 `fee_not_free`), in the
  wallet's turn. No password path: the owner withdraws or closes the strategy instead.
- **Transfer requests** (approve): already checked the free balance; the check and the queuing now run in the wallet's turn.
- **Convert and send**: already spends only free balances (`planConvert`), re-checked in the wallet's turn.
- **Closing a strategy** with "send to": sends exactly what the close released from that strategy's pot (no longer credited), not
  the wallet's balance. The close and its sends run in the wallet's turn, and the sends' network fees must fit in the coin free
  before the close (409 `fee_not_free`, nothing closed).
- **Manual bridges** read `freeBalance`, and every open bridge (manual or lane) counts as claimed on its source wallet from its
  approval until its burn is mined (`lane-claims.ts`), so a withdrawal never sees a manual bridge's money as free. The bridge's
  own free check (approval, and again before the first signature) runs in the wallet's turn, like a withdrawal's; a read that
  hangs gives the turn back after 60 s (nothing approved or signed, the operation waits and checks again).
- **Transfer requests** also need every transfer's network fee in free coin, beside any coin sent (409 `fee_not_free`).
- **MCP**: has no withdrawal or buy tool that moves money (read-only views); unchanged.

## Consequences

- One Send can no longer empty a wallet's strategy money by accident or through a stolen session without the master password.
- The Send dialog shows "Free X of Y"; presets and "All" stop at the free amount.
- A withdrawal whose transfer was given up as expired keeps its credits taken and its amount reserved until the owner checks it
  and repairs it from reconciliation.
- A token can't be sent from a wallet whose coin all belongs to strategies without the password (or a top-up of the coin).
- Paper mode can't withdraw strategies' money at all.

## Rejected

- Letting an admin API key take committed money: the owner's rule is that moving money out stays the owner's (OWNER_ONLY).
- A new execution state or a second money state machine: the credits' `batch_id` marker and `settleUnspent` already express it.
- Taking committed money in paper mode as a paper spend: it would consume real credits while the money stays on the wallet.
