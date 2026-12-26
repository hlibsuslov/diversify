# Cross-chain strategies and baskets: what the owner sees and decides

Issue #63. Status: the owner decided Q1 to Q3 on 2026-12-19 (below, "Decisions for the owner"; ADR 0005). Built: the read-only
parts, the per-strategy switch, the proposal and its approval, the basket's "By chain" view, and a row's note with a "Use" button when
another option is cheaper. The sketches below are the design; ADR 0011 (2026-12-22) since made the per-strategy switch off for a new
strategy.

Binding rules this follows: `AGENTS.md` ("Money" 1 to 4, "Asset placement"), `docs/CHAIN_LANES.md` (invariants, phases 2 to 4),
`docs/adr/0002-asset-first-placement.md`. Nothing here changes a rule.

## Problem

The engine already runs one strategy over several chains (`docs/CHAIN_LANES.md`, phases 2 to 4 built): a deposit is split by lane
shares, the `cash` share stays where it landed, the rest is owed to the other lanes and moves through Relay only when the lane
needs it (an interval strategy shortly before its next buy, a `threshold` strategy when its pot plus what it is owed reaches the
minimum batch). On 2026-12-18 the panel showed the pieces, but not the whole (both switches are on by default since ADR 0005):

1. **The strategy does not say whether money can move at all.** "Pot by chain" shows "Owed to BNB Chain: $13.30 · ready to move"
   while the two switches (`crossChain.enabled`, `crossChain.autoLanes`) are off by default. The money will never move until the
   owner turns them on, and nothing on the strategy says so.
2. **The lanes are scattered.** A lane is a chain, a wallet, a share of the basket and its tokens. The share and the tokens are in the
   basket editor, the wallets in the Deposit tab, the pots in the overview. No place answers "what does this strategy do on Solana".
3. **Switching transfers on is one global step with a generic confirmation.** The owner turns on `autoLanes` for every strategy at
   once and never sees a concrete transfer (what, from which wallet, to which, how much, what fee, whose quote) before money moves.
4. **The basket is composed by asset, but nothing shows the result by chain** (where the engine put each asset, and what that costs
   in transfers), so the owner can't see that a 5% Ethereum leg makes every deposit pay a move.

## Principles

- **The owner picks the asset; the engine picks the chain** (ADR 0002). "By chain" is always a *view* of the engine's placement,
  never a manual per-chain picker. The only way an owner fixes a chain is choosing the issuer (whose token lives on given chains)
  or, if the owner decides so (Q2), pinning an item.
- **Switches are the owner's and re-checked before each signature** (Money rule 2). The panel shows their state everywhere money
  waits on them; it never turns one on as a side effect, and no API key scope can.
- **Less text, one line where one line does.** Each lane is one row; reasons live in tooltips or "details".

## 1. Composing a basket across chains

Flow (the asset picker is #65/#66; this only fixes what it must show for lanes):

1. Kind → asset → issuer (optional). The engine places it: `rankPlacements` picks the token and chain, the row shows a chain chip with
   the reason ("Solana · issuer's token · $3.9M pools · ~0.3% per buy").
2. Weight. The basket's **By chain** view (a toggle next to the list, read-only) groups the same rows by the engine's chain:

```
Desktop (basket editor, "By chain")
┌────────────────────────────────────────────────────────────────────────────┐
│ Gold and Visa                                        [ List | By chain ]  │
├────────────────────────────────────────────────────────────────────────────┤
│ ◆ Ethereum   60%   XAUt 40 · LINK 20                       home chain      │
│ ≡ Solana     30%   Vx 30                         moves ~0.2% of deposits   │
│ ◈ BNB Chain  10%   CAKE 10                       moves ~0.4% of deposits   │
│ $ Stablecoins 0%   stay where deposits land                                │
├────────────────────────────────────────────────────────────────────────────┤
│ A $10 deposit on Ethereum: $6 buys now, $4 waits to move (min $13.06).     │
└────────────────────────────────────────────────────────────────────────────┘

360 px
┌──────────────────────────────┐
│ Gold and Visa                │
│ [ List | By chain ]          │
│ ◆ Ethereum           60%     │
│   XAUt · LINK                │
│ ≡ Solana             30%     │
│   Vx · ~0.2% to move         │
│ ◈ BNB Chain          10%     │
│   CAKE · ~0.4% to move       │
└──────────────────────────────┘
```

   The cost per lane comes from `previewLanes` (the same arithmetic as Settings › Cross-chain › Basket across chains) for the
   strategy's typical deposit; it is advice and never changes a weight (as the liquidity profile).
3. A placement that no longer passes (re-check on a schedule, `docs/ASSET_PLACEMENT.md`) is flagged on its row with the better option.
   Whether the owner must accept the change or the engine follows on its own is **Q2**; the recommendation is "owner accepts".

## 2. How a strategy shows its lanes and wallets

The strategy overview gets two small blocks; the Deposit tab stays as it is (one QR per address).

- **Pot by chain** (exists): per lane, its pot and what is owed to it, with what it waits for. Under it, **one line on transfers**
  (built): whether money owed between chains can move now, and if not, which switch holds it, with a link to the switch.
- **Basket by chain** inside "All assets and basket history" (built): per lane, its share of the basket, its tokens, its wallet (short address, copy).

```
Desktop (strategy overview)
┌────────────────────────────────────────────────────────────────────────────┐
│ Pot by chain                                                               │
│ ◆ Ethereum                                                       $18.40   │
│ ≡ Solana                                                          $6.20   │
│   Owed to Solana: $40.00 · waiting for $50.00 minimum                      │
│ ◈ BNB Chain                                                       $0.00   │
│   Owed to BNB Chain: $13.30 · ready to move · from USDC on Ethereum        │
│ ⓘ Moves between chains are off: owed money waits.   Cross-chain settings › │
├────────────────────────────────────────────────────────────────────────────┤
│ ▸ All assets and basket history                                            │
│   Basket by chain                                                          │
│   ◆ Ethereum  60%  (XA)(LI)                                                │
│     Wallet 0x6F2c…8e47 ⧉                                                   │
│   ≡ Solana    30%  (VX)                                                    │
│     Wallet Hq3Tn…ZwD ⧉                                                     │
└────────────────────────────────────────────────────────────────────────────┘

360 px
┌──────────────────────────────┐
│ Pot by chain                 │
│ ◆ Ethereum          $18.40   │
│ ≡ Solana             $6.20   │
│   Owed: $40.00 · waits $50   │
│ ⓘ Moves between chains are   │
│   off: owed money waits.     │
│   Cross-chain settings ›     │
│ ▸ All assets and history     │
│   ◆ Ethereum   60%  (XA)(LI) │
│     0x6F2c…8e47 ⧉            │
│   ≡ Solana     30%  (VX)     │
│     Hq3Tn…ZwD ⧉              │
└──────────────────────────────┘
```

The transfers line, by state (the server's order: `startBlocker`, then the strategy's lifecycle, `engine/lane-funder.ts`):

| State | Line |
|---|---|
| `crossChain.enabled` off | Moves between chains are off: owed money waits. *Cross-chain settings* |
| `autoLanes` off (global) | Automatic lane transfers are off: owed money waits. *Cross-chain settings* |
| emergency stop on | Emergency stop: no move between chains starts. |
| strategy paused or closed | The strategy is not active: owed money waits. |
| on, paper (paper trading, or live not allowed) | Moves between chains: on, on paper. Fee ≤ 0.5% |
| on, live | Moves between chains: on. Fee ≤ 0.5% · $500 in transit · $1,000 a day |

"On, live" means real moves may start; the server still decides per transfer (money of a simulated deposit moves on paper).

The vault being locked is not shown here: it already holds every signature and the panel says so globally.

## 3. Where transfers are switched on, and their limits

Today (built, owner session only, never an API key): Settings › Cross-chain has `enabled` (bridging at all), `autoLanes` (lane
transfers without approving each), and the limits `maxBridgeFeePct` (0.5%), `maxInTransitUsd` ($500), `dailyTransferUsd` ($1,000),
with what live transfers use of the two caps. Starting a transfer re-reads every switch and cap in the same database transaction;
finishing one needs only live, the emergency stop off and an unlocked vault.

Proposed (needs the owner, **Q1** and **Q3**):

- A **per-strategy switch** "Move money between this strategy's chains" in the strategy's Settings tab (decided: on by default),
  shown only for a strategy with lanes. The funder starts a transfer only when the global switches *and* the strategy's are on.
  Turning it off holds new transfers of that strategy; started ones finish. Owner session only, like the global ones.
- Optional per-strategy caps (in transit, per day) under the switch, never above the global ones. Recommendation: not now; the
  global caps already bound the total, and one more number per strategy is more text than value until there are several strategies
  with lanes.

```
Strategy › Settings (360 px and desktop: one row)
┌──────────────────────────────────────────────┐
│ Moves between chains                  [ off ]│
│ Only USDT/USDC, only to this strategy's own  │
│ wallets. Limits: Settings › Cross-chain.     │
└──────────────────────────────────────────────┘
```

## 4. The confirmation before the first transfer

Recommendation (**Q1**): the first live transfer of each strategy is not started by policy. The funder, at the moment it would start
it, stores a *proposal* instead (the exact quote it read, already through `verifyRelayQuote`), and the owner approves it once, on the
exact numbers. Later transfers of that strategy start by policy, within the limits. A changed policy (any of the switches or limits,
already hashed as `policyHashOf`) or a new lane (a chain added to the basket) asks again.

```
Desktop dialog
┌──────────────────────────────────────────────────────────────┐
│ First move between chains                                    │
│ Gold and Visa across chains                                  │
├──────────────────────────────────────────────────────────────┤
│ Moves      40.00 USDC                                        │
│ From       ◆ Ethereum · this strategy's wallet 0x6F2c…8e47   │
│ To         ≡ Solana   · this strategy's wallet Hq3Tn…ZwD     │
│ Arrives    ≥ 39.88 USDC (floor) · about 4 s                  │
│ Fee        $0.06 · 0.15%      limit 0.5%                     │
│            Relay quote, 22:41 UTC · valid 10 min             │
│ Why now    Solana's next buy is in 20 min                    │
├──────────────────────────────────────────────────────────────┤
│ Later moves of this strategy run on their own within         │
│ your limits. You can turn them off in its settings.          │
│                              [ Not now ]  [ Approve move ]   │
└──────────────────────────────────────────────────────────────┘

360 px: the same rows stacked (label above value), buttons full width, Approve last.
```

Every figure is the stored quote's, with its source and time (AGENTS.md: facts carry their source and date). Approving re-runs the
checks before signing as today. Decided (ADR 0005): an expired quote can't be approved: the proposal ends with nothing sent, the
money is owed again, and a new proposal with a fresh quote follows. An unanswered proposal ends after 24 hours. "Not now" leaves the
money owed; the funder proposes again 6 hours later.

Where it appears: a "Needs you" item on Home and on the strategy (as a stopped transfer's Resolve does today), and a Telegram ping
under "Buy failed or skipped" (the category that pings). MCP may read the proposal, never approve it (Money rule 2).

## Options considered

| Option | For | Against |
|---|---|---|
| A. Global switch only (today) | built; simplest | the owner never sees a concrete transfer before money moves; one switch for every strategy |
| **B. Global switches + per-strategy switch + one approval of the first transfer (recommended)** | the owner sees exact numbers once per strategy and policy; later moves stay automatic, as the lane design needs | a proposal state and a dialog to build; the first move waits for the owner |
| C. Approve every transfer by hand (like manual bridges) | most control | breaks the lane design: money moves shortly before a buy, the owner is not there; deposits of $2 would ask dozens of times |
| D. Per-chain baskets picked by the owner | no transfers at all | ADR 0002 rejected chain-first; the owner would run one strategy per chain again |

For the basket: a manual "pin this chain" per item (Q2) versus the issuer as the only lever. The issuer is enough for most assets
(xStocks live on Solana); a pin helps only where one issuer's token is native on several chains with similar markets (USDC-like
issuers, Ondo on Ethereum and BNB Smart Chain).

## Risks

| Risk | Bounded by |
|---|---|
| The owner reads "ready to move" and expects a move that the switches forbid | the transfers line under "Pot by chain" (built) |
| An approval on stale numbers | the proposal stores the quote; approval re-verifies it; older than 10 min is refused and re-read |
| Approval fatigue (option C) | B asks once per strategy and policy |
| A per-strategy switch left on after the global one is turned off | the global switches still gate every start; the line says which one holds |
| A screen that suggests the owner picks chains | "By chain" is read-only and labelled as the engine's placement; changing a chain is choosing an issuer (or a pin, Q2) |
| The panel counts caps differently from the server | caps are read from the same bridge list as today (`transfer-model.ts`), with the server's definition |

## Decisions for the owner

Asked 2026-12-18 (#63). Answered 2026-12-19: Q1 B, Q2 flag and the owner accepts, Q3 the switch (on by default), no per-strategy
caps; both global switches on by default. Recorded in `docs/adr/0005-lane-transfers-on-by-default.md`.

- **Q1. The confirmation before a strategy's first transfer.** Today `autoLanes` is one global switch: the owner never sees a
  concrete transfer before money moves.
  - A: keep it so.
  - B: the funder does not start a strategy's first live transfer; it stores a proposal with the exact Relay quote (what, from and to
    which wallet and chain, amount, output floor, fee with its source and time). The owner approves once; later transfers of that
    strategy start by policy within the limits. A changed policy (`policyHashOf`) or a new lane asks again.
  - C: approve every transfer by hand. Breaks the lane design: a move is needed about 30 minutes before a buy, when the owner is
    usually not there.
  - Recommended: B.
- **Q2. An item's chain after a placement re-check.** When a re-check finds a better chain (a market thinned), does the engine move
  the item on its own, or flag it for the owner to accept? And may the owner pin an item's chain?
  - Recommended: flag and owner accepts (ADR 0002: the engine never changes an instrument on its own); no pin for now, since
    choosing the issuer already fixes the chain almost always.
- **Q3. A per-strategy switch.** Add "Move money between this strategy's chains" (owner only, off for new strategies; the global
  switches still apply), and per-strategy caps?
  - Recommended: the switch yes, and for the strategy that already has lanes only on the owner's word; per-strategy caps no, while
    the global `maxInTransitUsd` and `dailyTransferUsd` bound the total.

## Built in this branch (read-only)

- `apps/web/src/features/strategies/lane-gate.ts`: `laneMoveGate`, the panel's reading of whether a lane transfer may start (the
  server's `startBlocker` order, then the strategy being active, without the vault), with unit tests.
- `LaneMoves` (`lane-moves.tsx`): the transfers line under "Pot by chain", with the limits and a link to Settings › Cross-chain.
- `LaneMap` (`lane-map.tsx`): "Basket by chain" in the overview's basket details (wallet on its own line, so every row reads the same at 360 px): each lane's share, tokens and wallet.

- "By chain" in the basket editor (`basket-by-chain.tsx`, pure parts in `by-chain.ts`): a List / By chain toggle shown only for a
  basket that spans chains. Each chain with its share and its assets, each asset with the engine's reason (the placement line of the
  list view); each other chain with what moving its share costs for the typical batch arriving on the basket's chain, in the coin the
  strategies on it take: priced as the lane funder moves money (Relay, `LANE_RUNNABLE`; owed money pooled up to the smallest transfer
  within the fee limit), and marked "priced only" when no such route reaches the chain. Stablecoins stay where deposits land; one
  line on what stays and what is owed to other chains, and that owed money moves only with the cross-chain switches on. Read-only:
  no slider, no chain picker; the hint says a chain changes only with the asset or issuer. The lane preview
  (`/api/crosschain/lanes/preview`) now marks Relay routes executable, as the funder runs them.

Nothing turns a switch on, changes a limit or signs. Tests: `apps/web/test/lane-gate.test.ts`, `apps/web/test/basket-by-chain.test.ts`, `apps/web/e2e/mock/lane-moves.spec.ts`,
`apps/web/e2e/mock/basket-by-chain.spec.ts`.
Screenshots: `docs/media/cross-chain-ux/`, `docs/media/basket-by-chain/`.

## Built after the decisions (ADR 0005)

The per-strategy switch (Strategy › Settings), the proposal (a `PLANNED` lane transfer) with its dialog and "Needs you" item, the
owner's approval route and the gate before every signature, migration v22.

## Not built

A scheduled placement re-check that flags a saved basket by itself.
