# New-strategy configurator (issue #62)

Status: decided, built in `feat/strategy-wizard`. Scope: the window that creates a strategy. A saved strategy's settings keep
their section rail as it is.

## Problem

Creating a strategy opens the saved strategy's settings: a rail of ten sections (General, Deposits, What to buy, When to buy,
Bought assets, then five tuning groups) and a "Next: …" button at the bottom of each of the first five. Create is in the footer
from the first screen. So:

- nothing says where you are or how many steps are left; the five required steps and the five optional groups look the same;
- "General" says nothing about what is in it (the name);
- Create saves without a read-back of what was chosen; an error is found only by pressing it;
- the "Next" button sits at the end of the content, at a different height on every step, and on a phone below the fold.

What must not change: the draft (autosave, restore), the fields, their defaults and their validation (money fields above all),
the jump to the first invalid group on a failed save, and the saved strategy's settings.

## Options

| | Stepper on top | **Numbered side rail** | One page with anchors |
|---|---|---|---|
| Where am I / how many left | yes | yes | only with scroll-spy |
| 360 px | 6 labels do not fit; dots only | the rail becomes the step select plus a progress bar | long scroll, the "left" count is lost |
| Optional groups | no place for them | a quiet "Optional" group under the steps | one more long block |
| Same layout as editing | no | yes: the rail the saved strategy uses | no (editing is per section) |
| Cost | new header strip, competes with the window header | reuses the rail and the select | brings back the long form removed on 2026-12-18 |

Also considered and rejected: blocking "Next" until a step is valid. The owner fills steps in any order and comes back; errors
are collected on the Review step and on the rail instead, so no step traps the owner.

## Decision

A **numbered side rail** for a new strategy, a **Review** step at the end, and the step navigation in the **fixed footer**.

- Steps: 1 Name, 2 Deposits, 3 What to buy, 4 When to buy, 5 Bought assets, 6 Review. "When to buy stocks" stays inside step 4,
  so the count does not jump when a basket with a stock is picked.
- Rail (desktop): a number in a circle per step; the current step is highlighted, a visited step with no error shows a check, a
  step with an error shows the alert mark. Under a divider, "Optional" lists Costs & fees, Each batch, Price protection, Trading
  venue, Limits without numbers; a changed one keeps the existing dot.
- Phone: above the step select a line "Step 2 of 6" and a six-segment bar. The select stays the jump control (it already marks
  "needs attention").
- Panel: a small "Step 2 of 6" over the step title (desktop), the fields, then Help and Reset as before. The in-panel "Next" goes.
- Footer: the status line (unchanged), then `Close` on step 1 or `Back` after it, and `Next: <step>` as the primary button. On
  Review the primary is `Create strategy`. An optional group's footer offers `Back` (to Bought assets) and `Next: Review`.
- Review: a flat list with dividers, one row per step: title, one-line read-back, and an `Edit` link; a step with an error shows
  its first message in red and `Fix` instead. One more row reads back the optional groups ("Defaults" or the changed ones). Under
  the list one line says whether it starts collecting or paused. Opening Review shows every error (as a first Save would).
- Create with errors (from Review) opens the first step with an error and focuses its field, as today.

## Screens

[Deposit token choices and the backend follow-up](deposit-tokens.md) cover the single-network controls below and the stablecoin limit across networks.

Desktop (dialog `max-w-5xl`):

```
+-----------------------------------------------------------------------+
| [o] New strategy                                                  x   |
|     Set aside part of each deposit and buy a basket on a schedule.    |
+--------------------+--------------------------------------------------+
| (v) 1 Name         | STEP 2 OF 6                                      |
| (2) 2 Deposits  <  | Deposits                                         |
| (3) 3 What to buy  |  Deposit address  [New address on Ethereum  v]   |
| (4) 4 When to buy  |  Share            [ 100 ] %                      |
| (5) 5 Bought assets|  Pay with                     Any token [ off ]  |
| (6) 6 Review       |  [ USDC on ] [ USDT on ] [ + Add token ]         |
|                    |  [ ] Also spend ETH                              |
| ----------------   |  Start collecting deposits             [ off ]   |
| Optional           |                                                  |
|   Costs & fees     |                                                  |
|   Each batch       |                                                  |
|   Price protection |                                                  |
|   Trading venue    |                                                  |
|   Limits           |                                                  |
+--------------------+--------------------------------------------------+
| Unsaved changes                         [ Back ] [ Next: What to buy ]|
+-----------------------------------------------------------------------+
```

Review:

```
| STEP 6 OF 6                                                      |
| Review                                                           |
|  Name            Blue chips . Economy                      Edit  |
|  ------------------------------------------------------------   |
|  Deposits        100% of USDC + USDT deposits              Edit  |
|                  New address on Ethereum                         |
|  ------------------------------------------------------------   |
|  What to buy     (!) Choose a basket.                       Fix  |
|  ------------------------------------------------------------   |
|  When to buy     Each deposit                              Edit  |
|  Bought assets   Send to Cold storage (Ledger)             Edit  |
|  Optional        Defaults                                        |
|  Starts paused.                                                  |
| 1 field needs attention                 [ Back ] [ Create strategy ] |
```

Phone, 360 px (the window fills the screen):

```
+------------------------------+
| [o] New strategy          x  |
+------------------------------+
| Step 2 of 6                  |
| ===== ===== ---- ---- ---- ---|
| [ Deposits             v ]   |
|                              |
| Deposits                     |
|  ...fields...                |
+------------------------------+
| Unsaved changes              |
| [   Back   ] [ Next: What..] |
+------------------------------+
```

## Risks

- e2e tests that pressed Create on any step now reach it through Review: a helper `createStrategy(dialog)` opens Review and
  presses Create, so each test keeps its intent.
- The step is not part of the draft: a restored draft opens on step 1 (the rail shows which steps hold errors).
- Opening Review marks all errors at once, also on steps not visited yet; the alternative (only visited ones) would let Create
  surprise the owner with a skipped step.
- Long Ukrainian labels in the footer at 360 px: the two buttons are halves and wrap, as the Close/Save pair does today.
