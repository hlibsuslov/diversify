# 12. Layout and alignment

Why every element of the panel sits where it sits, and the tokens that hold it there. Paths are relative to
`apps/web/src`. Built in stage G on top of stages 01–11, 04a–04c and F.

## 0. The principle

1. **One axis.** The header's tabs are centered in the viewport (`app-shell.tsx`, grid
   `minmax(0,1fr) auto minmax(0,1fr)`). That center line is the axis of the product; **every page column is centered on
   it**. A page narrower than the frame never hugs the left edge.
2. **Inside a column, reading goes left to right.** Titles, section tabs, filters, labels, body text, list rows and form
   fields start at the column's left edge. Centering is for the column, not for the content inside it.
3. **Actions end the line.** An action that belongs to a line (page, section, row, notice, card, dialog) sits at the
   right end of that line, after the context the eye reads first. In a group of buttons the primary one is the rightmost.
4. **Centered only where nothing is read in sequence:** empty and error states, the auth/vault gate header (logo, one
   title, one line), loaders, "Show more", the chain-health line, the Customize Home button at the end of Home.
5. **Numbers align on their right edge** (`tabular-nums`) in lists and rows. A hero number in a stat tile is left-aligned
   under its label.
6. **The shell uses the frame edges, pages use their column.** Logo and account menu stay at the frame edges on every
   page so the shell never jumps between tabs; only the page column changes width, always centered.

## 1. Global system

### 1.1 Frame (`components/layout/frame.ts`)
`FRAME = mx-auto w-full max-w-[1440px] px-4 sm:px-6 lg:px-10` for the header, the kill banner and `<main>`. Gutters
16 / 24 / 40 px. Above 1440 the frame is centered and the sides stay empty.

### 1.2 Page columns (`PAGE` in `frame.ts`)
Every page wraps its content in exactly one; none sets its own `max-w-*`. Each is
`mx-auto flex w-full min-w-0 flex-col gap-6 md:gap-8`.

| Token | Max width | Used by |
|---|---|---|
| `PAGE.wide` | frame (1360 px at ≥1440) | Home, Strategies, Baskets, Tokens, Wallets |
| `PAGE.split` | 68rem | every `/settings/*` page via `SettingsPage` (nav 13rem + 3rem + content 52rem); below `lg` the chip bar and content share one 52rem column |
| `PAGE.feed` | 56rem | Activity (operations and system log) — to be applied when the Activity rework (stage E) is merged; it already centers a 56rem column |
| `PAGE.form` | 52rem | Destinations, Security |
| `PAGE.narrow` | 44rem | Help index and topics |
| auth `sm` / `md` | 24rem / 28rem | gates (`features/auth/auth-layout.tsx`, stage F) |

The e2e `layout.spec.ts` checks at 1440 and 1920 px that the first child of `main` has equal left and right margins.

### 1.3 Header
Logo left, tabs centered, privacy + account right. The `minmax(0,1fr)` side columns keep the tabs on the axis when the
account label is long; the label truncates (`max-w-[9rem]`). Phone: bottom tab bar, `main` keeps `pb-28` above it.

### 1.4 Page head row (`components/layout/sub-nav.tsx`)
- `PageHead({ nav, actions })` — pages with section tabs (Strategies, Baskets, Tokens). Tabs left on their hairline,
  page actions at the right end of the line (`size="lg"`, primary rightmost). On phones the actions take their own row
  under the hairline, right-aligned; two actions become equal halves. Nothing sits between the tabs and their line.
- `PageHeader({ back, title, description, action })` — a sub-page: back link, title with one muted line under it, the
  page action at the right end of the title's line (Destinations: Add destination).
- An empty page shows its primary only in the empty state, not also in the head row (Strategies, Baskets, Destinations).
- `Toolbar` remains, deprecated, only for screens not yet moved (Activity).
- Pages without tabs and without a page action (Home, Wallets) have no head row.

### 1.5 Vertical rhythm
`main`: `pt-6 md:pt-10`, `pb-28 md:pb-16`. Page blocks `gap-6 md:gap-8` (the `PAGE` gap); head row → first content is that
gap. Section head → surface 12–16 px. Settings sections `gap-8 md:gap-10`. A stack of notices at the top of a page
(Home: failed buys, held executions; Wallets: transfer requests, primary suggestions) is one block with 8 px between
rows.

### 1.6 Headings
Page title `text-2xl md:text-[1.75rem] font-semibold`, left (centered only on gates). `SectionHead` (20 px) for top-level
blocks of a page; 16 px subgroup titles only inside a section (Wallets: Strategy wallets, Unassigned, Watch-only).

## 2. Alignment rules by element

| Element | Rule |
|---|---|
| Page column | centered on the tab axis (`PAGE.*`) |
| Page/section/card titles | left of their container |
| Section tabs (`SubNav`) | left, in the head row |
| Filters, search, sort | left, first row under the head row |
| Result count | right end of the filter row ("389 tokens", "8 baskets"); own right-aligned line on phones |
| Page primary action | right end of the head row, `lg` |
| Section action | right end of the section head; navigation = ghost link with →, creation = outline |
| Row action | right end of the row (`ms-auto` so it stays right when the row wraps) |
| Amounts, prices, %, dates in lists | right-aligned, `tabular-nums`; destination dates `w-24 text-right` |
| Stat tiles | label, value left under it, tiles in an equal grid |
| Notice row (`Notice`) | icon + text left, actions right at 36 px, full column width |
| Settings rows | label + one hint left, control right; money/text/select `w-56`, number-with-unit `w-32 sm:w-44` inline beside the label on phones (`SettingsRow inline`), switches right |
| Card action bar | full card width, equal parts, primary rightmost |
| Card menu | icon button at the right end of the card header (strategy ⋮, wallet Manage) |
| Dialog header | title left, close right |
| Dialog footer | secondary/reset left, Cancel + primary right, primary rightmost |
| Dialog footer, phone | 2 buttons → equal halves, primary right (`DialogFooter`, `AlertDialogFooter`, Send step actions via `DIALOG_FOOTER_HALVES`); 3+ → stacked full width, primary on top |
| Confirm dialogs | text left at every width |
| Empty / error state | centered in its surface: icon, title, one line, one button |
| Pagination | range left, Previous / Next right |

Button sizes: page head `lg` (40, also on phones), section head ghost `lg`, rows/notices `default` (36), card menus
`icon` (36), dialog footers 44 (forced by `DialogFooter`), auth primary `2xl` full width (stage F).

## 3. Per screen

### Home (`features/home`)
- No top row: failed buys are a warning `Notice` (Review outline + dismiss) on top of the attention stack, held
  executions under it.
- Setup checklist: a surface titled "Finish setup" with one row per step (dot · label · chevron).
- Strategy brief: from `sm` the rows share one grid (`grid-cols-subgrid`) so the token column is as wide as the widest
  stack and every name starts on one line; amount + next run right, switch last.
- Every widget empty state is `WidgetEmpty` (icon, title, one line, optional button), including deposit addresses.
- `Customize Home` is a ghost button centered at the end of the page, after the chain-health line. Customize dialog
  footer: Reset and Undo (both ghost) left, Done right.

### Strategies, Baskets, Tokens
- `PageHead` with the section tabs and New strategy / New basket / Import + Sync on the right.
- Strategy card name: two lines on phones, one line from `md` with the full name in a tooltip, so rules start at the
  same height across a row. Archived toggle lines up with the grid's left edge.
- Baskets: chain filter left, count right; one grid (xl 2, 2xl 3 columns) sorted by sector, the sector as a small line
  above each name — a sector with one basket never leaves half a row empty.
- Tokens: search + Filters + sort left, the count at the right end of that row.
- Strategy window overview: Next buy | Last buys | (Token readiness over Bought assets), so the three columns end at about
  the same height; at `md` the third stack spans both columns. Phone footer: Close | Save halves (stage 04c).

### Wallets
- Notice stack, Receive / Send to cards, All wallets (`SectionHead`, Add wallet outline right), 16 px subgroups.
- Wallet card: Manage (sliders icon, tooltip "Manage") at the right end of the header; action bar Receive | Send as equal
  halves with Send right; a watch-only card has no bar.
- Security summary: Manage stays at the right end when the line wraps.

### Destinations, Security, Help
`PAGE.form` / `PAGE.narrow`, centered. Destinations: description directly under the title, Add destination on the
title's line.

### Settings
`SettingsPage` = `PAGE.split`. Unit inputs `w-32 sm:w-44` inline on phones (gas reserve, refill, bridge fee/gain); the
deposit-age pair and the confirmation stepper fit `w-56`.

### Gates and account menu
Stage F: one quiet centered shell for every gate (`auth-layout.tsx`), fields left inside the column, 2xl primary; account
menu 20rem, `align="end"`.

### Dialogs (`components/common/modal.tsx`, `components/ui/dialog.tsx`)
Sizes `sm` 28rem, `md` 36rem, `lg` 48rem, `xl` 64rem. On phones `sm`/`md` stay centered cards, `lg`/`xl` become
full-screen sheets (as the strategy window).

### Empty and error states (`components/common/states.tsx`)
`EmptyState` is a fixed `min-h-80` box in the page column (not the height of the screen); `ErrorState` keeps its
content height.

## 4. Open

- Activity (`features/activity`): `PAGE.feed`, `PageHead` with "Operations · System log" tabs (replacing the segmented
  switch), filters left with equal widths + count right, a reserved trailing action column so amounts align — owned by
  the Activity rework, aligned after it is merged.
