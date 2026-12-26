# Buying on other chains: what the owner sees

Status: built and merged (`feat/lanes-ux`): the create and second-chain choice, send amounts per chain, "Where it went", theme chips
and metal groups in the asset finder, the Cross-chain text and the engine's "off means no split" (ADR 0011). The text below is the
design as written: its problems and screens describe the panel before it, so check the code for a detail. Base: `main` at `cbd740b`. Seen on the mock panel at 360, 768 and 1280 px, light and dark, English
and Ukrainian. Binding rules: `AGENTS.md` ("Money", "Asset placement"), `docs/CHAIN_LANES.md`, `docs/design/cross-chain-ux.md`.

**Owner's decisions.** Existing strategies stay exactly as they are. New strategies and baskets nearly always cover one or two
chains. A new strategy starts with "Moves between chains" off and it can be turned on while creating it. So: one chain, then
two, are designed; three only have to work.

Design size: deposits of $3, $5 and $10, buys on Solana and BNB Chain, parts of cents to a few dollars. Waiting is the normal
state and reads as one: how much there is, how much is needed, what it costs.

Marks: **[E]** depends on engine behaviour or timing that is not on `main`; **[A]** needs data the API doesn't give.

## 1. Problems

P0 misleads about money or strands it; P1 the owner can't decide or act; P2 slows or confuses; P3 polish.

| # | Sev | Problem | Evidence |
|---|---|---|---|
| 1 | P0 | The pot headline adds up all chains ("$24.60 of $25.00", bar almost full), but each chain buys only when its own pot reaches the amount | `strategy-glance.tsx` PotGlance; the scheduler plans each lane on its own (`CHAIN_LANES.md`, "Decide") |
| 2 | P0 | With "Moves between chains" off, other chains' shares are still set aside and then never move or buy. The panel says they "wait" | `engine/planner.ts` never reads the switch; `lane-funder.ts` refuses the move **[E]** |
| 3 | P1 | Why money waits is often untrue or unreadable: the strategy view recomputes the reason, deposit details show engine English inside the Ukrainian panel, the preview says only "Not buying yet" | `routes-strategies.ts` (lane waits); UK deposit split: "Waits until $50.00: moving $40.00 costs 0.62%" **[E][A]** |
| 4 | P1 | Waiting has no "how far": a $3.00 part explains itself with a $40 sum and a $50 minimum; no progress, no date | activity split, `lane-state.tsx` |
| 5 | P1 | Creating a strategy never mentions chains or moves; nothing says how much to send to which chain. Home lists one strategy three times under one name, two with the same address | Deposit tab, Home "Deposit addresses" |
| 6 | P1 | A deposit row says nothing about what became of it; its dollar value is hidden on phones | `activity-row.tsx` `metaLine` (`max-sm:hidden`) |
| 7 | P1 | A chain without its gas coin is visible only on the Deposit tab, and not as a consequence; the lane rows say nothing | overview with `?mock=lowgas`; `lane-state.tsx` has no gas |
| 8 | P1 | A stopped transfer says money "stopped and waits for you", not where to look or that new deposits of that coin on that wallet are held meanwhile | transfer details; `engine/lane-holds.ts` **[A]** |
| 9 | P2 | Settings › Cross-chain says "Circle's CCTP. Off by default". Chain moves go through Relay and are on by default | `en.ts` `settings.crossChain.desc`, ADR 0005 |
| 10 | P2 | Costs are percent only and at sizes that aren't the owner's: picker at $100, calculator at $2 to $1,000 with columns cut off at 360 px | picker footer, calculator |
| 11 | P2 | Deposit split counts a buy still in flight as "Bought" | `engine/deposit-split.ts` `piecesOf` **[A]** |
| 12 | P2 | ETFs and Stocks are an empty box until two letters are typed; Metals is one row; every commodity would be named "Gold" | `asset-finder-dialog.tsx` `AssetList` |
| 13 | P2 | At 360 px the picker cuts a symbol to "X..." beside "Not in top 1000"; the next-buy preview of three chains is about 1,800 px tall | screenshots |
| 14 | P3 | Ukrainian "Resolve" reads "Закрити" (close); "cash" stays English; one link on the dark overview measured 3.44:1 (a token matter, needs the owner's approval, not part of this design) | overview, UK |

What works and stays: the chain comparison with "Engine's choice", "By chain" in the basket editor, the first-move approval
dialog, one QR per address, no sideways overflow and no console errors at any width.

## 2. The journey

### By number of chains

| Chains | What the owner sees |
|---|---|
| One | Nothing about lanes, chains to choose from, or moves: no choice, no "By chain", no per-chain block, no transfer line. One address |
| Two | How much to send to each chain, with its address and coin, and one line that offers moves instead, with cost and wait |
| Three | The same blocks with a third card or row; nothing designed specially, nothing overflows |

### Creating a strategy (two chains)

The choice appears in the step "What to buy" as soon as the basket spans two chains, and is read back on "Review". Off is
preselected. Changing the basket back to one chain removes it.

```
1280, under the chosen basket
You send to each chain: of $5, $3.50 to Solana and $1.50 to BNB Chain.
[ ] Move it for me: send $5 once. $1.50 waits for about 4 deposits, then moves for about $0.03.

360
You send to each chain: of $5,
$3.50 to Solana, $1.50 to BNB Chain.
[ ] Move it for me
    Send $5 once. $1.50 waits for
    about 4 deposits, then moves for
    about $0.03.

Review
Deposits      2 addresses: Solana 70%, BNB Chain 30%      [ Edit ]
```

A checkbox, one line: it is the whole choice. The saved draft keeps it.

### A second chain reaches an existing one-chain strategy

Its stored switch may be on although the owner never saw it. So the save that would add the chain (the basket editor's, or a
strategy pointed at another basket) asks once, before saving, naming every strategy it affects. Nothing is preselected for
the owner beyond the off button being primary; closing the dialog saves nothing.

```
360 (1280: the same, buttons in one row)
BNB Chain is new for "Solana weekly"
Of $5: $3.50 to Solana, $1.50 to BNB Chain.
[ I'll send to each chain ]
[ Move it for me ]
Moving: $1.50 waits for about 4 deposits,
about $0.03 a move.                  Cancel
```

The switch is written first (`PATCH /strategies/:id/lane-transfers`, exists today), then the change is saved, so no share is
ever set aside under a setting the owner didn't choose. A strategy that already has two chains is never asked and never changed.

1. **Choose** an asset by browsing kind and theme; the row already says what one buy of the owner's size costs and where.
2. **Basket**: "By chain" shows each chain's share, and what one deposit of $5 means on each.
3. **Deposit**: one choice per strategy (who carries money between chains), then exact amounts and addresses.
4. **Follow**: every deposit reads "bought / waiting / kept"; every waiting sum has one line with have, need and next step.
5. **Act** only when something needs the owner; it says what, why, and what keeps working.
6. **Set** limits in one place with true text.

Writing rules: dollars first, percent second ("$0.03 (0.5%)"); under a cent "< $0.01" (`formatFeeUsd`); one line per chain;
"waits" is neutral text and never a warning color. Warning color means the owner must act.

### The offered row: "+$100 · $60 bought · $40 waiting"

Keep the idea. Four corrections:

- A strategy takes its percent of a deposit (the mock takes 10%), so bought plus waiting is what the strategies took, not the
  deposit. When they took less than all of it, the row says "$10 of $100".
- "Bought" only for confirmed buys; otherwise "buying" **[A]**.
- The stablecoin share is "kept", not "waiting".
- At most three parts. Something needing the owner replaces "waiting".

## 3. Screens

Examples: a basket 70% Solana, 30% BNB Chain, no cash, the strategy takes 100% of a deposit.

### 3.1 Who carries money between chains, later (Strategy › Settings, and first on Deposit)

Only with two or more chains. Two radio rows (the pattern of the Resolve dialog) over the existing per-strategy boolean,
replacing the switch. Opening it changes nothing: an existing strategy shows the value it has. **[E]** "Off" works only once the engine stops setting shares aside when the switch is off;
ship the choice with that change, not before.

```
1280
Money for other chains
(o) I send to each chain     Nothing waits. $5 is two sends: $3.50 to Solana, $1.50 to BNB Chain.
( ) One send, moved for me   $1.50 for BNB Chain waits for about 4 deposits of $5, then moves for about $0.03.

360
Money for other chains
(o) I send to each chain
    Nothing waits. $5 is two sends:
    $3.50 to Solana, $1.50 to BNB Chain.
( ) One send, moved for me
    $1.50 for BNB Chain waits for about
    4 deposits of $5, then moves for
    about $0.03.
```

The second line is computed for the typical deposit: share = deposit x chain weight; deposits to wait =
ceil((needed - already owed) / share); needed = the larger of the route's minimum and what the chain's buy rule asks **[A]**.
With the fitted Relay cost and a 0.5% limit (needed about $5.80): $3 deposits wait about 7, $5 about 4, $10 about 2; one move
costs about $0.03. The origin network fee will raise "needed" once it counts against the limit **[E]**. A date is shown only
when the API knows the deposit rhythm **[A]**. Unknown values: the line ends after "waits, then moves".

Switching to "off" with money waiting: "$3.00 waiting for BNB Chain will be bought on the chain it is on." **[E]**

### 3.2 Deposit tab

"Off": amounts first, then the same address cards, each headed by its amount.

```
1280
Deposit            [ $3 ] [ $5 ] [ $10 ] [ other ]
Send USDT or USDC
+----------------------------------------------------------------------------+
| [QR]  Solana · send $3.50                                                  |
|       Hq3Tn7Wv...KxBrZwD                                  [ Copy address ] |
+----------------------------------------------------------------------------+
| [QR]  BNB Chain · send $1.50                                               |
|       0x6F2c8A41...B8e47                                  [ Copy address ] |
+----------------------------------------------------------------------------+

360
Deposit
[ $3 ][ $5 ][ $10 ][ other ]
Send USDT or USDC
+--------------------------------+
| Solana · send $3.50            |
| [QR]                           |
| Hq3Tn7WvXk2RbYd9...ZwD (full)  |
| [        Copy address        ] |
+--------------------------------+
| BNB Chain · send $1.50  ...    |
```

- Addresses stay whole on screen (wrapped), as today.
- Amounts follow the chain weights of the tokens, the stablecoin share left out. $3: $2.10 and $0.90; $10: $7.00 and $3.00.
- A send under the strategy's minimum deposit is set aside whole, so the card says so instead of an amount alone.
- An exchange's own withdrawal fee is unknown to the panel; nothing is claimed about it.
- Strategy percent under 100: one line, "The strategy buys with {pct} of what arrives."

"On": no amounts; "One send to either address is enough." and then the cards as today.

Home lists such a strategy once, expandable to its addresses, each labelled by chain.

### 3.3 Strategy overview: one block instead of the summed pot

Replaces the big pot number for a strategy with several chains, and "Pot by chain".

```
1280
Pot by chain                                                  $6.90 in all
(S) Solana       $3.50 of $5.00   [=======---]   buys after $1.50 more
(B) BNB Chain    $0.40 of $5.00   [=---------]   + $3.00 of $5.80 waiting to move (USDT on Solana)
                                                 moves for about $0.03
(i) Money moves between chains, fee up to 0.5%.                  Change >

360
Pot by chain            $6.90 in all
(S) Solana            $3.50 of $5.00
    [==============------]
(B) BNB Chain         $0.40 of $5.00
    [==------------------]
    + $3.00 of $5.80 waiting to move
    Moves for about $0.03
(i) Money moves between chains,
    fee up to 0.5%.   Change >
```

- Target per chain is the strategy's amount (`potTarget`), per lane. A schedule strategy shows "next buy {date}" instead of a bar.
- One "waiting to move" line per destination chain; several sources add up, the source list is behind the line.
- In "off" mode there are no waiting lines and no transfer line, only the chain rows.
- Gas missing: the row's second line is "No BNB for fees: buys here wait. Add about 0.0005 BNB" with "Copy address"
  (`useWalletGas` already gives the balance). Money stays on the wallet.
- Skeleton while loading (as today); a failed gas read says nothing about gas rather than "enough".

Next-buy preview: each chain is one closed row (chain, batch, fee in dollars and percent, or why it waits) that opens to
today's full section. The strategy's own chain starts open only at 1280.

```
360
(S) Solana     $3.50   fee < $0.01  v
(B) BNB Chain  waits: $4.60 more    v
```

### 3.4 Activity: the deposit row and "Where it went"

```
1280
(v) Deposit to Gold and Visa     [ok]                              +5 USDC
    $3.50 bought · $1.50 waiting · from 0x4e1b...c418        $5.00 · 11:57

360
(v) Deposit to Gold and Visa              +5 USDC
    $3.50 bought · $1.50 waiting            $5.00
                                            11:57
```

The phone keeps the dollar value on its own line under the amount; on the second line the split replaces "from ...", which
is in the details. All waiting: "waiting $5.00". Taken in part: "$0.50 of $5.00 taken". **[A]** a summary on each deposit.

Details, grouped by what happened, never more than one line per group and destination:

```
1280 and 360 (at 360 the amount stays on the first line, the note wraps under it)
Where it went
Bought                                                           $3.50
  Solana · 4 assets
Waiting for BNB Chain                                            $1.50
  $3.00 of $5.80 [=====-----]  About 3 more $5 deposits
  Moves for about $0.03
Kept as stablecoins                                              $0.00   (hidden when zero)
```

- Amounts: "$0.04", never rounded to "$0"; under a cent "< $0.01". Tabular, right aligned, not truncated at 360.
- Twelve buys of cents are one "Bought $3.50 · 12 assets" line that opens to the buys.
- Several strategies: one line each ("Name · $3.50 bought · $1.50 waiting") that opens.
- Buying now reads "Buying", refunded and returned keep their words.
- Loading, load error and "No strategy takes this deposit" stay as built.

### 3.5 Needs you: approval, delay, refund, stuck

| Case | Where it shows | What it says |
|---|---|---|
| First move waits for approval | Home, strategy (built) | dialog unchanged; fee "$0.03 (0.5%)"; add "Arrives in about {time}" **[A]** |
| Delayed (in transit longer than usual) | the chain row, neutral | "$5.80 moving to BNB Chain since 11:40. Nothing to do yet." **[A]** the usual time |
| Refunded | the chain row, neutral | "$5.80 came back to Solana. It waits and will be sent again." |
| Stuck | Home and strategy, warning | the two lines below, "Resolve" |
| No gas coin | chain row, Home | see 3.3 |

```
360
! $5.80 to BNB Chain stopped
  Check both wallets, then say what
  happened. New USDT on your Solana
  wallet waits until then.
  [ Resolve ]
```

The hold line appears only while the engine holds deposits **[A]**.

### 3.6 Settings › Cross-chain

Same controls. True description, and the calculator gets the owner's sizes ($3, $5, $10, $100) so the table fits 360 px, with
weights prefilled from a basket when one spans chains.

## 4. Choosing an asset (`asset-finder-dialog.tsx`, `AssetList`)

Same dialog, same order (kind, asset, optional issuer). Kinds stay **Crypto · Stocks · ETFs · Metals**. Under them, theme chips
(the picker's chip style, one row that scrolls at 360), then a list that is filled without typing. Search stays on top.

| Kind | Themes (a chip appears only when it has an asset) |
|---|---|
| ETFs | All · Broad market · Tech · Sectors · Dividends · Bonds · Regions · Crypto · Leveraged |
| Metals | Gold · Silver · Platinum · Copper · Oil and gas |
| Stocks, Crypto | All · Largest (today's ranking) |

Which assets exist in each comes from the verified-contract research; this design names none it hasn't got. Tokenized bonds
that aren't ETFs go under ETFs › Bonds. "All" leaves leveraged and inverse out.

One field "One buy, USD" moves above the list, prefilled with the basket's buy for one row (else $5); every row is priced at it.

A row answers: what it is, best way, cost, enough liquidity, one mark.

```
1280
ETFs  [All] [Broad market] [Tech] [Bonds] ...                      One buy, USD [ 5 ]
S&P 500 · SPY fund share          xStocks · Solana      $0.02 (0.4%)   Enough for $5        >
Nasdaq 100 3x · TQQQ  [3x]        Ondo · BNB Chain      $0.06 (1.2%)   Enough for $5        >
20+ year US bonds · TLT           --                    --             Market closed        >

360
S&P 500                              $0.02
SPY fund share · xStocks · Solana     0.4%
Enough for $5                              >
---
Nasdaq 100  [3x]                     $0.06
TQQQ · Ondo · BNB Chain               1.2%
Enough for $5 · Falls 3x as fast           >
```

(The figures are placeholders for layout, not quotes.)

**Metal tokens and metal funds** are one metal chip with two labelled groups, so an ounce and a share are never compared as one:

```
360                                                1280: same groups, one line per row
Gold
TOKENS · 1 token = 1 troy ounce
  XAUt · Tether · Ethereum           $0.09
  Not at $5: fee needs a $9+ buy         >
  PAXG · Paxos · Ethereum            ...
FUND SHARES · follow the price, not an ounce
  GLD · xStocks · Solana             $0.02
  Enough for $5 · 0.3% above share price >
```

Unit per token, issuer and premium are on the row; the premium of a token is against the metal price only when the API has one
**[A]**, never guessed.

Marks (icon and words, one per row, this order of priority):

| Mark | When | Words | Row |
|---|---|---|---|
| Can't buy | no option passes | the deciding reason: "From $9", "Too little traded", "Halted" | opens, Add disabled |
| Closed market | US session shut and no quote | "Market closed · opens {time}" | opens |
| Not measured | no quote yet | "Measuring · #3 in line" or "Not measured" | opens, asks for a measurement |
| Inverse | factor below 0 | "Gains when it falls" plus badge "-1x" | badge stays beside any other mark |
| Leveraged | factor above 1 | badge "3x" | badge stays |
| Fine | passes | "Enough for {usd}" | |

States: skeleton rows while loading; "Nothing in this theme yet." when empty; error with "Retry" keeps the typed search.
The asset view after a click is today's `PlacementView` with cost as "$0.19 (1.9%)".

## 5. Copy

`{}` are values. Plurals follow the existing `a | b` form.

| Key | EN | UK |
|---|---|---|
| `create.off` | You send to each chain: of {usd}, {list}. | Ви надсилаєте в кожну мережу: з {usd} {list}. |
| `create.move` | Move it for me | Перемістіть за мене |
| `create.moveHint` | Send {usd} once. {share} waits for about {count} deposits, then moves for about {fee}. | Надішліть {usd} одним переказом. {share} чекає приблизно {count} депозитів, потім переміститься приблизно за {fee}. |
| `create.review` | {count} addresses: {list} | Адрес: {count}. {list} |
| `added.title` | {chain} is new for "{name}" | Для «{name}» додається мережа {chain} |
| `added.off` | I'll send to each chain | Надсилатиму в кожну мережу |
| `added.on` | Move it for me | Перемістіть за мене |
| `added.hint` | Moving: {share} waits for about {count} deposits, about {fee} a move. | З переміщенням: {share} чекає приблизно {count} депозитів, приблизно {fee} за переказ. |
| `mode.title` | Money for other chains | Гроші для інших мереж |
| `mode.off` | I send to each chain | Надсилаю в кожну мережу |
| `mode.offHint` | Nothing waits. {usd} is {count} sends: {list}. | Ніщо не чекає. {usd} це {count} перекази: {list}. |
| `mode.on` | One send, moved for me | Один переказ, решту перемістять |
| `mode.onHint` | {share} for {chain} waits for about {count} deposits of {usd}, then moves for about {fee}. | {share} для {chain} чекає приблизно {count} депозитів по {usd}, потім переміщується приблизно за {fee}. |
| `mode.release` | {usd} waiting for {chain} will be bought on the chain it is on. | {usd}, що чекають на {chain}, буде витрачено в мережі, де вони зараз. |
| `send.title` | Send USDT or USDC | Надішліть USDT або USDC |
| `send.card` | {chain} · send {usd} | {chain} · надішліть {usd} |
| `send.tooSmall` | Under the {min} minimum: it would be set aside | Менше мінімуму {min}: буде відкладено |
| `send.share` | The strategy buys with {pct} of what arrives. | Стратегія купує на {pct} від отриманого. |
| `send.one` | One send to either address is enough. | Досить одного переказу на будь-яку адресу. |
| `pot.title` | Pot by chain | Накопичення за мережами |
| `pot.total` | {usd} in all | усього {usd} |
| `pot.more` | buys after {usd} more | купить, коли додасться {usd} |
| `pot.moving` | {have} of {need} waiting to move | {have} із {need} чекають на переміщення |
| `pot.fee` | Moves for about {fee} | Переміщення коштує приблизно {fee} |
| `pot.gas` | No {symbol} for fees: buys here wait. Add about {amount} {symbol} | Немає {symbol} на комісії: купівлі тут чекають. Додайте приблизно {amount} {symbol} |
| `pot.allowed` | Money moves between chains, fee up to {pct}. | Гроші переміщуються між мережами, комісія до {pct}. |
| `pot.change` | Change | Змінити |
| `row.bought` | {usd} bought | куплено {usd} |
| `row.buying` | {usd} buying | купується {usd} |
| `row.waiting` | {usd} waiting | чекає {usd} |
| `row.kept` | {usd} kept | залишено {usd} |
| `row.needsYou` | {usd} needs you | {usd} чекає на вас |
| `row.taken` | {usd} of {total} taken | взято {usd} з {total} |
| `split.waitingFor` | Waiting for {chain} | Чекає на {chain} |
| `split.moreDeposits` | About {count} more {usd} deposit / deposits | Ще приблизно {count} депозит / депозити / депозитів по {usd} |
| `split.assets` | {chain} · {count} asset / assets | {chain} · {count} актив / активи / активів |
| `wait.nextBuy` | Moves before the buy on {date} | Переміститься перед купівлею {date} |
| `wait.pot` | Moves when {chain} has {need} to buy with | Переміститься, коли для {chain} набереться {need} |
| `wait.fee` | Moving costs {fee} now, over your {pct} limit. Next check {time} | Переміщення зараз коштує {fee}, понад ваш ліміт {pct}. Наступна перевірка {time} |
| `wait.noRoute` | No route within your limit | Немає шляху в межах вашого ліміту |
| `wait.off` | Moves between chains are off | Переміщення між мережами вимкнено |
| `wait.stopped` | Emergency stop: nothing moves | Аварійна зупинка: нічого не переміщується |
| `wait.paused` | The strategy is paused | Стратегію призупинено |
| `wait.cap` | Today's transfer limit is used. Resets {time} | Денний ліміт переказів вичерпано. Оновиться {time} |
| `wait.inTransitCap` | Waits for the money already moving | Чекає, поки дійдуть гроші в дорозі |
| `wait.approval` | Waits for your approval | Чекає на ваше схвалення |
| `wait.declined` | You said not now. Asks again {time} | Ви відклали. Запитає знову {time} |
| `wait.locked` | Unlock the vault to move it | Розблокуйте сховище, щоб перемістити |
| `wait.provider` | The transfer service didn't answer. Next try {time} | Сервіс переказів не відповів. Наступна спроба {time} |
| `wait.paper` | Real money moves only with live trading on | Справжні гроші переміщуються лише в реальній торгівлі |
| `transit.since` | {usd} moving to {chain} since {time}. Nothing to do yet. | {usd} прямують у {chain} з {time}. Поки нічого робити не треба. |
| `transit.refunded` | {usd} came back to {chain}. It waits and will be sent again. | {usd} повернулися в {chain}. Чекають і будуть надіслані знову. |
| `stuck.title` | {usd} to {chain} stopped | Переказ {usd} у {chain} зупинився |
| `stuck.body` | Check both wallets, then say what happened. | Перевірте обидва гаманці й вкажіть, що сталося. |
| `stuck.hold` | New {coin} on your {chain} wallet waits until then. | Нові {coin} на вашому гаманці в мережі {chain} доти чекають. |
| `resolve.action` | Resolve | Розібратися |
| `settings.desc` | Moves your stablecoins between your own wallets on different chains. Strategy moves go through Relay. | Переміщує ваші стейблкоїни між вашими гаманцями в різних мережах. Перекази стратегій ідуть через Relay. |
| `finder.buy` | One buy, USD | Одна купівля, USD |
| `finder.enough` | Enough for {usd} | Вистачає для {usd} |
| `finder.from` | Not at {usd}: fee needs a {min}+ buy | Не за {usd}: через комісію потрібно від {min} |
| `finder.thin` | Too little traded | Замало торгується |
| `finder.halted` | Halted | Торгівлю зупинено |
| `finder.closed` | Market closed · opens {time} | Ринок закрито · відкриється {time} |
| `finder.measuring` | Measuring · #{n} in line | Вимірюємо · №{n} у черзі |
| `finder.inverse` | Gains when it falls | Росте, коли базовий актив падає |
| `finder.tokens` | Tokens · 1 token = {unit} | Токени · 1 токен = {unit} |
| `finder.funds` | Fund shares · follow the price, not an ounce | Паї фондів · стежать за ціною, це не унція |
| `finder.overShare` | {pct} above share price | на {pct} дорожче за пай |
| `finder.empty` | Nothing in this theme yet. | У цій темі поки нічого. |
| themes | Broad market, Tech, Sectors, Dividends, Bonds, Regions, Crypto, Leveraged, Gold, Silver, Platinum, Copper, Oil and gas | Широкий ринок, Технології, Сектори, Дивіденди, Облігації, Регіони, Крипто, З плечем, Золото, Срібло, Платина, Мідь, Нафта і газ |

## 6. States of money

| State | Owner reads | Must the owner act? | Data |
|---|---|---|---|
| Waiting for the chain's buy | `$a of $b`, buys after $c more / next buy date | no | have |
| Waiting to move: too small | have, need, about N deposits, cost | no | `owed.usd`, `minTransferUsd`; count **[A]** |
| Waiting to move: not needed yet | `wait.nextBuy` / `wait.pot` | no | **[A][E]** reason code |
| Fee over limit, provider down, caps | the `wait.*` line with its time | only to change a limit | **[A][E]** |
| Switch off, stop, paused, vault locked | the `wait.*` line with a link | yes, if unwanted | partly today (`lane-gate.ts`) |
| Awaiting approval | Needs you | yes | today |
| Moving | amount, since when | no | today; usual time **[A]** |
| Arrived, buying, bought | chain pot, then the buy | no | "buying" **[A]** |
| Refunded | came back, will be sent again | no | today |
| Netted against the opposite debt | the sum simply joins the chain's pot; no transfer row | no | **[E]** |
| Stopped | Needs you, Resolve | yes | today; hold **[A]** |
| No gas | chain row with amount and address | yes | today (`useWalletGas`) |
| Set aside as too small | "Set aside: under the {min} minimum" | no | today |
| Unknown reason | the amount and "Waiting" | no | never a guessed reason |

## 7. Data needed from the API

1. **Wait record** per owed group and lane pot, stored, the same after a restart: `{code, haveUsd, needUsd, costUsd, costPct, limitPct, at}`
   with `code` one of the `wait.*` cases; on `LaneWait`, `DepositPart` and the preview lane. The panel words it; `reason` text
   stays for keys and logs. **[E]**
2. **Deposit summary** on `Deposit` in the feed: `{takenUsd, boughtUsd, buyingUsd, waitingUsd, keptUsd, needsYouUsd}`, so rows
   don't call the split once each.
3. `DepositPart.status` "buying" for unconfirmed buys.
4. **Typical deposit** of a strategy (median amount and interval over recent real deposits), or null.
5. Transfer: usual duration; `holdsDeposits` with chain and coin.
6. **Asset catalog** for browsing: `GET /api/assets/catalog?kind&theme&buyUsd`, read only, rows
   `{underlying, name, theme, instrument: token|fund, unit, leverage, best: {issuer, chain, costUsd, costPct}|null, why, session,
   queued, position, premiumPct}`. Ranking is `rankPlacements`; the panel computes no placement of its own. Names need
   Ukrainian or stay as issuers write them.
7. Metal reference price with source and time, if token premiums are to be shown.
8. `laneTransfers` on strategy create, default off for new ones; a preview of which strategies a basket save gives a new chain
   can be computed by the panel from the baskets it already has.

## 8. Steps

Order for implementation: 8a, 8b, 8c first (creation for one and two chains), then 1 to 7, then 9 to 12.

| # | Step | Needs | Tests |
|---|---|---|---|
| 8a | Send amounts: a pure `sendPlan(shares, usd, minDeposit, percent)` and the "off" line in the wizard, Review and the Deposit tab | display only; shown when the strategy's switch is off | unit: $3, $5, $10, under minimum, percent; e2e: one chain shows none of it |
| 8b | New strategy starts off; "Move it for me" checkbox in the wizard | the engine's "off" buys where money lands **[E]**; `laneTransfers` accepted on create, default off **[E]** | unit: draft keeps it; e2e: two chains show it, one chain doesn't, the saved value matches |
| 8c | The one-time question when a second chain is added | same **[E]** | e2e: asked once, both answers stored before the save, cancel saves nothing, a two-chain strategy not asked |

Until 8b's engine part ships, the panel must not say "nothing waits": off strands the other chain's share today.

Each ships and reverts alone, test first. Mock scenario `?mock=small` (Solana 70 / BNB Chain 30; deposits $3, $5, $10; owed
$0.90 to $3.00; one stuck $5.80; one lane without gas) arrives with the first step that needs it. Every step ends with 360,
768 and 1280 px, keyboard focus, no sideways overflow, EN and UK.

| # | Step | Needs | Tests |
|---|---|---|---|
| 1 | True copy: settings description, UK Resolve and "cash" | none | i18n parity; e2e text |
| 2 | Costs in dollars and percent (comparison, by chain, proposal, calculator sizes) | none | unit: formatting under 1 cent; e2e at 360 |
| 3 | Pot by chain with per-chain targets and one waiting line per chain (have, need) | none | unit: grouping of `owed`; e2e: no summed "of" figure |
| 4 | "Where it went" grouped, with progress from the strategy's `owed` | none | unit: grouping, 12 parts give 1 line, cents |
| 5 | Gas line on chain rows; preview as closed rows | none | e2e `lowgas`, `small` |
| 6 | Wait lines from codes | 7.1 **[E]** | one unit case per code, unknown falls back |
| 7 | Deposit row summary, dollars on phones, "Buying" | 7.2, 7.3 | e2e at 360 |
| 8 | One Home entry per strategy with several chains | none | e2e at 360 |
| 9 | The two radio rows in Settings; the deposit-count line | the engine's "off" **[E]**, 7.4 | unit: count and cost; e2e: switching says what happens to waiting money |
| 10 | Stuck and delayed lines | 7.5 | e2e `small` |
| 11 | Finder: kinds, theme chips, filled rows | 7.6, contract research | unit: mark priority; e2e: browse without typing, keyboard through chips and rows |
| 12 | Metals: tokens beside funds | 11, 7.7 optional | e2e: the two groups, no premium without a source |

## 9. Not checked

Screen readers; real quotes; the `error` and `empty` mock flags on these screens (the states above are specified, not seen);
contrast was measured on the finder, gold view and strategy overview only.
