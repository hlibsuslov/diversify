# Basket editor: "Edit basket" / "New basket"

Status: tasks 1 to 3 built 2026-12-25; task 4 (phone strip, filters, polish) not built. Scope: the one window `apps/web/src/features/baskets/basket-dialog.tsx` opens, in the panel only. No
server, contract, money rule or saved field changes: `BasketInput` and what Save sends stay byte for byte.

Mock-up (static HTML, the panel's tokens, light and dark) and before/after screenshots were handed over with this document; they
are not in the repository. Frames named below (`d12`, `d12-open`, `d55`, `d-new`, `d-problem`, `d1024`, `m-list`, `m-open`,
`m-summary`) are frames of that mock-up.

## Problem (measured on the dev mock, 2026-12-25)

| | 1440 × 900 | 360 × 780 |
|---|---|---|
| Where the first token row starts | about 670 px of 900; **1 row** in view | below the fold; **0 rows** in view |
| Height of one row | 53 px, 85 px with its notes line | about 170 px |
| A 60-token basket, scrolled | 6.5 rows in view | about 3 rows in view |
| "What your strategies buy next", stock note, "Add tokens…" | after the last row: 60 rows down | the same |

Why:

- Name, sector, description and base network are rarely changed in a saved basket, and take 370 px above the weights.
- The header's subtitle, "Typed weights are pinned…", "Choose each token's network in its row" teach on every visit.
- A row says its chain two or three times (the network select, the chain chip, the "Ethereum 55%" line) and spends a second
  line on chips that say "all is well" for most tokens: "Compare chains", "Deep · up to $100+", "Stock", "AAPL · xStocks",
  "+ AAPLx · xStocks".
- Every row is six to nine tab stops; 60 rows are about 450.
- The weight bar gives each of 60 tokens its own colour: no segment can be read.
- The basket's verdict is split over five places: the total (sticky), the "Ethereum 55% · 1 token not measured" line, the By chain
  view (another screen), the batch field (floating right), the effect on strategies (after the rows).
- On a phone the sticky total covers the List / By chain switch and the top of the first row.

## Goals

1. The weights are the window: at 1440 × 900 a 12-token basket shows whole, a 60-token one at least 12 rows; on a phone 7 rows.
2. One line per token. A token with nothing to say shows only what it is, where, what a buy costs and its weight.
3. What needs a look is found by scanning one column, and by one filter.
4. The basket as a whole (total, chains, batch, what strategies buy next, notes) is one block, always in view on a desktop.
5. Asset placement order holds (AGENTS.md): what, then asset, then issuer; the chain is shown as the engine's choice with its
   reason, and changing it is changing the asset's token.
6. Nothing the window does today is lost (inventory below).

## Options

| | A. Table + inspector pane | B. One column, details fold into the row | **C. Ledger + basket rail, details fold into the row** |
|---|---|---|---|
| Idea | dense table left, the selected token's details in a right pane | dense table over the whole width; basket facts above and below | dense table left; right rail is the basket (total, chains, batch, next buys); a row opens under itself |
| 3 tokens | pane mostly empty or shows the basket, then switches | 1200 px of table for 3 lines | balanced: short list, full rail |
| 12 tokens | good | good, basket facts still above/below | good, everything in view |
| 60 tokens | best for browsing with arrows | good; basket facts 60 rows away | good; basket facts stay in view |
| Keyboard | arrows move a selection; a second focus area | plain disclosure | plain disclosure; arrows move between weights |
| Screen reader | selection and a live pane to announce | list + `aria-expanded` | list + `aria-expanded`; rail is a labelled region |
| 360 px | a second navigation level (list, then a token screen) | natural | natural; rail becomes a "Summary" strip |
| Cost | new selection state, two modes of one pane | least code | new rail; rows as in B |

**Chosen: C.** The two things needed on every visit, the weights and the basket's verdict, are both always in view; what is
needed rarely opens where the eye already is. The same structure folds to a phone without a second level, and it needs no
selection state. A loses because the inspector and the basket summary compete for one pane; B because the summary stays 60 rows
away and the wide window is wasted.

## Layout

Desktop, from 1024 px (`d12`, `d55`):

```
┌ Edit basket                                             ✓ Draft saved   ✕ ┐  header 53
│ Name [..............................]  Sector [.......]  Base network ◆ Eth │  fields 76
│ Tokens 12 of 60  [Find in basket] [⚠ 2 need a look]   $ · Find · + Add   │┌ rail 312 ───────┐
│   Asset                Chain      One buy        Weight      ⑂ Split equally││ Total 100% ✓     │
│ › XAUt Tether Gold     ◆ Ethereum ● Deep · 0.35% ─o──── [ 15 %] 🔒 ⋯       ││ ▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇  │
│ › UNI  Uniswap         ◆ Ethereum ⚠ Fee needs a $25+ buy    [  8 %] 🔓 ⋯   ││ ◆ Ethereum  40%  │
│ ⌄ NVDAx Stock · xStocks +1  ≡ Solana ● Deep · 0.12% ─o── [ 12 %] 🔒 ⋯      ││ ≡ Solana    39%  │
│     Where it is bought │ Cost of one buy │ If NVDAx can't be bought · Token ││ Typical batch    │
│ …                                                                           ││ Next buys · notes│
├────────────────────────────────────────────────────────────────────────────┴┴─────────────────┤
│ save problem / "Every row needs a share to save."        Discard  Close  Save basket │ footer 68
└───────────────────────────────────────────────────────────────────────────────────────┘
```

Measurements (CSS px; the root font is 17 px):

- Window: `Modal size="xl"` with `contentClassName="sm:max-w-7xl"` (1360 px, was 1224), `max-h-[90dvh]`. Body padding 24.
- Header: title `text-lg font-semibold`, no visible subtitle (kept as the dialog's `sr-only` description). 18 / 10 px above / below.
- Fields row: grid `minmax(0,1fr) 220px auto`, gap 16; labels above (`text-sm text-muted-foreground`), inputs `size="xl"` (44).
- Panes: grid `minmax(0,1fr) 312px`, gap 20. The ledger scrolls; the rail scrolls on its own if it is taller. The Modal body
  itself no longer scrolls on a desktop (`bodyClassName="overflow-hidden"`); on a phone it is the one scroller as today.
- Toolbar: 44 high, sticky with the column header. Buttons `size="sm"` (32).
- Column header: 30 high, `text-xs text-muted-foreground`, bottom border.
- Row: **40 high**, one line, controls `control-dense` (32), 1 px separator at 60% of `border`. Hover and focus-within tint the
  line `bg-muted/70`; an open row and its details share `bg-muted/45` and a `rounded-lg` shape.
- Row grid, gap 10: `24px | minmax(0,1.5fr) | 108px | minmax(0,1fr) | minmax(72px,150px) | 86px | 32px | 32px` =
  expander, asset, chain, one buy, slider, percent, pin, menu.
  - More than 12 rows: the slider column becomes a 6 px proportion bar (share of the largest weight), `minmax(48px,110px)`;
    the slider is then in the row's details.
  - Window narrower than 1120 px (container query on the dialog, frame `d1024`): the slider column is dropped, the chain
    column is 100 px, the rail 264 px, the row details stack in two columns.
- Rail: `bg-muted/60 rounded-xl p-4`, blocks 14 px apart, a 1 px `border` rule between blocks. No border on its edge.
- Row details: grid `minmax(0,1.45fr) 230px minmax(0,1fr)`, gap 24, padding `6 16 16 40` (aligned with the asset column).
- Footer: unchanged (`control-form` buttons, message on the left).

Result on the mock-up: 12 rows show whole at 1440 × 900 (was 1); 12.5 of 55 (were 6.5); 7.5 on a phone's first screen (were 0).

### Fields row

- **Name** (required, 60) and **Sector** (40, the datalist of used sectors) as today.
- **Base network**. New basket: the segmented choice Ethereum / BNB Chain / Solana and the "Test networks" fold, as decided in
  #66, in the third cell; under 1120 px it wraps to a second line. Saved basket: icon, name and "· fixed"; "Fixed once the basket
  exists" stays as its description (`aria-describedby`, `title`).
- Changing it on a new basket still empties the rows' tokens and keeps their shares.
- **Description** leaves this row: it is the last block of the rail ("Add a description" until there is one; the text, two lines
  clamped, with an edit button; the textarea opens in place, 300 characters).

### Row (one line)

| Cell | Shows | Is |
|---|---|---|
| Expander | chevron | button, `aria-expanded`, `aria-controls`; none on the stablecoin row and on a row without a token |
| Asset | icon, **symbol**, then muted: crypto name, or `kind · issuer` for a stock, ETF or commodity token ("Stock · xStocks"); one flag in warning tone ("not in top 1000", "held as WBNB", "Halted", "not on the issuer's list"); `+1 fallback` outline badge | text; the symbol and name open the details too. Empty row: a dashed "Choose token" button (opens the single picker) |
| Chain | chain icon + short name | text, never a control: the engine's choice |
| One buy | one line, the first that applies (see "Row status") | button that opens the details |
| Weight | slider (≤ 12 rows, wide window) or proportion bar; percent box | `Slider` out of the tab order (`tabIndex={-1}`, still a labelled slider); `WeightInput` as today |
| Pin | lock / open lock | `PinButton` as today, with its tooltip |
| Menu | ⋯ | `RowMenu`: Replace…, Add alternative, Check contract ▸, Other network…, Remove |

The stablecoin row: icon, "Stablecoins", no chain, "stay where deposits land" in the One buy cell, weight, pin, menu (Remove).

### Row status: the One buy cell

A pure function `rowStatus(...)` in `features/baskets/row-status.ts` (new, unit-tested) picks **one** line; the rest is in the
details. Order:

1. the token fails a placement rule: the rule's own words, warning tone with the alert icon ("Fee needs a $25+ buy", "No
   market", "Too costly: 1.2%", "Halted by the issuer"); liquidity grade `none` with a status of its own uses that status's
   label in danger tone ("No market here", "Can't sell back");
2. liquidity advice `above_limit`: "Can't take $96 a buy", warning;
3. the same issuer is cheaper on another chain: "Cheaper on Solana", warning;
4. advice `above_comfortable` / `below_fee_minimum`: "Costly at $96 a buy" / "Too small for the fee", warning;
5. not known yet: "Measuring… · #2 in queue", "Not measured", "Outdated · 3d", "Market closed", "Couldn't check", muted with the
   grey (or info) dot; "Not recommended yet: …" keeps its text in the details;
6. all well: grade dot, grade and the cost of this buy: "● Deep · 0.35%", "● OK · 0.52%".

Tones 1 to 4 count as "needs a look". While the answer is on its way the cell is a 16 px skeleton. Rows out of sight still ask
nothing (`useOnScreen`), and a dragged weight still asks once it holds still.

### Row details (`d12-open`, `m-open`)

Opens under the row; several may be open. Three blocks:

1. **Where it is bought.** One sentence, the engine's reason: chain icon and name + today's placement line ("Cheapest place:
   about $0.03 (0.12%) per buy", "Cheaper on …", "Not recommended yet: …", the failed rule). Then `ChainComparison` inline (it
   was a popover): every chain and issuer, cost, "Engine's choice · this row", "Use", the folded ones, the legend. Under it the
   "same company on your chain" offer with its "Use" button when there is one.
2. **Cost of one buy.** The liquidity ladder as a table (it was the chip's popover): $10 / $100 / $1K / $10K, this buy's row
   bold, "tested up to", "checked …", pools and volume as context, the market-maker note, the no-fill advice, and the row's
   liquidity advice in full ("Can't take $96 per buy: lower its weight or add another issuer").
3. **If {symbol} can't be bought** (not for stablecoins): the alternatives as chips with their remove button, the one-click
   issuer fallbacks as dashed buttons, "Add alternative" (off at the limit, with "Up to 3 alternatives for one token."), one
   line "Bought only while {symbol} can't be; counts toward its weight.". Then **Token**: kind badge, ticker, company, issuer,
   every flag in words, and the actions Replace…, Check contract, Remove.

Under 1120 px the slider is the first line of the details, with "$24 a buy" beside it.

### Rail: the basket

Top to bottom; a block with nothing to say is not drawn.

1. **Total.** "Total **100%** ✓" (`aria-live="polite"`; success tone only when every row has a share). On the right "Pinned
   27%" and, in warning tone, "2 rows at 0%". Under it, when it applies, "Unpinned to make room: AAVE".
2. **Bar.** 12 px high, one segment per row, grouped and tinted by chain (`allocationColor` of the chain's place in the list,
   alternating 44% / 62% so neighbours part), stablecoins grey. Pointing at a segment tints its row, a click moves the focus to
   its weight, as today. No numbers inside: the list below has them.
3. **Chains** (what "By chain" showed): per chain a swatch, icon, name, the cost note ("home chain", "~$0.09 to move", "priced
   only: no route runs here yet", "can't move within the fee limit" in warning tone) and the share; "Stablecoins" last. Shown for
   one chain too (one line).
4. **Typical batch, USD** with its field (default from the strategies, invalid state, the hint for screen readers). Under it
   one line: the batch limit ("Comfortable up to a $3.3K batch, limited by UNI", "AAPLon doesn't fill at this batch", "2 tokens
   not measured yet"), then for a basket on several chains "$80 stays on Ethereum, $110 is owed to other chains." with "Owed money
   moves only with cross-chain transfers on, when a chain needs it." as today. "Costs unavailable: …" on a failed preview.
5. **What your strategies buy next** (saved baskets with a strategy): `BasketEffect` as today, then "Applies from the next
   batch. A removed token stays in past results; its unsigned buys go back to the pot.".
6. **Notes**: stocks note (mixed / stocks only), Jupiter pace note, "A basket holds up to 60 items." when full.
7. **Description.**

### Toolbar

"Tokens **12 of 60**" · "Find in basket" (from 13 rows) · "2 need a look" (when any) · spacer · "Stablecoin share" (off when the
basket has one) · "Find an asset" · "Add tokens…" (outline; the window's one primary button is Save). "Split equally" sits in the
column header over the weights, with its confirmation when weights are pinned. A failed lookup shows "Couldn't check every
asset. Retry" as one line under the toolbar.

- "Find in basket" filters the rows in view by symbol, name, ticker or issuer; nothing is removed or reordered. With a filter
  on: "4 of 55 shown · Show all".
- "N need a look" is a toggle (`aria-pressed`) that keeps only rows whose status is tone 1 to 4 or whose weight is 0%.

## States

| State | What shows |
|---|---|
| New, no tokens (`d-new`) | no toolbar, no column header; a dashed panel: "No tokens yet" / "Pick what to buy. The engine picks where." / Find an asset · Add tokens… (both outline: Create stays the one primary). Rail: "Total 0%", batch field. Create is off, footer: "Add at least one token to buy." |
| 1 token | one row at 100%; removing is off ("Remove" disabled) as today |
| Row without a token (base network changed, or an old draft) | "Choose token" button in the asset cell, weight kept; after a refused save the button is `aria-invalid` and scrolled to |
| A row at 0% (`d-problem`) | its box gets the warning border; rail "N rows at 0%"; footer "Every row needs a share to save."; Save off and described by it |
| Pin released by an edit | rail "Unpinned to make room: …", as today |
| Loading placement or liquidity | skeleton in the One buy cell; rail limit line waits |
| Lookups failed | "Couldn't check every asset. Retry" under the toolbar; cells say "Couldn't check" |
| Measuring / queued / outdated / market closed | muted status in the cell; rail "N tokens not measured yet" |
| Fails a rule / no market / over the batch | warning or danger status; counted in "need a look"; rail names the token that limits the batch |
| Stock with fallbacks | "+1 fallback" badge on the line; chips and one-click issuers in the details |
| Basket on several chains | chain column and rail Chains; split sentence under the batch |
| Full (60) | "60 of 60"; Add tokens, Find an asset, Stablecoin share off with the reason as `title`; rail note |
| Used by strategies | rail "What your strategies buy next" + the "applies from the next batch" line |
| Draft: restored / saved / saving | header, right of the title, as today |
| Draft: found / stale / other tab / couldn't keep | `DraftNotice` as the first line of the body, over both panes (`d-problem`) |
| Save refused | footer, left: the message and, for one strategy, its link ("Add the address in the strategy"); the field at fault focused; name missing marks Name |
| Saving | Save `loading`; a second press sends nothing |
| Second chain | the existing question before the save; unchanged |
| Read-only | the window has no read-only mode today and gets none; a saved basket's base network is the only fixed field |

## Copy

Kept as they are: every string not listed here. New or changed (keys under `baskets.editor.*` unless a key is given):

| Where | English | Ukrainian |
|---|---|---|
| toolbar title | Tokens | Токени |
| column | Asset | Актив |
| column | Chain | Мережа |
| column | One buy | Одна покупка |
| filter | Find in basket | Знайти в кошику |
| filter on | {shown} of {count} shown | Показано {shown} з {count} |
| filter on | Show all | Показати всі |
| filter empty | Nothing matches | Нічого не знайдено |
| toggle | {count} needs a look \| {count} need a look | {count} потребує уваги \| {count} потребують уваги \| {count} потребують уваги |
| toolbar | Stablecoin share | Частка в стейблкоїнах |
| empty | No tokens yet | Ще немає токенів |
| empty, second line | `baskets.finder.desc` (Pick what to buy. The engine picks where.) | as is |
| expander label | Details of {name} | Деталі: {name} |
| badge | +{count} fallback \| +{count} fallbacks | +{count} запасний \| +{count} запасні \| +{count} запасних |
| asset flag | not in top {n} | не в топ-{n} |
| asset flag | held as {wrapped} | зберігається як {wrapped} |
| status | Cheaper on {chain} | Дешевше в {chain} |
| status | Can't take {buy} a buy | Не вміщує {buy} за покупку |
| status | Costly at {buy} a buy | Дорого при {buy} за покупку |
| status | Too small for the fee | Замало для комісії |
| details | Where it is bought | Де купується |
| details | `liquidity.cost` (Cost of one buy) | as is |
| details | If {name} can't be bought | Якщо {name} не вдається купити |
| details | Bought only while {name} can't be; counts toward its weight. | Купується, лише коли {name} купити не можна; входить у його вагу. |
| details | {usd} a buy | {usd} за покупку |
| menu | Replace… | Замінити… |
| menu | Other network… | Інша мережа… |
| rail | Total | Разом |
| rail | {stays} stays on {chain}, {owed} is owed to other chains. | {stays} лишається в {chain}, {owed} належить іншим мережам. |
| rail | Add a description | Додати опис |
| fields | fixed | фіксована |
| phone strip | Summary | Підсумок |
| phone strip | {count} chain · {usd} batch \| {count} chains · {usd} batch | {count} мережа · раунд {usd} \| {count} мережі · раунд {usd} \| {count} мереж · раунд {usd} |

Removed from the screen, with the reason:

| String | Reason |
|---|---|
| `baskets.dialog.description` (header subtitle) | says what the window shows; stays as the dialog's hidden description |
| `baskets.dialog.weightsHint` | the pin's tooltip says it where it applies; the rail names every released pin |
| `baskets.dialog.rowNetworkHint` | rows no longer carry a network control |
| `baskets.dialog.includedNetworks` | the rail's Chains list |
| `baskets.dialog.emptyShare` | said twice; the footer's "Every row needs a share to save." stays, tied to Save |
| `baskets.byChain.view` / `list` / `byChain` | no switch: the content is always in the rail |
| `baskets.byChain.deposit` | replaced by the shorter split sentence above |
| `baskets.byChain.engine` | the details' "Where it is bought" sentence says it per token |

## Inventory: where everything goes

Frequency: E every visit, O often, R rarely.

| # | Today | Freq. | New place |
|---|---|---|---|
| 1 | Title "Edit basket" / "New basket" | E | header |
| 2 | Subtitle | E | hidden description |
| 3 | Draft status (restored, saved, saving, failed) | O | header, unchanged |
| 4 | Draft notice (found, stale, other tab, couldn't keep) and its actions | R | first line of the body |
| 5 | Name, with the "Give the basket a name." error | R (E for new) | fields row |
| 6 | Sector with suggestions | R | fields row |
| 7 | Description | R | rail, last block |
| 8 | Base network: choice, test networks fold, fixed text | E for new | fields row |
| 9 | "Included networks" | E | rail Chains |
| 10 | "Weights · 5 of 60" | E | toolbar "Tokens 5 of 60" |
| 11 | Split equally, with its confirmation | O | column header |
| 12 | Weight bar: segments, hover highlights the row, click focuses it | E | rail bar, by chain, same hover and click |
| 13 | "Total 100.00% ✓" | E | rail Total; phone strip |
| 14 | "Pinned 40%", "1 row at 0%", "Unpinned to make room: …" | O | rail, under Total |
| 15 | List / By chain switch | R | removed: its content is the rail's Chains block |
| 16 | By chain: chain shares, move cost, "home chain", "stay where deposits land", deposit split, switches line, "Costs unavailable" | R | rail Chains + lines under the batch |
| 17 | By chain: each asset with its share and reason | R | each row (share, One buy cell, details) |
| 18 | Typical batch field | O | rail |
| 19 | "Ethereum 55% · Solana 30%" + batch limit line | E | rail Chains + line under the batch |
| 20 | "Couldn't check every asset." Retry | R | under the toolbar |
| 21 | Column headers | E | new column header |
| 22 | Row colour dot | E | removed: the bar is tinted by chain; hover links row and segment |
| 23 | Row token select (search in the row's chain) | R | menu / details "Replace…" (the same picker dialog); "Choose token" on an empty row |
| 24 | Row network select | R | chain cell is text; menu "Other network…" starts a fresh token choice on that chain, as today (see open question 1) |
| 25 | Slider | O | row (≤ 12 rows, wide) or details |
| 26 | Percent box (Enter or blur commits, comma, revert) | E | row |
| 27 | Pin, with tooltip | O | row |
| 28 | Row menu: Add alternative, Check contract, Remove | O | row menu, plus Replace… and Other network… |
| 29 | Chain chip in the notes line | E | removed (the chain cell) |
| 30 | Placement line and the comparison popover with "Use" | O | One buy cell (short) and details block 1 (inline) |
| 31 | "Same company on your chain" offer with "Use" | R | details block 1 |
| 32 | Liquidity chip and its table | E | One buy cell (grade) and details block 2 (table) |
| 33 | Liquidity advice line | R | One buy cell (short) and details block 2 (full) |
| 34 | Stock badge, ticker, issuer, Halted, Unlisted | E | asset cell (`kind · issuer`, flag) and details "Token" |
| 35 | "Not in top 1000", "thin liquidity", "held as WBNB" | R | asset cell flag (the first) and details "Token" (all) |
| 36 | Alternatives chips with remove | R | "+N fallback" badge; details block 3 |
| 37 | One-click issuer fallbacks | R | details block 3 |
| 38 | Row hover / focus highlight | E | same |
| 39 | Tighter rows from 9 tokens | E | not needed: every row is 40 px |
| 40 | Add tokens…, Find an asset, Keep a share in stablecoins | O | toolbar (and the empty state) |
| 41 | Token picker (many), row picker, alternative picker, asset finder, their toasts | O | unchanged dialogs |
| 42 | Stocks note, Jupiter pace note, "holds up to 60" | R | rail Notes |
| 43 | "Give every row a share…" under the rows | R | removed (duplicate of 46) |
| 44 | "Applies from the next batch…" | E for saved | rail, under next buys |
| 45 | "What your strategies buy next" | E for saved | rail |
| 46 | Footer: save problem with its strategy link; "Every row needs a share to save." | R | footer |
| 47 | Discard (with confirmation), Close / Cancel, Save / Create | E | footer |
| 48 | Second-chain question, "Address not verified" toast, created / updated toasts | R | unchanged |
| 49 | Deep links `?edit=`, `?new=1&chain=&token=`, duplicate | O | unchanged |
| 50 | Rows out of sight ask nothing; one buy size for every picker (`BuyContext`) | n/a | unchanged |

New: the empty state, "Find in basket", "need a look", arrow keys between weights, the phone Summary strip.

## Interaction and keyboard

- Tab order of a row: expander, ("Choose token"), percent box, pin, menu. The slider is pointer-only on the line. 60 rows are
  about 240 stops (were about 450).
- In a percent box: `↑` / `↓` move to the box of the row above / below; `Enter` commits and moves down; `Esc` puts the saved
  value back; `Tab` commits. A row scrolled to by a key is brought into view under the sticky header.
- Expander, asset name and One buy cell open and close the details; focus stays on the control pressed. `Esc` inside the
  details closes them and returns focus to the expander (a second `Esc` is the window's).
- "Use" in the comparison replaces the row's token and keeps the details open on the new token.
- The window still does not close on an outside click once something was typed; Escape, Close and the cross do.
- Nothing appears only on hover: every action is in view or in the row menu.

## Responsive

- **≥ 1120 px of window**: as drawn.
- **1024 to 1119 px** (`d1024`): rail 264 px, no slider column, chain column 100 px, "Stablecoin share" as an icon button with
  its label for screen readers, details in two columns.
- **Under 1024 px, and phones** (`m-list`, `m-open`, `m-summary`): one column in the full-screen sheet `Modal` already gives.
  - Order: Name; base network (new basket only, full-width segments); the **Summary strip**; toolbar; rows.
  - Summary strip, sticky under the header, 58 px: "**100%** ✓ · 3 chains · $200 batch · Summary ⌄" and the bar. It is a
    disclosure: open, it shows the rail's blocks in the rail's order, then Sector and the fixed base network. A row at 0% or a
    refused name opens what it needs by itself.
  - Row, 60 px, grid `24px | minmax(0,1fr) | 78px | 36px`: icon; **symbol**, `+1`, a small chevron, and under it chain icon and
    name, grade dot and status (may truncate; the details have it whole); percent box (40 high); pin (36 × 40, the hit area
    extended to 44). The row menu's actions are in the details. Opening a row scrolls it under the strip; one row open at a time.
  - Toolbar: "Tokens 12 of 60", a search icon button (opens the filter field over the toolbar), "Add" (menu: Add tokens…, Find an
    asset, Stablecoin share).
  - Footer buttons keep their natural width, on the right; a save problem takes the line above them.
- 360 px is the narrowest: nothing scrolls sideways; long symbols truncate with their full text as `title` and accessible name.

## Accessibility

- Rows stay a list (`ul` / `li`), each `li` a group named by its token; the column header is decoration (`aria-hidden`), as
  today. Every control keeps a name of its own ("Weight of row 3, percent", "Pin the share of LINK", "More for LINK", "Details of
  LINK").
- The One buy cell's button is named "LINK: Deep, a buy costs 0.41%" or "UNI: Fee needs a $25+ buy": the dot and the tone are
  never the only signal; warning lines carry the alert icon.
- The chain is text with the icon `aria-hidden`.
- The rail is `aside` with the label "Basket summary"; Total is a polite live region; the bar keeps `role="img"` with the list
  of chains and shares as its label (the per-token list is the rows).
- The details are a region labelled by the row; headings are `h4`.
- "need a look" is a toggle button with `aria-pressed`; the filter is a search field with a result count in a polite live region.
- Focus: buttons a 3 px ring; fields change their fill (ui/README). Contrast pairs are the theme's; the proportion bar is
  decoration next to a number.
- Reduced motion: the details open without animation.

## Components

Reused as they are: `Modal`, `DraftNotice`, `DraftStatusLine`, `ConfirmDialog`, `AssetPicker`, `AssetFinderDialog`,
`WeightInput`, `PinButton`, `Alternatives`, `IssuerFallbacks`, `ChainComparison`, `SameCompany`, `BasketEffect`, `StockMixNote`,
`BasketNotes`, `SaveProblem`, `SegmentedControl`, `Slider`, `Skeleton`, `RetryLine`, `weight-math.ts`, `by-chain.ts`,
`basket-liquidity.ts`, `add-tokens.ts`, `use-typical-batch.ts`, `use-basket-deposit.ts`.

Changed:

- `basket-dialog.tsx`: split. The state and handlers of `Editor` go to a hook `use-basket-editor.ts` (no change in behaviour);
  the window keeps the shell. The three `basket-dialog.tsx` entries in `apps/server/test/code-rules/exceptions.json` go away.
- `basket-rows.tsx`: `WeightRowLayout` and `WEIGHT_COLUMNS` become the one-line grid; `RowMenu` gains Replace… and Other
  network…; `RowChainField` is deleted (its menu items move into `RowMenu`); `LiquidityAdviceLine` moves into the details.
- `row-placement.tsx`: `placementLine` stays; `CompareChains` (the popover) is deleted, `Comparison` renders inline in the
  details; `RowPlacement` is replaced by the row's status hook.
- `basket-chain-field.tsx`: the same control, laid out for the fields row; the hint and "Included networks" go.
- `basket-by-chain.tsx`: becomes the rail's Chains block (`CostNote`, the split lines); the per-asset list goes.
- `basket-places.tsx`: only `limitText` survives, as the line under the batch.
- `weight-bar.tsx`: a `groupBy="chain"` look for the editor (12 px, no labels); the baskets page keeps its own look.
- `liquidity-chip.tsx`: the ladder table is exported (`LiquidityTable`) for the details; the chip itself is untouched.
- `basket-form.ts`: a new basket starts with no rows (`rows: []`), and a draft with no rows is valid. `weight-math.ts` already
  handles it (`addRow` on an empty list gives 100%). Not a contract change: Save still needs at least one token. See open
  question 2.

New: `basket-rail.tsx`, `basket-row.tsx`, `row-details.tsx`, `row-status.ts` (pure, tested), `basket-toolbar.tsx`,
`basket-summary-strip.tsx` (phone).

Deleted: `TokenPicker` is no longer used in this window (it stays for the other four places).

## Tests

Unit (`apps/web/test`):

- `basket-form.test.ts`: the "new basket has two empty rows" and "a draft without rows is refused" cases change with
  `basket-form.ts`.
- New `row-status.test.ts`: every branch of the order above, the tone, the accessible sentence.
- `weight-math`, `basket-by-chain`, `basket-liquidity`, `chain-comparison`, `liquidity-chip`, `drafts`, `duplicate`: untouched.

End to end (`apps/web/e2e`): the helper `support/basket.ts` hides most of the change.

| File | Breaks because | Becomes |
|---|---|---|
| `support/basket.ts` | `pickToken` uses the row's combobox | adds through "Add tokens…", or "Choose token" / "Replace…" and the picker dialog; `basketRow`, `setWeight`, `weightOf`, `pinOf`, `removeRow` keep working; new `openRow(dialog, name)` |
| `basket-weights.spec.ts`, `drafts.spec.ts`, `duplicate.spec.ts`, `basket-strategy.spec.ts`, `second-chain.spec.ts`, `real/owner.spec.ts` | a new basket has no rows; tokens picked through the row | the helper; assertions on weights unchanged |
| `basket-networks.spec.ts` | the hint and the row network select | the same checks on the fields row; "Other network…" through the row menu |
| `basket-by-chain.spec.ts` | no List / By chain switch | the rail's Chains block: shares, "home chain", "to move", the split line; "a basket on one chain shows one line" |
| `chain-comparison.spec.ts` (first test) | `basket-places`, the "Cheapest place" button, a popover that closes | the rail lines; `openRow`, the comparison inline, "Use" changes the row and the details stay |
| `issuer-fallbacks.spec.ts` | fallbacks are in the details | `openRow` first; also the "+1 fallback" badge |
| `liquidity-chip.spec.ts` (editor parts), `liquidity-status.spec.ts` | the chip is the One buy cell | the cell's text; the table in the details |
| `basket-wide.spec.ts`, `basket-wide.mobile.spec.ts` | where "full", the Jupiter note and the total are | the rail / the Summary strip; "the total stays in sight" holds without scrolling; new: at least 12 rows in view at 1440 × 900, 7 at 360 × 780 |
| `basket-wide-asks.spec.ts` | the scroll container | the ledger pane; the limits asserted stay |
| `basket-strategy-address.spec.ts`, `token-picker.spec.ts`, `chain-lanes.spec.ts`, `mobile.spec.ts` | selectors of rows and of the add buttons | the helper and the toolbar |

New specs: keyboard (arrows between weights, Enter, Esc on details), "Find in basket" and "need a look" on the 60-token mock,
the empty state, no sideways scroll at 360 px with a row open, both themes without console errors.

## Work split

Four tasks; 1 first, then 2 and 3 side by side, then 4. Each ends with `pnpm ci:lint`, `pnpm -r typecheck`, `pnpm -r test` and
its own e2e files green, and a look at 1440, 1024 and 360 px in both themes.

**1. Ground (no visible change).** Owns: `basket-dialog.tsx`, new `use-basket-editor.ts`, `lib/i18n/en.ts` and `uk.ts` (adds
every key of the copy table; removes none yet), `exceptions.json`.
Moves `Editor`'s state and handlers into the hook and fixes its interface: `form`, `rows`, `entries`, `summary`, `ready`,
`batch`, `liquidity`, `advice`, `lookups`, `deposit`, row actions (`setWeight`, `togglePin`, `remove`, `pick`, `chooseChain`,
`addAlternative`, `removeAlternative`), basket actions (`addPicked`, `addFound`, `addCash`, `split`), `submit`, draft actions.
Accept: the window looks and behaves as before, every e2e spec passes untouched, `pnpm behavior origin/main HEAD` is clean, the
`Editor` exceptions are gone or smaller.

**2. Shell and rail.** Owns: `basket-dialog.tsx` (layout), `basket-rail.tsx`, `basket-toolbar.tsx`, `basket-chain-field.tsx`,
`basket-by-chain.tsx`, `basket-places.tsx`, `weight-bar.tsx`, `basket-notes.tsx`, `basket-form.ts` + its test;
e2e `basket-networks`, `basket-by-chain`, `basket-wide`, `drafts` (basket parts). Renders the rows through
`<BasketRows editor={…} />` and does not open `basket-rows.tsx`.
Accept: frames `d12`, `d-new`, `d-problem`, `d1024` match; nothing of inventory 1 to 20 and 40 to 49 is missing; the rail is in
view at any scroll of the ledger.

**3. Rows and details.** Owns: `basket-rows.tsx`, new `basket-row.tsx`, `row-details.tsx`, `row-status.ts` + test,
`row-placement.tsx`, `same-company.tsx`, `components/common/liquidity-chip.tsx` (export only); e2e `support/basket.ts`,
`basket-weights`, `issuer-fallbacks`, `chain-comparison`, `liquidity-chip`, `liquidity-status`, `token-picker` (editor parts),
`basket-strategy*`, `duplicate`, `second-chain`, `chain-lanes`, `real/owner`.
Accept: frames `d12-open`, `d55` match; a row is 40 px; inventory 21 to 39; a 60-token basket still asks placements only for
rows in view (`basket-wide-asks`); the keyboard table holds.

**4. Phone, filters, proof.** Owns: `basket-summary-strip.tsx`, the filter and "need a look" in `basket-toolbar.tsx` (after 2
is merged), e2e `mobile`, `basket-wide.mobile`, `basket-wide-asks`, the new specs, `docs/media/basket-editor/` screenshots,
`HANDOFF.md`, and the removal of the i18n keys that nothing reads any more, in both languages.
Accept: frames `m-list`, `m-open`, `m-summary` match; the row counts of "Goals" are asserted in a spec; the whole e2e set
(`--project=mock --project=mobile`) is green.

## Amendments after the design review (they win over the text and the frames above)

1. The bar is drawn at every width and in every state with a token (the frames `d1024` and `d-problem` miss it).
2. "Cost of one buy" starts with its own bold line, "This buy, $24 · 0.12%"; the ladder $10 / $100 / $1K / $10K follows plain. No
   "$100 · this buy $24".
3. The split line reads "{stays} stays on {chain}, {moves} goes to other chains." / "{stays} лишається в {chain}, {moves} піде в інші
   мережі." Nobody has to know what "owed" means here.
4. On a phone a row in warning or danger tone drops the chain's name (icon only, name for screen readers), so that the reason is read whole:
   "Fee needs a $25+ buy", not "Fee needs …".
5. When the asset cell is narrow the fallback badge shrinks to "+1" before the issuer's name is cut.
6. The phone's Summary chevron points up while it is open.

## Choices the owner may still turn

Built as proposed below; each is a small change to turn back.

1. **The row's network select.** It came with the 2026-12-19 refinement and HANDOFF still lists it against ADR 0002 ("the engine
   chooses where"). This design shows the chain as text and keeps the same action as "Other network…" in the row menu.
   Either confirm that, or drop the action (a token on another chain is then picked through "Replace…", the comparison's
   "Use", or "Add tokens…"), or ask for the select back on the line.
2. **A new basket opens empty**, with "No tokens yet", instead of two empty rows at 50%. It changes `initialForm` and what a
   draft may hold, nothing that is saved. Keeping the two empty rows also works with this layout.
3. **The bar is tinted by chain**, not one colour per token, and the rows lose their colour dots. With 60 tokens the per-token
   colours cannot be told apart; the chain split can.
4. **No List / By chain switch** (#63): what that view showed is always in the rail. Per-asset reasons are on the rows.
5. **The window grows to 1360 px** (from 1224) so that the rail does not cost the table its width.
