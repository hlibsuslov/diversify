# ADR 0029: removing a wallet, strategy or basket keeps its history

- Status: accepted. The owner asked for it on 2026-12-26: tidy up test strategies and old wallets, keep the portfolio of everything bought
- Date: 2026-12-26
- Scope: `apps/server/src/engine/removal.ts`, `apps/server/src/db/{db,store,erase-store}.ts` (schema v33), `PATCH /api/settings/history`,
  `GET /api/activity/names`, the panel's wallets, baskets, archived strategies and trading settings
- Keeps: ADR 0006 (money in a pot is not free), ADR 0014 (leases, an account is given out once), ADR 0020 (what a key is held to). No rule
  of `AGENTS.md` changes

## Context

- A basket could not be deleted while an archived strategy had it, and neither could a wallet that was a lane of one. An archived
  strategy itself could not be deleted at all.
- Deleting a wallet was a real `DELETE`, and the schema cascades: its strategies (a running one too), deposits, credits and
  purchases went with it, and with them their part of the portfolio.

## Decision

1. **Removing marks, it does not delete.** `removed_at` on `wallets`, `strategies` and `baskets`. In the store, `listX` and `getX` see only
   what is not removed, so lists, pickers, scans, the wallet pool, the vault, API keys and everything that trades never meet it.
   The history asks for `walletRecord(s)`, `strategyRecord(s)` and `basketRecord(s)` by name: portfolio, analytics, activity, deposit
   splits, traces, reconciliation, error reports and Telegram's messages about what happened. New code gets the safe side by default.
2. **What refuses.**
   - A wallet: a strategy that is not archived has it, as its own wallet or a lane's; money on it is in a strategy's pot; or
     something on it has not ended (a trade in any state before its last, a held deposit, a withdrawal, a move between chains as
     either end), or ended without proof: a swap, withdrawal, transfer or buy by hand that was given up and may still land. Its key is
     then erased, as before, so nothing may still need a signature.
   - A wallet that money is still sent to: a strategy that is not archived sends what it buys there, it is its chain's primary wallet,
     or a transfer to it has not landed (or was given up without proof). What arrives after the key is erased can be moved by nobody.
     This holds for a wallet whose key is here. A watched address has no key to erase: it is as reachable by its owner without the
     wallet, and the address book, by which anything is sent there, keeps it. Only what the wallet itself takes part in refuses then.
   - A strategy: money went through it and it is not archived yet, or one of its trades or transfers is not settled. A draft leaves
     nothing and is deleted for real.
   - A basket: a strategy that is not archived uses it. One that is closing still counts: its last buys settle by it.
   Everything that queues on a wallet reads the chain first, and the wallet can be removed meanwhile. So the row itself is refused in the
   same write (`Store.assertNotRemoved`: trades, withdrawals, sends, conversions, moves between chains, retries), and so is an approved
   transfer whose destination was removed.
   Blocks the scan left out do not refuse: the wallet's notes about them go with it, since nobody looks at that address any more.
3. **An address added again is the same wallet.** By key, by address or from a backup, the row comes back under its former id, with its
   history, its former strategies and the new key sealed under that id. An account of the recovery phrase is still never given out twice.
4. **`history.onRemove`: `keep` (the default) or `erase`.** The owner's session alone changes it, and while it is `erase` only the owner
   removes anything with a history. The dialog says which of the two will happen.
5. **Erasing weakens no limit and forgets no deposit.**
   - It is refused for 24 hours after the last trade, funding or transfer: the caps, the keys' limits and the bridge total count that day.
   - Every erased deposit leaves its wallet and transaction in `erased_deposits`: read again by a scan, it is credited to nobody. So does
     what our own buys, deliveries and lane transfers paid into a wallet of ours. The record that says it is no deposit is erased, and a
     scan more than a day behind, with `maxDepositAgeSec` above a day, would credit it to another strategy on that wallet.
   - A row without a name stays, with its leases: which strategies ever had a wallet is what bounds an API key. A key keeps the ids of
     deleted strategies through an edit, which can't show them; naming one in a request is still refused.
   - A deposit two strategies shared, and a move whose other wallet still has its history, stay until the last of the two is erased.
   - The books of what stays keep adding up. A move whose arrival is erased notes that it had been credited
     (`bridge_ops.arrival_erased`), written only when it had been: one that was paid and never credited is still a mismatch. The other pairs
     (a pot transferred to another strategy, a shared deposit, a withdrawal from two pots, a conversion) need no note: each side is counted
     from its own rows.

## Options considered

- **Copy what was bought into a table of its own on removal**: a second set of books that every total would have to join, and that could drift.
- **Move the cascade to `SET NULL`**: purchases would stay, but not who bought them, from which deposit or with what kept as stablecoins.
- **Archive wallets instead**: disabling one already exists, and it stays in the list, which is what the owner wants to be rid of.

## Consequences

- The database keeps the rows of what was removed; they are few and small.
- What was deleted before this version is gone: its rows no longer exist.
- Money left on a removed wallet is not watched. Its balance is still at the address, reached by the backup of its key.
