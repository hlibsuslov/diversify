# Wallet model: a strategy is its wallets (design, awaits the owner)

> **Read with [ADR 0014](../adr/0014-wallet-pool.md)** (2026-12-22): strategies now lease wallets from a pool, which answers part of this text. What is
> written below is the state of 2026-12-19.

Status: proposal of 2026-12-19, partly built. Issue #12. Built since: lane wallets grouped under their strategy, the Attach note
(step 1), the wallet's assignment on `GET /api/wallets` (step 2, as `use`, ADR 0014). Not built: refusing a shared wallet in every
case (step 3; sharing stays possible when a wallet is named, unless the request says `shareWallet: false`). It starts from main `9ed6f66`, after #25 (no index-0 wallets at
setup, Wallets grouped by strategy, Unassigned with Attach and Sweep) and chain lanes phase 2 (a wallet per chain of a strategy).

## The model today

- **Wallet**: a chain, an address, a key source (`seed` with a derivation index, `imported`, `watch`, `contract` for a vault) and a
  role (`deposit` or `vault`). Keys and derivation paths never change once made.
- **Indexes.** Setup derives no wallet. New addresses start at index 1 (`FIRST_FREE_INDEX`, `engine/lane-wallets.ts`); an index
  ever handed out is never reused (`nextHdIndex`). Index 0 stays the address other wallet apps show for the phrase. Index-0
  wallets made by older versions ("Solana deposits") keep working.
- **Strategy → wallet.** `strategies.wallet_id`: one wallet, the primary lane. The panel derives a new address named after the
  strategy by default, or the owner picks an existing deposit wallet. Several strategies may share one wallet, each taking its
  `percentBps` of every deposit; nothing in the panel offers it any more, but the server allows it.
- **Lanes.** A strategy whose basket spans chains has a row per chain in `strategy_lanes`, the primary included. EVM lanes reuse
  the primary's account (one address on Ethereum and BNB Smart Chain); a Solana lane takes the same index when its address is free,
  else the next. A lane wallet belongs to its strategy alone: another strategy is refused on it (409 `lane_wallet_taken`), it can't
  be removed until that strategy is archived, and a strategy with lanes or with history can't move to another wallet (409 `wallet_locked`).
- **Deposits.** The monitor records every deposit on every wallet. `planDeposit` credits the enabled strategies of that wallet (a
  lane wallet: USDT and USDC only). A wallet with no enabled strategy keeps the money, recorded, uninvested; on a closed strategy's
  wallet a warning says so (`deposit.closed_wallet`). A strategy turned on later picks up deposits made since it was created.
- **Deleting a strategy** money went through is refused (409 `not_closed`) until it is closed, with a pot action (release,
  transfer, return to primary, send, convert, final investment). Bought tokens stay on the wallet.
- **Removing** an archived strategy, or a wallet only such strategies used, hides it everywhere and keeps its history (ADR 0029).
- **Wallets page** (`features/wallets/wallet-groups.ts`): by strategy, then Unassigned (a key, no strategy), watch-only, vaults.
  Empty index-0 wallets are hidden behind a switch. Unassigned cards offer Attach (moves a strategy without history to this
  address) and Sweep (send all to a strategy wallet or a saved address).

## What is still wrong

1. **Fixed (2026-12-22): lane wallets were listed as Unassigned**, with Attach and Sweep. `groupWallets` reads `strategy.lanes`: a lane
   wallet is listed under its strategy, a closed strategy's apart (`apps/web/test/wallet-groups.test.ts`).
2. **A shared wallet and lanes disagree.** A second strategy is refused on a wallet that is another strategy's lane, but a strategy
   that shares its wallet can later get lanes (the check runs only against strategies that already have them). Since 2026-12-24 the
   other strategy on that wallet can still be edited; before, every edit of it was refused with `lane_wallet_taken`. Whether a shared
   wallet may get lanes at all is still open.
3. **Attach doesn't invest what is already there.** A strategy picks up deposits made after it was created; a balance that was on
   an unassigned wallet before needs "Use wallet balance" (a one-time run). Since 2026-12-24 the Attach dialog says so.
4. **The Unassigned count** includes the hidden empty index-0 wallets (issue comment).
5. **Sweeping a token the receiving strategy doesn't pay with**: recorded on arrival, never invested, and Send doesn't warn
   (issue comment).
6. **Gas per wallet.** Every strategy wallet, and every lane wallet, needs its own native coin. With lanes a strategy needs gas on
   up to three chains. The batch refill (`gasTopUp`) covers it from token pots on EVM; the first deposit still needs coin sent.

## Options

**A. Keep the model, fix the edges.** Group by lanes, count only shown wallets, say what Attach does with an existing balance,
warn on Sweep. No server rule changes.

**B. One owner per wallet (recommended).** A wallet with a key belongs to at most one open strategy: as its primary or as a lane.
The lanes rule becomes the rule for every wallet. Existing shared wallets keep working as they are (grandfathered, listed as
"shared"); a new strategy can't be saved on a wallet another open strategy uses. The server computes each wallet's assignment
(`strategy`, `lane`, `shared`, `closed`, `unassigned`) and the panel and MCP show it, so they can't disagree.

**C. Shared address as an explicit option.** A strategy may name "shares deposits with" another; each takes its percent. It keeps a
feature that works but nobody uses, and every lane rule needs a shared-wallet variant (who splits a deposit, who pays gas, who may
sweep). Not worth it unless the owner uses it.

**D. One gas wallet per chain.** Native coin sent from one wallet to strategy wallets on the same chain when they run low. A new
money path (transfers between own wallets on a schedule), more transactions on Ethereum, and the batch refill already covers EVM
token pots. Out of scope; listed for the decision.

## Migration that never moves or strands funds

No step moves money on chain by itself, changes a key or a derivation path, or deletes a wallet row. Every step but the last two is
a code change that a revert undoes.

| Step | What | Reversible |
|---|---|---|
| 1 | Panel: group lane wallets under their strategy; count only shown wallets; Attach says a balance already there needs "Use wallet balance"; Sweep warns when the receiving strategy doesn't pay with that token | yes (UI) |
| 2 | Server: `GET /api/wallets` carries the assignment (above), computed from strategies and lanes; panel and MCP read it | yes (read-only field) |
| 3 | Server: a new strategy, or an edit that adds lanes, is refused on a wallet another open strategy uses (fixes 2). Existing shared pairs untouched | yes (a check) |
| 4 | Hide an empty index-0 wallet: kept, derived, recoverable; only the list hides it (exists) | yes |
| 5 | **Sweep** a wallet: an on-chain transfer, owner-confirmed each time, never automatic | **no** |
| 6 | **Close** a strategy (`CLOSE STRATEGY`) | **no** (exists) |

What must hold at every step:
- A wallet that holds credits of an open strategy (its pot, money owed to another lane) is never shown as unassigned and never
  offered for Sweep as spare money.
- Nothing is invested without a strategy's rules: Attach invests only new deposits, an existing balance only by a run the owner
  starts.
- An imported key is never removed by a migration: it can't be derived again.
- Deposits to any wallet are still recorded, whatever its assignment.

## Risks

- Step 3 makes some saves fail that work today (a second strategy on a used wallet). The message must name the other strategy and
  offer a new address.
- A grandfathered shared wallet keeps the old behaviour indefinitely; it needs to be visible as such so it isn't mistaken for a
  bug later.
- The assignment is computed: a strategy closed between two reads may show a wallet as its own for a moment. Sweep re-checks on the
  server (open credits on the wallet) before it is queued.

## Recommendation

B, built as steps 1 to 3. Step 1 first and alone: it fixes a screen that invites the owner to sweep a running strategy's money,
and needs no decision. Keep existing shared wallets working; don't build C or D unless the owner asks.

## Test plan

- Unit (`wallet-groups`): a strategy with lanes on Ethereum, BNB Smart Chain and Solana puts all three wallets under it, none in
  Unassigned; a closed strategy's wallet is "closed"; an empty index-0 wallet is hidden and not counted.
- e2e (mock): a multi-chain strategy's lane wallet card offers no Sweep or Attach; Attach on a wallet with a balance shows the
  "Use wallet balance" line.
- Server: assignment of every wallet kind; a new strategy on a used wallet is refused, a grandfathered pair still saves; an edit
  adding lanes to a strategy on a shared wallet is refused with a message naming the other strategy.
- Money: Sweep of a wallet with open credits of an open strategy is refused by the server; deposits to an unassigned wallet are
  recorded and credit nothing.

## Decisions for the owner

Asked 2026-12-19 (#12): one owner per wallet and what happens to existing shared wallets; a shared gas wallet; whether the server
refuses Sweep of money a strategy still counts as its pot.
