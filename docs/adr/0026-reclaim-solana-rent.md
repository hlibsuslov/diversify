# ADR 0026: The engine closes its own empty Solana token accounts and takes the rent back

- Status: accepted; the owner delegated the decision on 2026-12-25 ("decide yourself") and the orchestrator took it
- Date: 2026-12-25
- Scope: `apps/server/src/engine/{rent-reclaim,token-accounts,executor}.ts`, `PATCH /api/settings/reclaim-rent`, the panel's trading settings
- Builds the first half of P5 of `docs/design/solana-cheaper-buys.md` with a narrower rule (below). No database migration. The money rules
  in AGENTS.md stay as they are

## Context

Every Solana token account holds a rent deposit in SOL: 754,475 lamports (about 0.00075 SOL, $0.046) for a 165-byte account, measured on
2026-12-24 with `getMinimumBalanceForRentExemption`; 2,039,280 for one opened before 2026-09-03. A wallet that bought a token once and
sent it on keeps the empty account, and the deposit, for ever. The owner can already take it back by hand ("Close N token accounts",
`POST /api/wallets/:id/close-token-accounts`, kind `close_accounts`). This ADR lets the engine do the same by itself.

## Decision

**1. One setting, off by default, the owner's alone.** `settings.reclaimRent.enabled`, changed only through
`PATCH /api/settings/reclaim-rent` with the owner's session. It is not part of `PATCH /api/settings`, and an API key of any scope is
refused: it makes the engine sign live transactions nobody asked for one by one, so it is treated like the switches of Money rule 2.

**2. No second money path.** The engine queues the same `close_accounts` execution the button queues, marked `params.auto`. The same
state machine prepares, simulates, signs, stores, sends and follows it; the same driver builds it; the same guard
(`assertSafeCloseAccountsTx`) allows nothing but `CloseAccount` with the wallet as authority and as the destination of the rent.
Nothing is ever burnt or transferred, and there is no field that names another destination.

**3. What may be closed.** Everything the button requires (the wallet's own account, balance exactly zero, no withheld transfer fees, no
foreign close authority, no extension outside the known harmless ones, no strategy of the wallet that buys, pays with, keeps or is
delivered the token, no open buy, sale, transfer or sweep of it), read again from the chain when the transaction is built, and in addition,
for the automatic close only:

- not a payment coin: USDC, USDT, wrapped SOL (so nothing a move between chains or a deposit in them needs);
- not a token this wallet has ever received as a deposit: its account is an address somebody pays into;
- not a token this wallet bought, sold or sent in the last 7 days;
- no delegate on the account.

Closing and opening again returns nothing (the next buy locks the same rent) and costs the fee, so an account that will be needed soon
stays. The rule errs on keeping: what it leaves, the button still closes.

**4. Worth its fee.** Per wallet at most one transaction a day, of up to 20 accounts, and only when the rent it returns is at least 20
times its network fee (one account today returns about 150 times the 5,000-lamport fee; the rule matters when rent falls further,
SIMD-0437). The same test is made again on the transaction that is about to be signed.

**5. A live transaction like any other.** It is queued only in live mode with the vault unlocked and the emergency stop off. Before
the signature the executor checks again: this setting, live trading (server and panel), the emergency stop, the vault, the wallet. The
signed transaction is stored before it is sent and never signed again. Unlike the owner's own close, the automatic one obeys the
emergency stop.

**6. A deposit that lands in between loses nothing.** The token program refuses to close an account that holds tokens:
`process_close_account` returns `TokenError::NonNativeHasBalance` when the account is not wrapped SOL and its amount is not zero. Read on
2026-12-25 in all three programs, github.com/solana-program: `token/program/src/processor.rs`, `token/pinocchio/program/src/processor/close_account.rs`
(p-token, the one live since 2026-05-13) and `token-2022/program/src/processor.rs`, which also refuses withheld transfer fees
(`TransferFeeAmount::closable`). A transaction is atomic, so the whole close fails, the tokens stay, and the cost is one fee. A wrapped
SOL account is the exception (its close pays the SOL out to the destination, here the wallet itself), and it is never closed
automatically.

**7. The rent is not a deposit.** It arrives in a transaction the wallet itself signed, and the scan counts nothing in such a
transaction (`chains/solana/balances.ts`, `extractDeposits`). The execution has no strategy, deposit or credit, so reconciliation's
identity has no term for it. It is free balance of the wallet, as after the button. History shows it as the button's close, "Reclaimed account rent" with
the amount; its route reads "Rent back: close N empty token accounts".

**8. A close claims nothing.** The rent a close will return is not counted as the wallet's money in flight, for the owner's close and
the engine's alike (`engine/wallet-claims.ts`): while one waits, the free balance, forwards of bought SOL and the lost-block balance
comparison go on as if it were not there. Once its transaction is being made the wallet counts as in motion, so the rent on its way is
never compared as a lost deposit. An automatic close that has waited more than a day (the emergency stop, a locked vault) ends
unsigned, and the next daily look decides afresh.

## Consequences

- A forwarding wallet's accounts for tokens still in a basket stay open: P5's "close with the forward" (the strategy rule waived, the
  account reopened inside the next swap) is **not** built. It trades a fee per batch for a smaller float and needs the sweep guard to
  learn the close; that is a separate decision.
- `WithdrawExcessLamports` for accounts opened before September is not built either (P5: the instruction must be pinned from the
  program's source first).
- A wallet whose strategy takes any token keeps the accounts of every token that ever arrived there. The owner closes those by hand.
- The engine reads each Solana wallet's token accounts once a day while the setting is on: two RPC calls a wallet.
