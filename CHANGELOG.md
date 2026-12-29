# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). While the major version is 0, a minor release
may contain breaking changes; they are listed under **Changed** or **Removed** and called out in the release notes.
How releases are cut: [docs/RELEASING.md](docs/RELEASING.md).

## [Unreleased]

### Added

- **Deposits on other networks** ([ADR 0031](docs/adr/0031-deposits-on-chains-the-basket-does-not-buy-on.md)): a strategy can take USDT and USDC on networks it buys nothing on, and the money moves
  to where it buys. The first transfer waits for your approval, as before.
- **Logos of stocks** whose issuer gives none: another issuer's logo of the same share is shown.
- **Strategies as cards, a grid or a list**, like wallets.
- **Try now**: when a buy didn't go through, Home and the strategy say when it is tried next, and the owner can run it at once. The strategy's limits still apply.
- **Networks & keys**: the key and endpoint fields have Paste, an eye for what is typed or added, a Test button and a link to the provider's page for a key.
- **The bot's picture**: six mascot avatars on a black or a white ground, chosen in Settings › Notifications, where the bot's name and texts are edited and its picture can be removed. An account without a Telegram username can be bound by its ID; the token is pasted with one press. A newly connected bot gets one by itself; the portfolio picture no longer says PAPER or LIVE. A bot's token is no longer replaced in place: disconnect the bot and connect the other one. The mascot shuts its eyes while the token is typed.
- **The mascot** in the panel, in place of the hlixli mark: the small blue octopus of the terminal, here in 3D. In the top bar it shows how
  the engine is: working on a step, waiting, stopped, locked, out of reach, or a transfer between chains that needs you. While all is calm it passes the
  time, and it reacts when you point at it or press it. It never stands at a question about money ([docs/design/mascot.md](docs/design/mascot.md)).
- **It has a place on the pages**: it counts your portfolio, juggles your strategies, reads the activity, and in Settings it follows the mouse
  and nods when something is saved. Windows where you name or type something have it, too.
- **Its thoughts**, a tiny line under the name now and then: its own, or how a token of your baskets moved in 24 hours. Settings › Account calms it.
- **It covers its eyes while you type the master password**, and peeks when you show it. It is told only that something is typed, never what.
- **Films and stills of all 22 moods** for documents: `docs/media/mascot`.
- **The mascot in Telegram**: on the bot's portfolio picture, and 32 moods as stickers and custom emoji, still and moving
  ([docs/design/mascot.md](docs/design/mascot.md)).
- **A three-page PDF** for people who have never heard of diversify: [docs/diversify-how-it-works.pdf](docs/diversify-how-it-works.pdf), printed by
  `node apps/web/scripts/one-pager/build.mjs`.

### Changed

- **`diversify` in a terminal takes the whole window**: answers above, the prompt at the bottom, the wheel and PgUp to go back. Leaving gives the shell back as it was.
  Text is selected with Shift held. `diversify watch` stays as it was.
- **Softer limits for small buys** ([ADR 0034](docs/adr/0034-small-change-over-a-limit.md)): an automatic buy is no longer refused for being over a percent limit by a
  cent or less (and at most half of the limit): price impact, our own price, the network fee. A stock with small pools may be recommended when its quote is within
  3% of the share's price. "Most tokens per batch" left blank buys more tokens where a buy's network fee is a cent or less: 8 of 15 with $5 on BNB Smart Chain, where
  it was 3. The stock premium, slippage, halts and price checks are as strict as before, and no strategy's settings change.
- **The bot's portfolio picture** matches the panel's black theme: two cards, cobalt bars, the same accent colors for the assets.
- **Settings › Terminal** is one compact block: where the terminal is and how it connects in one row, the commands together, the code with Paste beside it.
- **Color palettes**: four for light and four for dark, chosen separately in Settings › Account. The dark theme is black now.
- **Strategies are two in a row**, each card with its pot, rules and basket. Settings pages, notices on Home and sign-in wallets are tidier.
- **Deposit addresses on Home** are two calm lines each: gas as the swaps it pays for, with the balance and address in tooltips; a strategy on several
  chains opens to its addresses.
- **The first block of Home**: the total bought, a period you choose, its purchases as bars, and four figures without lines or small charts. Success rate, fee
  per buy and deposits follow the period; strategies are always as they are now.
- **Home**: all its blocks share one surface and spacing, so more of it fits a screen. A strategy's basket opens to its weights, the rest of what you hold unfolds in
  place, and Customize Home adds a block with a press on its card.
- **Attaching a free wallet** says what happens to new deposits and to the money already there, and offers a new strategy beside the existing ones.
- **A strategy's window**: the balance and the next buy first, then what the next buy splits into, with a word at every asset that may be put off. The tokens' readiness,
  transfers and last buys stand beside it. The stablecoins that count as a deposit are switches with their names.
- **Find an asset** is one window of one size: categories on the left, a search over all of them by name, ticker or alias, one amount, and a table with the
  network, the issuer, what a buy costs and whether the amount is enough. It filters by network, issuer, availability and cost, and sorts by name and cost over
  the whole list. An opened asset lies over the list, which is as it was when you come back. `GET /api/assets/catalog` takes the same questions.
- **The account menu** is one line of words that opens under the bar. The address, the theme and the language are in Settings › Account.
- **Settings › Overview** is one sheet of lines by question, what needs you first, instead of cards.
- Windows where something is named are one family: one field first, Enter saves, the error under its field.
- The views of Activity are a switch, as in Strategies. The panel writes its name Diversify.
- **Notifications**: one place for the icon in all of them, so the text lines up; a batch has the same verdict in its pop-up and in Activity; a transaction whose
  fate is not known says so instead of "failed"; stopping the buys yourself no longer opens a pop-up over the banner that says the same.
- **Empty pages** and pages that could not load say so in their middle, with the one thing to do.
- The result of a send shows the step it is really at, and a conversion counts what failed.
- "Cannot reach diversify" also appears when the connection never opened, not only when it was lost.
- **A buy counts on the day it went through**, not the day it was planned, on Home, in the portfolio and in analytics. Buys made before this version, and
  failed ones, keep the planned day. The database is updated at the first start.
- **The opening picture** stays until the page has its data: two seconds at least, six at most, and it never hides a server that does not answer.
- **Home loads faster**: its figures are one small answer of their own (`GET /api/analytics/daily`) instead of the whole analytics and 500 deposits.
- **The log names slow reads**: a page's request that took over half a second, once an hour each.
- **The overview's volume and fees of the last 24 hours** count the mode it shows, not test and real buys together.

### Removed

- **The former accrue names**, as announced in 0.3.0-rc.1: `ACCRUE_*` variables, the cookie `accrue_session`, the command `accrue-mcp`, the resource
  `accrue://guide` and the lock file `accrue.lock`. **An `ACCRUE_*` variable that is still set stops the start** and is named with its new name. Vaults, passkeys and
  backups of every earlier version open as before, and `accrue.sqlite` still moves to `diversify.sqlite` by itself ([UPGRADING.md](UPGRADING.md)).

### Fixed

- **`get-deposit-addresses` called a strategy's addresses on its other networks "not invested"**, in the terminal and for agents. It names all of them now.
- A strategy on several networks could be saved with a token it never credits. Only USDT, USDC or "any token" are taken there.
- The next buy's split in a strategy shows the tokens the next batch really buys: network fees, what each token is owed and a shared fee budget count now.
- A window opened from a menu lost the first letters you typed when the menu was slow to go.
- Going to another page restarted the live connection: the pop-up of a buy that ended in the next seconds was lost.
- A transfer the network refused was shown as "status unknown", and a conversion whose transfer may still have arrived was shown as failed. Now it is the
  other way round, so nobody waits for the first or sends the second again.
- **"Total purchases" on Home added test buys and sales by hand to real purchases.** It now equals the portfolio's, so it is smaller where there were any.
  Bars, success rate, average fee, deposits and the fee block follow the same rule.
- Home's figures could wait several seconds for prices they do not show.
- The line about failed buys pushed Home down when it came.

## [0.3.1] - 2026-12-27

The first stable release under the name diversify. It includes both release candidates, described below in the changelog.

**In short**

- **Run by AI agents.** Every tool over MCP (stdio or HTTP) and in the terminal, with a key for each agent: its strategies, its daily limits
  for buying and sending, its end date.
- **Connect an AI in a few pasted lines**, from any computer: *Settings › Agents & API keys › Connect your AI* writes them with your own address and shows
  when the AI is in ([docs/CONNECT_AI.md](docs/CONNECT_AI.md)).
- **`diversify` in a terminal**: buys followed step by step, a setup as a file (`export-setup`, `plan`, `apply`), `check` for cron.
- **Choose what to buy, not where**: the engine picks the issuer's token and the chain by address, liquidity and cost. One strategy can buy on
  several chains; only USDT and USDC move between them.
- **Schedules by the calendar**: weekdays, several times a day, every Nth day or week, a time zone.
- **Small pots buy**, with fewer refusals over network fees, and a refused buy's money returns to its pot once.
- **A portfolio**: what you hold, what it cost and what it made. The Telegram bot shows it too. Deleting a wallet or
  a strategy keeps what was bought with it.

**Before you update**

- From 0.2.x: follow [UPGRADING.md](UPGRADING.md) first, or Docker starts with an empty data volume.
- Make a backup. The database moves to schema v34 at the first start; the engine keeps a copy beside it, and an older version refuses the new one.
- Update the server, the MCP server and the command line together.
- API keys of any scope, existing ones included, buy and fund for at most $500 per rolling 24 hours together until you change it.
- MCP tools refuse arguments they don't have instead of ignoring them.
- Paper mode stays the default. Try your setup there before you turn on live trading.

### Added (connecting an AI)

- Settings › Agents & API keys, "Connect your AI": say where the AI runs (another computer, the ChatGPT or Claude app, this server) and which client it is, and get
  the lines to paste with your own names in them. The steps tick themselves off as the request arrives, is approved and the AI makes its first call.
  In writing: `docs/CONNECT_AI.md`; the decision: ADR 0030.
- The engine serves its own command line: `npm install -g https://<your address>/cli/diversify.tgz` puts `diversify` on another computer. To update it, run the line
  again.
- The window that gives an app or an agent its access is one short form: the levels in a row with what each one may do, the name and limits as a summary that opens,
  the master password with a button to show it. Its height stays the same when the level changes, and "Get code" leads to what is still missing.
- `diversify agent setup`, `mcp add` and `mcp config` take `--url`, for an engine on another computer.
- API, the owner's session only: `GET /api/auth/device/waiting` and `GET /api/auth/device/connect-info`; `agentSeenAt` in the list of API keys.

### Fixed (command line)

- `run --wait` and `/run` said that nothing had started while the buy went on. They follow it to its end again.
- Typed commands could not be read in a light terminal.

### Fixed (panel)

- A strategy that buys on several chains showed letters instead of a token's logo on Home, on its card and in its window.
- Making a new API key: an amount typed for another level blocked the button without saying why.

### Added (deleting keeps history)

- An archived strategy can be deleted. A deleted wallet, strategy or basket leaves every list and stops working, and what was bought with it stays in the
  portfolio, the analytics and Activity. Purchases lost with a wallet deleted before this version are not brought back.
- Settings › Mode & limits, "Deleted wallets and strategies": keep the history (the default) or erase it with them. API: `PATCH /api/settings/history`, the owner's
  session only.
- A wallet with transactions that were given up without proof lists them with links; once the owner confirms that they were checked, it can be deleted. API and
  command line: `transactionsChecked`, `--transactions-checked`.

### Fixed (deleting)

- A basket or a wallet could not be deleted while an archived strategy had used it.
- Deleting a wallet erased its strategies, deposits and purchases from the statistics.
- Nothing is queued any more to or from a wallet that was deleted while the payment was being prepared.

### Changed (wide screens and the token list)

- Screens wider than a usual laptop (from 1536 px) get a slightly wider column, 1600 px instead of 1440; pages are composed as on a laptop.
- The token list has numbered pages and 50, 100, 250 or 500 tokens on a page. The page and its size are in the address, and Back returns to the page before.
- The line with the age of each token source is gone from Tokens; only a source that is out of date is named.

### Changed (speed)

- Portfolio, analytics, Activity and the token list are read from the database 1.5 to 15 times faster, and Activity › Failed no longer takes tens of seconds with
  a long history (`docs/PERFORMANCE.md`). Long API answers are sent compressed.

### Added (availability of a token)

- Press a token's availability to check it now: one usual buy and the way back, in a few seconds, ahead of background measuring and always behind real buys. Its
  details measure every size, each shown as it is answered. API: `POST` and `GET /api/tokens/:chain/:address/check`, open to every key scope.

### Changed (availability of a token)

- Looking through the asset finder (`GET /api/assets/catalog`, `browse_assets`) no longer queues measurements. An asset is measured when it is opened.

### Fixed (availability of a token)

- `POST /api/tradability` replaced a token's measured sizes with the ones it asked about, answered or not. It now adds to them and keeps each size's own time.

### Fixed (RPC nodes)

- Solana: when the public nodes don't carry the deposit scans, your own endpoint does all of them, less often to spare its quota, instead of refusing them for
  the rest of the hour. Activity says so; a deposit may then take up to 5 minutes to show. A wallet just added is scanned at once.
- A computer clock set back no longer holds up sends to your own Solana endpoint.
- Ethereum and BNB Smart Chain: a node that refused a request is not asked the same again beside the nodes that were only slow.

### Fixed (after the review of the old branches)

- A manual buy could pay its network fee with coin credited to strategies. The estimated fee (approval, swap, delivery, opened token accounts) must now fit in the
  wallet's free coin and is kept there while the buy is open; otherwise the buy, or its retry, is refused with `fee_not_free`.
- The transfer after a manual buy or a conversion no longer waits for the network fee kept for itself.
- A transfer resumed after three failed mints tries the mint again; it used to stop at once.
- Settings › Cross-chain shows the use of the transfer caps as the server counts it: by the day of approval, without unanswered proposals. The two sums are
  `laneUsage` in `GET /api/crosschain/capabilities`.
- Activity › Failed no longer lists transfers that were only sent again. Stops that need the owner are always listed.
- The number beside "Unassigned" on the Wallets page is the number of wallets shown.

### Added (transfers and sending)

- A manual transfer between chains that stopped and knows its step has "Continue" in Activity: it says what happens next and asks once.
- Sending to a wallet whose strategies don't buy with that token says so before the send; it never blocks it. Wallets that buy with it come first.

### Added (Relay key)

- Settings warns while transfers between chains are on and there is no Relay key: Relay slows keyless requests from 2027-01-09 and ends them on 2027-02-23.
- "Test" for a Relay key passes only if the engine can read the quote Relay answers with.

### Removed

- The setting `marketData.jupiterTokens`, which nothing read, from the panel, the API and the agents' tools.
  An older MCP server or command line can't read the settings of a newer server: update them together.

### Changed (choosing an asset)

- The token list shows liquidity as one short badge (Deep, OK, Thin, N/A); pressing it opens the details: measured depth, pools, price against the share,
  last measured. A popover on a desktop, a sheet on a phone; it never picks the row. Names have the width the numbers took.

### Changed (Strategies toolbar)

- Strategies and Baskets are one sliding switch in the centre of the page, Tokens is a search button beside it, "New strategy" and "New basket" stand in
  the same place. "Find an asset" moved to the baskets' filters. Addresses are the same.

### Changed (Telegram settings)

- Settings › Notifications: the bot and the account it writes to are two rows, each with its own "Change", in place of seven rows of buttons. Moving the
  reports to another account is one step: its username, the master password, its link. The reports are one list. On a phone the page is about half as long.
- The account that gets the reports is shown by its username, not only by its id: `boundUsername` in the Telegram status of the API. An account bound
  before this version shows its id until it next writes to the bot or presses a button there.

### Changed (basket editor)

- The basket window shows the weights first: one line per token (asset, chain, cost of one buy, weight), and the basket's total, chains, typical batch and
  next buys always in view beside them. A row opens its details: where it is bought, its cost by size, its fallbacks. A new basket starts empty.

### Added (wide baskets, several chains)

- A basket holds up to 60 tokens (was 20), the same number in the API, the panel, the command line and for agents. From 20 Solana tokens without a
  Jupiter key the basket editor says that the buys come slowly.
- KyberSwap pays the recipient of a direct delivery itself: one transaction instead of two. The address is checked at the quote, at the build and on the
  bytes that are signed; checked against live builds, not with real money.
- Readiness says when Ethereum gas is in the dearest quarter of the last days and which hours were cheaper. The API and agents
  show it, the panel doesn't yet.
- Backpack Securities' tokenized stocks and ETFs on Solana (78 tokens). The engine never chooses or recommends them, you add them by hand: one key of the
  issuer can freeze, pause or move them ([ADR 0027](docs/adr/0027-backpack-stocks-on-solana.md)).
- A strategy may wait up to 12 hours for a cheaper network fee on Ethereum. Off by default; "Buy now" never waits
  ([ADR 0025](docs/adr/0025-wait-for-cheap-ethereum-gas.md)).
- The engine can close empty Solana token accounts by itself, so their deposit comes back: Settings › Mode & limits, off by default
  ([ADR 0026](docs/adr/0026-reclaim-solana-rent.md)).

### Changed (fees and transfers between chains)

- **"auto" buys fewer tokens at a time, each larger**, so that a buy's network fee stays within a quarter of the limit. The other tokens get their turn
  with later deposits, and weights take longer to settle. Choose "all" to buy the whole basket every time; a strategy with a catch-up speed keeps the old count
  ([ADR 0024](docs/adr/0024-auto-buys-fewer-larger.md)).
- What the chains of a strategy owe each other is netted over all of them, and USDT against USDC while two price sources agree that both are within
  0.25% of $1. Small deposits need fewer transfers ([ADR 0028](docs/adr/0028-net-debts-over-all-lanes-and-both-coins.md)).
- The buy's fee limit is checked against the fee of the Solana transaction that is signed, not only against the estimate.
- On BNB Smart Chain and Ethereum one refill brings coin for the whole batch: 20 of 20 buys go through where 16 did. A refill too small to
  start a buy isn't bought; the pot says how much coin is missing.
- The cost of a transfer follows current network fees. The smallest transfer shown is the one the engine moves: Ethereum to BNB Smart Chain, $13.05.
- A threshold strategy counts what arrives, not what is sent. Money no longer moves when the lane couldn't buy with it, or to a chain that is down.
- A lane is told of money and approvals at once instead of on the next minute; a deposit is signed in the step that sees its approval mined.

### Fixed (fees and transfers between chains)

- A transfer that Relay kept refunding was started again at once, each time paying the origin's fees. Refunds now count towards the pause (up to 30 minutes).
- Two transfers from one wallet could sign with the same nonce; one is in flight at a time now.
- One bad quote on a small buy kept a token from being bought for several deposits.
- Placement and the basket check priced moves by a route that the engine doesn't run.
- Money left on a chain that the basket no longer uses is shown with its sum and reason.

### Fixed (the pass over the repository)

- **Command line and MCP: an amount with a comma is refused.** `diversify withdraw --amount 0,25` sent 25. Write a decimal point and no thousands
  separators: `0.25`, `1250.5`. `1,000`, which was read as 1000, is refused too.
- A transfer request rejected, lapsed or stopped by the emergency stop while its approval waited for the network fee is no longer sent.
- The gas refill sells the token worth the most dollars, not the one with the most base units.
- A queue of more than 200 due operations no longer hides the ones behind them.
- A failed database read at the start of a deposit scan no longer stops the scans of that chain until a restart.
- The next switch of a monthly rotation anchored on the 29th to 31st is shown as it happens: on the 1st after a month without that day. The
  engine switched on the 1st before too, and named a later day.
- A transfer between chains that waits longer than usual is looked at less often, as meant: the wait was counted from the last look, so never
  seemed long.
- Solana: an endpoint's "not found" is an answer, not a refusal of the endpoint; token names from Jupiter are kept for six hours.
- Telegram: a request that is never answered ends after 15 seconds (45 with a picture) instead of holding all later alerts for up to 5 minutes, and
  removing or changing the bot no longer waits up to a minute after a failed poll.
- The panel shows a strategy's pot as it changes; it stayed as it was until the window got the focus back or the page was reloaded.
- The panel catches up on what it missed while its live connection was down, and opens a new one when a proxy refused it.
- One failed check of the session or the vault no longer replaces an open page and what was typed on it.
- After an update, a tab that was open reloads itself instead of going blank; a page that breaks says so in its place. After a restart of the
  server an open tab notices that the vault is locked.
- `diversify watch` no longer announces old operations as new, or ends with exit code 1 for them. `diversify plan` lists what changes only once.

### Changed (speed)

- The panel asks for fresh data at most once a second during a batch: one deposit with three buys made the Wallets page send 484 requests, now 30.
- The panel's files are sent compressed and kept by the browser: the first load of Home is 0.85 MB instead of 2.4 MB.
- With years of history the check of the books no longer holds up the engine: [docs/PERFORMANCE.md](docs/PERFORMANCE.md), "Long histories".
- A price that is due is asked for once, however many pages and strategies need it.
- An API key's "last used" is written at most once a minute. A missing file under `/assets/` answers 404 instead of the page.

### Added (connecting)

- ChatGPT, Claude and other AI apps that run on the internet can use diversify ([guide](docs/HOSTED_APPS.md),
  [ADR 0023](docs/adr/0023-a-public-door-for-hosted-apps.md)). Off until you start it: a door for MCP alone, through Tailscale Funnel, your own domain or
  OpenAI's tunnel. You connect an app in Settings › Agents & API keys with a one-time code. Not yet tried with real accounts.
- Keys for the internet: always with an end within 90 days and daily limits of their own, and the only ones the door takes. Making or widening one
  takes the master password.
- An agent gets its API key by a code: `diversify connect` shows it, you approve it in Settings › Agents & API keys with the access and daily limits you choose.
  Nobody copies a key. A `full` key takes the master password. It works from an agent's shell too: the wait can be cut off and taken up again.
- `diversify agent setup <client>`: the key, the MCP connection and, for Claude Code, the skill in one command ([design](docs/design/agent-access.md)).
- `diversify mcp add <client>` connects Claude Code at once and prints the entry for Claude Desktop, Cursor, VS Code, Codex and Gemini. The key is
  kept out of the client's settings; no path to fill in ([design](docs/design/connect.md)).
- `get_permissions`, `diversify status` and `GET /api/whoami` (`blockers`) say what would stop a buy or a send now: a locked vault, the emergency stop,
  real trading not allowed on the server, a used-up daily limit.
- An AI client on another machine without a tunnel or an open port: `diversify mcp config <client> --via-ssh me@server`.
- `bin/diversify`: the command from a link, with Node or, on a Docker host without Node, inside the engine's container.
- Settings › Agents & API keys shows these commands for six clients instead of a template with placeholders.

### Changed (panel)

- Settings has a sidebar (an index on phones), an Overview of where things stand and a search (`/` or Ctrl+K). Trading is now
  Mode & limits, Buying, Cross-chain and Deposits; Integrations is Agents & API keys; Connections is Networks & keys; Security
  is also under Settings. Limits, gas reserve, deposit rules and market data are each saved on their own and show what a
  changed value was. A new API key is made behind "New key". Old links keep working.
- The Overview names a network node that doesn't answer (the health the panel already asks for), and Account no longer repeats
  the trading mode and the vault: Mode & limits and Security own them. Amounts are written with "USD" after the number, a key's
  own limits have a column, and a switch says Saving…, Saved or Couldn't save in its own row.

- One-time codes (a terminal, an agent, the first sign-in) are entered in cells. A whole code goes by itself; the line or the link it stands in can be
  pasted; one wrong character is changed without retyping the rest; a Cyrillic keyboard layout works. A terminal's code from a link still waits
  for your button, and every approval asks what it asked before.
- Settings, the approval dialogs and the first sign-in say the same in fewer words, most of all on a phone. Choices and text fields are no longer
  framed when they have the focus. The account menu is smaller.

### Fixed (command line)

- A key or password pasted the moment the terminal asked for it could stay visible: typing is now hidden before the question shows.

### Added (strategies)

- A strategy can buy on several weekdays and at several times a day, every Nth day or week, on days of the month, and in a time zone with its
  daylight saving ([ADR 0021](docs/adr/0021-flexible-schedules.md)). The panel has it behind "More days, times or a time zone", MCP and the
  command line as `schedule.mode: "calendar"`. Schedules saved before run and read back as they did. An older MCP server or command line can't
  read a strategy with a calendar: update it too.
- The next run is shown while the schedule is edited, by your clock and by the schedule's. API: `state.nextRuns`, the next five times.

### Added (API keys)

- Bounds of one key ([ADR 0020](docs/adr/0020-bounds-of-one-key.md)): only chosen strategies (and those it creates), its own daily limits for buying
  and for sends under the shared ones, and an end. Set in Settings › API keys, with `diversify create-api-key` and `set-key-bounds`, or `PATCH /api/api-keys/:id`; `GET /api/whoami` and the MCP tool
  `get_permissions` tell an agent its bounds and what is left today. Keys that exist have none and work as before.

### Fixed (API keys)

- `POST /api/executions/release-all` with a key counted the held buys it released twice toward the daily limit for buying and could refuse what fit.

### Added (command line)

- `diversify`, the engine from a terminal (`apps/mcp/src/cli.ts`, [design](docs/design/cli.md)). Without a command it stays open: a `/` menu,
  values picked by name, a question before every change, plan mode, the engine's news.
- `diversify login`: confirm a code in the panel (Settings > Account > Terminal) and the terminal may do everything the owner can: withdraw,
  trade, live mode, wallets, keys, the vault. Or sign in with an API key, which keeps its scope and never gets the owner's part.
- `diversify watch`: every buy and send step by step, as it happens, and why it waits. A live screen in a terminal, which also opens by itself
  after a command that starts a buy; lines or `--jsonl` elsewhere. `--wait` follows what a command started and answers with what came of it.
- Names instead of ids and short commands, in the shell too: `diversify run "Weekly mix"`, `diversify history 90d`, `--slippage 1.5` in percent.
  `diversify completion bash|zsh|fish` completes commands, options and the names of your strategies with Tab.
- In the interactive mode the rest of a line is offered in grey (Tab or → takes it), levels, percents and limits are set with ← →, an amount can
  be a part of what the wallet holds, and a basket's weights are changed together on one screen.
- `diversify guide` teaches an AI agent to run the engine from a shell (`--skill`: as a skill file). `commands <words>` finds a command, `--pick`
  keeps only the fields that are needed.
- The brand's mascot on the first screen, while signing in and beside a buy: its face and hands show what the engine does, and it stands still when
  nothing happens.
- A setup as a file: `diversify export-setup` writes baskets and strategies by name, `plan` shows what an edited file would change, `apply` makes
  exactly that. Repeating it changes nothing, a run that broke off is finished by the next one, nothing is ever deleted, and somebody else's change
  in between stops it.
- `diversify check`: one look whether anything needs attention (the vault, the stop, failing or stuck buys, missing money or fees, the books), with
  an exit code for cron.
- Lists as a table for a spreadsheet (`--csv`) or as ids (`--ids`). Profiles (`--profile`, `DIVERSIFY_PROFILE`) keep several engines and several
  agents' keys side by side. All commands on one page: [docs/CLI.md](docs/CLI.md).
- For scripts, every command takes `--json`, `--dry-run`, `--yes` and has fixed exit codes. Stopping never asks.

### Added (MCP)

- `check_basket` (`POST /api/baskets/check`, scope `read`): whether a basket would save, before it is saved, by the rules of saving and storing
  nothing. Tokens by address or by ticker; weights given, equal or by market cap, with a stablecoin share, a cap and a floor; per token what the
  placement rules say, its liquidity, whether its price is believed, halts and look-alikes. What isn't known is said to be unknown.
- `get_portfolio_history`: how the portfolio did over a period and because of what, by asset, strategy, kind or chain, apart from money added;
  the yearly return from 180 days on. `GET /api/portfolio` takes `groupBy` and `days`.

- MCP over HTTP (`main.ts --http`, or the compose profile `mcp`) for clients that can't start a process. Off by default, on this machine only
  unless told otherwise; every client sends its own API key ([setup](apps/mcp/README.md#over-http)).
- `prepare_run` and `fund_strategy` take whole tokens with `unit: "token"`; `get_run_status` waits with `waitSeconds`. More refusals say what to do
  next, and answers give the ids, addresses and readable amounts the next step needs.

### Changed (MCP)

- The MCP server speaks protocol 2026-07-28 as well as 2025-11-25 and older (SDK v2). Client configuration stays the same.
- A tool refuses an argument it does not have instead of ignoring it, and says which ones it takes ([UPGRADING](UPGRADING.md)).
- A write that could not even connect to the engine is now `retryable: true`: nothing was sent. One whose answer was lost still is not.

### Changed (analytics)

- `GET /api/analytics`, and `get_portfolio` and `get_analytics` in MCP, give the same money figures as the Portfolio page and never add test
  trades to real ones ([UPGRADING](UPGRADING.md)). Assets without a price are named with the value.
- `preview_next_split` takes a `basket` that is not saved yet. Agents are told to ask before editing a basket an enabled strategy buys.

### Changed (buys)

- Ethereum and BNB Smart Chain: a batch counts one approval per router instead of one per buy, so a small pot is planned closer to what it
  really costs, and it leaves room for the network fee to rise by 25% before a buy runs. Fewer buys go back to the pot; none pays more than its
  fee limit ([FEES](docs/FEES.md)).
- The fee check counts the gas a swap really needs when that is more than a typical swap's.
- A finished batch shows the network fees it paid and their share of what it bought, in place of the estimate (`fees` in
  `GET /api/activity/trace/:id`).
- Ethereum and BNB Smart Chain: a buy that counts on another one's approval waits while that one is tried again, instead of going back to the pot.
- Buys side by side: an approval that looked expired and landed after all leads to a new quote, so two buys can't count on the same money.
- Solana: a batch asks the network which token accounts exist in two requests instead of two or three per token.

### Fixed (prices)

- A false DEX price no longer reaches the portfolio, profit, weights, the split of the next batch, limits, routes or charts. $0.82 of TSLAB was
  shown as $5,663.67 after someone opened a pool of 0.0000006 TSLAB against an unknown coin and DexScreener listed it first; dozens of tokens
  were affected. A DEX price now counts only when a pool and an independent source agree (the share's price times the shares per token,
  CoinGecko, DefiLlama), or when pools against known coins hold real money and nobody else prices the token
  ([ADR 0017](docs/adr/0017-trusted-prices.md)).
- A buy waits while a token's pools and the independent sources contradict each other.
- A strategy's value no longer disappears because one token has no DEX price: such a holding counts at the share's or the asset's price, and
  the page says so.
- Liquidity figures count what a pool holds at the believed price, not what it claims.
- Migration v30 empties the prices stored before and today's closes made from them; they are read again within minutes. Buys, money and settings
  are not touched.

### Added (prices)

- A token's page shows apart: the share's price, the DEX price and whether it is trusted, what a buy and a sale were last quoted at, and
  what holdings count it at. API: `market.priceCheck`, `pricing` on `GET /api/tokens/:chain/:address`, `priceBasis` in the analytics.

### Added (portfolio)

- A Portfolio page: everything bought across strategies and chains, what it is worth against the money put in, its value and profit over
  time, and the split by asset, strategy, kind and network. An asset opens into its price, its average price paid and every buy. Real and
  test trades are never added together. `/analytics` leads here.
- Daily closing prices of what was bought are kept in the data file (DefiLlama), fetched once per day and token.

### Changed (panel)

- Every switch between a few options (periods, kinds, networks, modes) is one control with one look: no borders or shadows, and the
  chosen tile glides to its place. On a phone a long row scrolls inside itself.

### Changed (Telegram bot)

- The bot no longer sends a message per event. It has one panel, edited in place, with a picture of the portfolio; one card a day with
  every deposit, buy and transfer between chains; and an alert only when something needs you, which closes itself once it is solved.
- New screens: portfolio, activity, one strategy, what needs you, AI agents, and switches for the reports. Deposit addresses come one
  a page with a copy button. Buttons of older messages still work.
- A skipped buy is a line on the day's card, no longer a message.

### Added (agents ask in Telegram)

- MCP `ask_owner` and `get_owner_answer` (`POST` and `GET /api/owner-questions`): an agent with a `control` key asks the owner a question
  with answer buttons in Telegram. The answer unlocks nothing on the server.

### Security (first send)

- A transaction that was signed but never sent (the emergency stop or a restart came between) no longer goes out after its wallet was
  disabled or its recipient was removed from the address book. It is dropped, and the buy, forward or withdrawal ends as if it had never
  been signed: a buy's money goes back to the pot. A move between chains whose source wallet is disabled ends the same way, and none is
  signed or started from a disabled wallet. What was already sent once is still followed and sent again.

### Changed (an own Solana RPC beside the public ones)

- With both in the list, buys ask your endpoint first and scans, looks and timers the public ones, each falling back to the other: a free key's monthly quota is left for buys.

### Fixed (parked buys)

- A buy or shared transfer that was signed but not sent (the emergency stop, a restart) no longer freezes its wallet when an older buy
  needs the money it holds: it is sent first, as signed.

### Changed (small pots buy)

- "Most tokens per batch: Auto" no longer keeps money waiting because it is spread too thin, in every mode. A pot worth at least one
  smallest buy buys as many tokens as it is worth, those most behind first; the rest go first next time, and what a token got beyond its
  share is counted against it, so the weights come back. A set number, "all" and every limit work as before (ADR 0016).
- Money moves to another chain only when it would buy something there; until then it waits where it landed and says so.

### Added (small pots buy)

- A pot too small to buy says what to send, in which coin and to which address, with the split of a deposit over the chains counted in:
  in the strategy, the API (`topUp`) and `list_strategy_lanes`.

### Fixed (small pots buy)

- A move between chains whose transaction never landed, and which the engine sends again by itself, reads "didn't go through, trying
  again" instead of a red error, and the next one starts at once instead of within 30 seconds.

### Added (faster Solana batches, off by default)

- `DIVERSIFY_PARALLEL_LEGS`: up to four buys of one batch run at a time. Each claims its money, fee and rent before it asks for a price.
- `DIVERSIFY_SWEEP`: up to six bought tokens go to your address in one transaction. A token that can't go with others goes alone.

### Fixed (SOL in a Solana basket)

- A basket's SOL is bought and sent on as SOL. Every such buy was refused before signing ("Simulation returned 0 below the minimum"):
  the swap pays plain SOL, and the check looked for wrapped SOL.
- What the fee reserve keeps of a bought coin stays owed to your address: it is sent by itself once the wallet has room, or with the
  next transfer. The panel, the API and MCP say how much was kept. A transfer with no room at all waits; it used to end unsent.
- Bought SOL that stays on the wallet is not offered by "Use wallet balance", and gas is refilled before fees eat into it.

### Fixed (money at the edges)

- A buy that is sent on to an address can't lose that transfer any more: it is recorded together with the buy. A buy an older version
  left without one is not sent by itself, since its tokens may have been moved by hand: Home lists it until you dismiss it.
- Enabled strategies on one wallet can't take more than 100% of the same coin together: saving or turning one on is refused, and so is
  a basket edit that would lead to it. Strategies that already do keep running, and the Strategies page shows it.
- A deposit first seen more than 24 hours late is still not invested by itself, but you are told: in the log, in Telegram and on the deposit.
- Turning a strategy on picks up missed deposits only while their money is still free on the wallet, and not once you used that coin by
  hand; the same from the panel, an edit and Telegram. Money that arrived meanwhile is left to the deposit scan, so it is never credited
  twice, even when the missed deposit was sent away outside the engine. A closed strategy can't be turned on from Telegram.
- A move between chains without the coin for its fee, or with too little on the wallet, says so and waits longer each time instead of
  starting again every 10 minutes.
- A refill of the fee coin runs while the coin left pays for its own swap.
- Unlocking the vault while its password is being changed never keeps the old key, and a check of the old password that overlaps the
  change no longer passes.
- Setting the Telegram bot up again can't bring back a used bind link.
- A transfer is not signed once its recipient has left the address book, even while it was being simulated.
- Locking the vault while an unlock, its creation or a restore is still working on the password keeps it locked.
- A withdrawal or buy made on paper no longer keeps a real missed deposit from being credited.
- On Solana, 'Use wallet balance' and turning a strategy on use only money whose deposits the scan has read, as on the EVM chains:
  money that arrived a moment ago can't be credited twice. Until it is read they say so.
- An API key revoked while the signature of its send waits for the node: nothing is signed.
- A wallet that another strategy had before counts deposits only since the new one got it, also when it was never scanned, and also when
  both had it before wallets were given out one by one (corrected at the next start).
- A passkey request started before the vault was locked no longer unlocks it.
- An engine stopped right after a strategy was turned on picks up its missed deposits at the next start.
- On Solana, a transaction no node returns holds 'Use wallet balance' back only while its deposit could still be invested (24 hours by
  default), not for good. A node behind the one that gave the balance is not asked whether something arrived.
- With strategies already over 100% on one wallet, an edit that drops a token from a basket can't make them share that token too.
- A withdrawal waiting to be made on paper keeps no real money back.
- A command of the CLI doesn't update the database while an engine runs on it.
- The Telegram message that buying waits for the locked vault is sent again when it did not get through.

### Added (locked vault, updates)

- After a restart with a locked vault the Telegram bot says that buying waits, and reminds once while money waits. The bot token is
  therefore kept outside the vault, sealed with `telegram.key` in the data directory; it moves there at the next unlock.
- Money that waits for the locked vault is listed on Home after 15 minutes.
- An update that changes the database copies it first (the last three copies are kept). It doesn't start without room for the copy, and
  an older version refuses to start on a newer database.

### Changed (Telegram)

- Connecting a bot and every new bind link need the master password. The bound chat is told of a new link, and of losing the bot.

### Fixed (deposit scan on EVM chains)

- A wallet that fell further behind than the nodes keep logs (about 75 minutes on BNB Chain with the default public nodes) catches up
  again. If its balances show that nothing arrived in the blocks no node keeps, it moves on by itself; otherwise you are told once, with
  the blocks and the amount beyond the books, and it stays in the Books window until you use the wallet balance or dismiss it. An own RPC
  with archive logs avoids this.
- A node that serves no logs is no longer asked for them, and its refusal no longer hides the error of the node that does. Nodes with a
  short range limit are asked in smaller pieces.
- One wallet that can't be read no longer makes its whole chain look broken, and a failing scan is reported once, not every minute.
- "Use wallet balance" and one-time runs leave out money that has just arrived and is about to be credited as a deposit, so it can't be
  credited twice. When that can't be told yet, they ask you to try again in a few minutes.
- A strategy turned on after its wallet's balance was used by hand no longer credits the deposits that money came from a second time.
  What is left of them is shown in the Books window until you use or dismiss it.
- While a move between chains is unfinished, the scan of its wallets does not skip blocks nobody can read: the Books window names the
  wallet; if the transfer has stopped, mark it as lost, and what did arrive is listed there. A transfer you started yourself can't be
  marked as lost: open it to see why it stopped, or add a node that keeps older blocks.
- A strategy turned on, or money claimed, while a one-time run is being prepared can no longer have the same money counted twice.

### Fixed (moves between chains, after the last review)

- A step working from an old reading of a move can't end it and give its money back once the deposit is signed or sent; a deposit that
  reverted is never signed again after a crash; an approval whose order expired is no longer sent.
- A payment Relay names counts only if the chain shows it came from Relay, after the move's deposit and in the right amount. Otherwise it
  stays visible and the move asks you, so your own deposit is never taken for a refund.
- A move whose transaction the network doesn't take within 30 minutes says so, and how to end it.
- A quote without an approval is no longer refused for the approval's fee; the deposit list no longer fails on money that came back
  thousands of times.

### Fixed (money kept for a token)

- A token taken out of a basket that a rotation doesn't use today can no longer be bought from money kept for it when the edit lands
  while the batch is being planned; that money is free again at once.
- "Most tokens per batch" counts the tokens bought from kept money too; those over it are bought in the next batches.
- Money waiting for a venue's smallest order stays with its token when other weights change in a basket over several chains, and when
  the buy it made up isn't signed yet.

### Changed (notifications)

- **One pop-up per operation.** A deposit (several at once share one), a finished batch (what was bought, not each buy), money that
  arrived on the other chain or came back, and failures in the error catalog's words with where to fix them. A move waiting for your
  approval keeps its pop-up until handled and opens from it. "View" opens that very item. Nothing is repeated by a reload or a second
  tab, and what you just did on screen is not announced back.
- Closing a strategy and converting never print raw base units for a coin whose decimals are unknown; the server's refusals and
  a move's notes give amounts with the coin too.
- "View" is a quiet button (only "Review" and a fix are filled); on a wide screen pop-ups are wider and sit at the bottom right,
  clear of page actions.
- The chain filter of Activity finds a buy under the chain it was bought on.

### Added (moves in Activity)

- **A move between chains is its own row in Activity**, where it happened: from and to, sent and received, what it cost, its state and
  how long it took; opened, its steps with times, both transactions and links to the deposit and the buy (and back). A waiting one is
  approved from the row. A "Moves between chains" filter. Money arriving from your own other chain is no longer listed, announced or
  counted as a deposit (panel, Home, Telegram, MCP).

### Fixed (notifications)

- **A deposit is never announced in raw base units** ("5000000000000000000"): the pop-up gets the coin and its decimals, and a token
  that cannot be read is "a deposit of an unknown token", in the panel, the log and Telegram.

### Security

- **A swap's facts come from our own node, not from Jupiter.** Expiry is judged by our node's block height and blockhash; an order id
  Jupiter returns counts only if that transaction carries the wallet's signature; a plain Jupiter swap is held to the exact input, the
  wallet's own accounts and the approved minimum, and its simulation must show nothing else leaving the wallet.
- **Revoking an API key stops what it started**: the key is checked before every signature. The master password, asked for again on
  sensitive actions, goes through one shared attempt limiter.

### Added

- **Every error in the panel's language**: refusals, waits, notes, connection tests and the system log read in Ukrainian and plainer
  English; the API and MCP keep the server's text. A basket refused because of a strategy names it and leads to its missing address,
  which can now be saved before the basket buys on that network. Error bodies may carry `about`.
- **Duplicate a basket or a strategy** from its menu (also an archived strategy). The copy is a new one, saved only when you say so; a
  strategy's copy gets its own address and starts switched off, with moves between chains off.

- **Protection modes and retries** (Careful, Balanced, Persistent, Custom): a refused swap is tried again within `retryMinutes` with a
  fresh quote, other venues and then a fixed smaller slice, never with a higher slippage. ADR 0008.
- **Books check** every five minutes (`GET /api/diagnostics/books`, MCP `get_books_status`): wallet balances against what the strategies
  hold. Money returns to a pot only with proof that its transaction never landed.
- **Asset catalog** (`GET /api/assets/catalog`, MCP `browse_assets`): stocks, funds, metals and coins by theme, each with the issuer and
  chain the rules choose, what stands behind it (metal, futures, miners) and its unit. Funds are told by the Nasdaq Trader directory.
  Matrixdock's gold (XAUm) is offered on three chains; 72 known look-alikes are refused by address. ADR 0012.
- **Ondo tokens on Solana get measured liquidity** while Jupiter's order venue is on, and a buy under its $1 minimum says so.
- **Where to buy an asset**: chains and issuers compared by cost, depth and rules in the finder, picker and basket.
- **Error index** at `/help/errors`: what happened, whether money is affected, and a link that prefills a safe fix.
- **MCP scope `full`**: sends free balance to the owner's own wallets and address book only, $500 per rolling 24 hours by default.
  Existing keys keep their scope. ADR 0009.
- **A daily limit on what API keys buy and put into strategies**: $500 per rolling 24 hours for all keys together, apart from the send
  limit; raising it needs the master password. Existing keys fall under it too.
- **Sign-in**: a shorter first run, the list of sessions and their revocation.
- **The watchlist lives on the server**: the same on every device, moved there once from the browser. API keys can read it, only the
  owner changes it (`/api/watchlist`).
- **Market figures for the whole catalog**: DexScreener is asked for what you hold first, then baskets, the watchlist, the page on screen
  and the rest, within a budget of its own that no buy waits behind.
- **A price for tokens without a DEX pair**, from DefiLlama, with its own time. For show only: no buy is checked against it.
- **The share's price and the company's market cap for tokenized stocks**, the same for every issuer's token. Market caps come from SEC EDGAR and need `DIVERSIFY_SEC_CONTACT`; without it, and for ETFs or companies without a count, the panel says why there is none. Sources, order and request budget: `docs/MARKET_DATA.md`.

### Changed

- **A token only one venue fills waits for that venue's smallest order** (Ondo on Solana: $1 at Jupiter's order venue) and keeps its own share
  in the pot, with how much is there of how much is needed, instead of being refused again and again. The other assets are bought as
  usual; a rotation, an edit of other weights or a second deposit coin doesn't disturb the wait. ADR 0013.
- **A daily cap that leaves less than such an order for today** makes the buy wait for the next UTC day instead of setting the token aside.
- **Deposit scans no longer trip a small Solana node's rate limit**: background requests start 125 ms apart, and after a 429 the engine asks
  less often for 5 minutes.
- **Measuring liquidity on Solana takes about 40% fewer Jupiter requests.** The order venue was asked for an order in nobody's name and always
  refused ("Winning quote has no transaction"); it is no longer asked.
- **Jupiter's order venue is asked only where it can win**: not when the ordinary route of a coin already pays our own fresh price within
  the venue's margin, and not again for a while after it refused the pair (its smallest order, the asset it takes, no fill twice). Where
  the ordinary route is refused it is still asked.
- **A token's daily risk analysis no longer holds up its buy**: it is made again once the batch is done. The flags are for reading and
  never decided a buy; a strategy with a minimum of liquidity still gets fresh market data first.
- **A Solana transaction in flight is looked at every half second** for its first 15 seconds instead of every 1.5 s, shared between
  wallets so a public RPC's limits hold: a buy and its forward each end about a second sooner.
- **A buy's network fee is estimated before its quote**, so on a slow Jupiter the quote no longer ages past 5 s and is not asked for twice.

### Fixed

- **A stock's alternative must be the same share**: another company's token is refused, and one saved before is no longer bought in its
  place; the log says which to remove. Known look-alikes are refused in baskets, new strategies, manual buys and conversions.
- **One odd answer of an issuer's list changes nothing known**: no mass halt, no renamed shares, no second address without a second source.
- **Two companies with one ticker are never offered for each other** (Air Liquide and Arteris both read `AIP`): a share is told by its ISIN,
  and one listed outside the US can't be added to a basket until its exchange's hours are known. Baskets that hold one keep buying it.
  Tokens an issuer only takes back count as halted, PAXG on Solana counts as Paxos' own, and decimals are read on chain.
- A stock token counts as the shares its issuer says (Ondo on Solana, bStocks), so its premium is no longer overstated. ADR 0010.
- The chain's own coin under the gas reserve waits for more instead of being planned again and again.
- A price's age is the age of the price itself; an old one still holds back a bad Jupiter quote.
- A buy recorded by an older version never refunds on a guess.

- **A Solana wallet idle for a few days stopped seeing deposits.** The deposit scan asks for signatures newer than the last one it
  saw; public RPCs keep two or three days of history and refuse a request bounded by an older signature (-32020 "Transaction …
  not found"), so the scan failed every time and the cursor never moved (seen live: a USDT deposit on 2026-12-17 was not detected,
  cursor stuck since 2026-12-12). It now falls back to the cursor's slot height.

### Added

- **Telegram reports lane transfers and any bridge that needs you.** A bridge that stopped with money possibly in transit
  (`RECOVERY_REQUIRED`, a lane transfer or your own) pings with its strategy, chains, coin, amount and reason, and points to Resolve
  in Activity › Transfers (under the failures report); a live lane transfer's start and its end (delivered, refunded, failed) arrive as
  silent messages (under the confirmations report). Paper transfers stay quiet. See [docs/CHAIN_LANES.md](docs/CHAIN_LANES.md).
- **KyberSwap as a second venue on Ethereum and BNB Chain (`settings.venues.kyberswap`, off by default, owner only).** Needs no key
  (`DIVERSIFY_KYBER_API_KEY` only raises its rate limit). Its prices are read always, beside the on-chain routes, so a market maker's
  depth shows where the pools are thin (live: TSLAon on BNB Chain at $10k through `pmm-1` while its pools hold a few thousand
  dollars); a buy goes through it only when the switch is on and it pays at least `minAdvantageBps` more than the pinned route. The
  transaction is built only for a route that would win, and checked before any signature (`chains/evm/kyber-guard.ts`): the pinned
  router and executor, the wallet as the only recipient, the exact tokens and amount, no fee, no permit, a floor no lower than ours,
  nothing but `swap` in canonical encoding; approvals are exact, to the router. Its quote, like any EVM venue's (the Uniswap Trading API too), must meet our own prices: a venue
  quote paying less than they say, or one we have no price for, is refused, since with no pinned quote nothing on-chain anchors its
  minimum; a quote taken before the owner turned a venue off is not signed after. A venue that could not answer (429, timeout) now reads
  "not measured", never "no liquidity". See [docs/ASSET_PLACEMENT.md](docs/ASSET_PLACEMENT.md), "KyberSwap".
- **The next-batch preview shows every lane of a strategy with a basket across chains.** One section per chain, the strategy's own
  first: what is owed to it from other chains and what that waits for, then its size, fee, buys and delivery address, or why it
  waits. Each lane is planned on its own wallet and chain (`POST /api/strategies/:id/preview` gained `lanes`; MCP `preview_batch`
  prints them), and a one-time run can pay from any lane's wallet. A strategy on one chain looks and behaves as before.
- **Delivery per chain family: a strategy with a basket across chains can send what it buys to your addresses.** A destination
  keeps `address` for the strategy's own chain family and takes `family: { evm?, solana? }` for the other; a strategy that forwards
  needs an address for every family its baskets buy on (one EVM address covers Ethereum and BNB Smart Chain, saved for both), checked
  when the strategy is saved and when a basket edit adds a family. Each lane sends what it buys on its own chain to its family's
  address under the strategy's delivery policy; nothing bought crosses chains. Panel: one address per family under Bought assets;
  MCP: `destination.family`. Strategies saved before are unchanged. See [docs/CHAIN_LANES.md](docs/CHAIN_LANES.md), phase 6.
- **Lane funder: a strategy's money moves between its own chains by itself (Relay, USDT and USDC only).** What a deposit owes to
  another chain's lane is summed per wallet and coin, quoted and verified, and moved once the fresh quote costs at most
  *Max bridge fee*; below that it waits and grows with the next deposits. Off until the owner turns on `crossChain.enabled` and the
  new owner-only `autoLanes`; capped by `maxInTransitUsd` and `dailyTransferUsd`; every signature is preceded by a second, full
  verification of the quote against the strategy's own wallets. Arrivals and refunds are credited once; deposits are held while a
  transfer may still pay into the wallet. On paper a transfer is delivered at once at the quoted output. Schema v20.
  `DIVERSIFY_RELAY_API_KEY` is optional. A switch turned off mid-transfer never strands it: a transfer whose deposit never left
  ends once its Relay order expires and its credits return; a closed strategy's transfer signs nothing more. A Solana deposit is
  signed only when its simulation shows the wallet giving exactly the amount of the coin, no other token, and SOL only for the fee
  and rent (Relay's program is upgradeable). See [docs/CHAIN_LANES.md](docs/CHAIN_LANES.md), phase 4.
- **Lanes, review fixes.** Money owed to a chain that left the basket is freed for the lane it sits on instead of being bridged; a
  pause or retry storm holds back one lane, not the strategy (the daily cap still stops all); a lane wallet can't be given to a second
  strategy; basket edits skip closed strategies; a lane's error is recorded on that lane; owed money within the fee limit shows the
  amount that moves, not "never". See [docs/CHAIN_LANES.md](docs/CHAIN_LANES.md).
- **Lanes keep money where it landed and move it only when it is needed.** A deposit's stablecoin share stays on the chain it landed on
  and is never bridged (it is booked as cash kept there); a deposit below `minDepositUsd` is set aside whole, the parts owed to other
  lanes included (they used to be bridged and spent on arrival); and on a strategy with an interval schedule the lane funder moves
  what is owed in one transfer shortly before the destination lane's next buy (30 minutes ahead, at once when it is due) instead of as
  soon as the fee limit allows; on a threshold strategy it moves once the lane's pot plus everything owed to it reaches the minimum
  batch (the strategy's state says "Moves when the lane's pot reaches $X"). Strategies that spend deposits as they come move money as
  before. See [docs/CHAIN_LANES.md](docs/CHAIN_LANES.md).
- **Relay API key in Settings › Connections, and Relay's `/quote/v3` when there is one.** Set it in the panel (owner only, masked,
  applies at once, checked with one small read-only request) or in `DIVERSIFY_RELAY_API_KEY`; without a key the old keyless
  `/quote/v2` keeps working until Relay retires it on 2027-02-23. With a key, quotes are asked of `/quote/v3`, read on a strict schema
  and verified exactly as before; a v3 answer with anything the parser does not understand (a signature step, an unknown step,
  an app fee) is refused. Every key row now says in one line what it serves (swaps, transfers, prices, ranking) and on which chains.
  `/quote/v3` has not been seen live (no key was available): its test fixtures are derived from the recorded v2 quotes.
- **Basket across chains: a preview (Settings › Cross-chain › Basket across chains, `POST /api/crosschain/lanes/preview`, MCP
  `preview_chain_lanes`).** For a basket whose weight sits on several chains it splits a deposit of USDT or USDC by chain, prices
  moving every other chain's share there (Relay, Circle CCTP, a swap into the coin that chain buys with), says which shares wait
  for an amount worth moving, and shows the same basket fed from every stablecoin of its chains at $2 to $1,000, now and over
  time. Arithmetic over a route model fitted from 60 read-only Relay quotes (2026-12-17); moves between chains are priced, not
  run. The protocol for running them, in phases: [docs/CHAIN_LANES.md](docs/CHAIN_LANES.md).
- **Asset placement: pick the asset, the engine picks where (Baskets › Find an asset, `POST /api/assets/placement`, MCP
  `recommend_asset_placement`).** Kind (crypto, stocks, ETFs, metals), then the asset, then every issuer's token on every chain,
  checked against binding rules (the issuer's own address, not halted, native rather than bridged, liquidity proven by pools or a
  market maker's quote at the size, impact and network fee within limits, money able to reach the chain) and ranked by the
  expected cost of one buy. Gold is Tether's XAUt and Paxos' PAXG by their published addresses only. Rules: `AGENTS.md`;
  algorithm and sources: [docs/ASSET_PLACEMENT.md](docs/ASSET_PLACEMENT.md); decision: ADR 0002.
- **Liquidity in one look (basket editor, Find an asset, `POST /api/liquidity`, MCP `get_liquidity`).** Every token gets a profile
  from executable quotes at $10, $100, $1k and $10k: a grade (deep, OK, thin, not buyable, market closed), "comfortable up to"
  (within 0.5% one way, from the buy upward), how far it was tested; pools and volume only as context. Looking measures: a queue
  measures what the panel shows (and enabled strategies' tokens every 12 h; stocks in the US session), yields to buys and backs
  off. The basket editor says, per row, when one buy is above the comfortable size, above the limit, or below the network-fee
  minimum; it never changes a weight. Based on a live study of 127 stock and 30 crypto and gold tokens
  ([docs/research/2026-12-17-liquidity.md](docs/research/2026-12-17-liquidity.md), ADR 0003).
- **Thin tokens are bought in slices** (ADR 0004). A strategy's buy that the token's last measurement (under a day old) says costs
  more than the strategy's price impact limit is cut to the largest measured size within it, never below the smallest buy whose
  network fee fits the fee limit; the rest goes back kept for the token and its next slice waits 30 minutes. Before, such a buy
  was refused and its money came back to be spent at once with the next share, so every attempt was larger and a thin token
  could fall behind its weight for good. Weights never change; nothing is cut without a measurement.

### Changed

- **The baskets page is a table.** One row per basket with its contents, chains and strategies in columns that line up; what is wrong with
  an asset is marked on it and said under the bar, and a row opens to every asset with its share, money per buy and measured cost.

- **A deposit buys on the chain it lands on while "Moves between chains" is off**, and a new strategy starts with it off. Money set aside
  for another chain by a strategy that is off is freed. Existing strategies keep their settings. ADR 0011.
- **A second chain starts with moves off.** An edit of a basket or strategy that takes a strategy from one chain to several turns its
  "Moves between chains" off; the answer names it in `movesTurnedOff`, and the owner turns it on afterwards. ADR 0011.
- **Moves between chains, review fixes.** The switch is checked again right before the key signs, and a signed transaction never sent is
  dropped when it goes off. A move's cost uses a price at most 15 minutes old and the fee that will be signed (`costUsd`, `costPct` in
  the quote). A cancelled withdrawal no longer brings back a settled debt.
  Two engines on one database can't send and drop the same transaction, and nothing is signed without the fee room an ordinary
  transaction has. A deposit's summary follows a withdrawal's fee refund and stays fast however often money went round.
- **Why money for another chain waits is the engine's own last answer** (a quote over the limit, no answer from the provider, a cap, the
  vault), with a code, figures and a time, in the panel's data, the API and MCP; it survives a restart.
- **The bridge fee limit covers the network fee too**: a transfer between a strategy's chains moves only when everything it costs fits.
- **Chains that owe each other settle it in the books**: only the difference is ever moved, the same coin only.
- **"Bought" means confirmed**: a deposit's split says "Buying" until then; the API's deposit lists carry a summary of each deposit.
- **New strategies use the sectioned settings** of a saved strategy: one group at a time with the same list on the left (a
  menu on a phone), opening on the name; "Next" walks name, deposits, what to buy, when and where purchases go; Save opens the
  first group with a problem. The single long form with its summary rail and details list is gone.
- **The account menu is smaller**: 20rem instead of 25rem, with smaller type, icons and rows.
- **Liquidity: a venue that didn't answer is "not measured", never "no liquidity".** A rate limit, a closed market, missing data
  or our own gas no longer grades a token "none" or fails placement; only statuses that are about the token itself do. The
  measurement queue retries a half answer (keeping the last good measurement until the last try), keeps at most three buy sizes
  per queued token, measures again when a buy is larger than the last measurement covers, and can't run two loops after a
  restart. The catalog's 10-minute market refresh no longer reads pool lists (one request per token).
- **Placement**: a crypto token whose name carries a bridge's mark (Binance-Peg, Wormhole, Portal, Bridged, …) is a bridged copy;
  a note says when moving money between chains is priced but not run here yet.
- **Chain lanes preview**: a waiting share's minimum is rounded up to the cent, and a scenario whose waiting shares will move on a
  route this engine runs counts as runnable. The cross-chain planner reads a buy's cost the ADR 0003 way.

- **Placement's liquidity rule is proven by a quote, not by pools** (ADR 0003): an executable quote at the buy's size, from any
  venue; pools only as a trust floor and only those against stablecoins and major coins (`TokenMarket.poolsUsd`); the 100×
  multiple is gone; a buy's cost is the larger of half the round trip and the buy's own impact. Tether's XAUt0 (BNB, Solana)
  and Paxos' PAXG on Solana are pinned as the issuers' bridged copies.

### Changed

- **Stock buys go through USDC when that fills them better (Solana, the "USDC leg").** JupiterZ market makers quote xStocks and
  Ondo tokens only against USDC, so a pot in USDT reached nothing but thin AMM pools (Vx: a $721 pool, 10.8% price impact;
  IBMx: 3.2% over the share). With `venues.jupiterOrder` on, a stock buy from another asset is also quoted through USDC; when
  that pays more than the direct route by `minAdvantageBps`, or the direct route fails a check the route through USDC passes,
  the buy becomes its conversion: the pot's USDT is swapped to USDC on the wallet, what arrived is kept in the pot for the same
  stock (one credit per conversion, so a restart can't credit it twice), and the next batch buys the stock from it in one leg,
  through every check (independent price, premium, impact). A refused buy keeps the USDC for the stock; the next attempt starts
  from USDC. Both swaps (and the forward) count against `maxFeePct`. Statistics and the daily caps leave conversions out; the
  strategy's books count their output as `convertedIn`. The execution reads "USDT → USDC via …; then USDC → Vx via JupiterZ".
- **`direct_or_forward` uses the order venue for stocks.** A stock buy delivered directly never saw JupiterZ (its transactions are
  not proven to pay a third party); where the strategy allows forwarding and the venue pays better (or the direct route is
  refused), the stock is now bought to the wallet and forwarded once. `direct_or_defer` is unchanged.
- **A refused pinned route no longer needs the venue's margin for stocks.** When Metis's quote fails a check (impact, premium, the
  aggregator check), any better quote of the order venue is taken (`minAdvantageBps` still applies when both pass).
- **`direct_or_defer` says when only the order venue fills a stock.** The refusal names the venue and what would buy it now
  (delivery "direct, else forward"); its hold (`venue_only`) applies only to strategies that never forward.

- **A token's hold is read against each strategy's own rules.** No share price or a closed session no longer keeps an
  `ANY_TIME_DEX` strategy off a stock another strategy's policy waits for, and a premium hold applies only to strategies whose
  limit it is over (pre-market IBMx 3.2%: a 2% limit waits, 4% buys). A change of a strategy's policy, premium limit or last-close
  limit looks at the tokens held under the old rules again at once: they no longer have to be cleared in the database by hand.
- **Readiness never says "waiting for the session" under `ANY_TIME_DEX`:** a stock it buys without a share price reads "buys now
  at the DEX price".

- **New strategies buy at once by default (`ANY_TIME_DEX`), on every chain.** The panel's new-strategy form starts on it, and
  `POST /api/strategies` uses it when the request names no policy (neither `pricingPolicy` nor `stockRules.tradingHours`). A
  request that sends the older `stockRules.tradingHours` keeps the policy it stands for; saved strategies keep theirs.

### Added

- **Tradability names the best executable path for stocks.** An assessment of a tokenized stock also quotes each other stablecoin of
  the chain straight to it and through the hub (Solana: USDT → USDC → the stock through JupiterZ), with what each costs against
  the buy from the quote asset and which one the engine takes (`sizes[].paths`; MCP `get_tradability` lists them). The catalog's
  availability says what fills a buy (`venue`: `jupiter-order` is a market maker), and the token list shows "+ market maker" next
  to a thin pool instead of warning about it. Readiness says each token's route (`direct`, `via_hub`, `alternative`).
- **Fallbacks from other issuers, one click away.** A basket stock now offers the same share from other issuers on the basket's
  chain (xStocks, Ondo, bStocks; deepest pool first, halted ones never) as its alternatives in the basket editor. The strategy
  buys a fallback only while the item's own token can't be. `GET /api/baskets/:id/alternatives` lists them; MCP `analyze_basket`
  reports them with how each is bought (Ondo: with USDC through the order venue, mostly in US market hours).
- **Overnight share price from the issuer.** xStocks trades 24/5 (its API reports an `overnight` period with its own order
  limits); its quote now counts as a current share price overnight (20:00 to 04:00 New York, into a trading day) while it moves
  away from its last quote of the session before. An unchanged quote is the close and never counts. So
  `TWENTY_FOUR_SEVEN_VERIFIED` buys on weekday nights and `ANY_TIME_DEX` checks the premium then instead of going at the DEX
  price; a policy's wait now ends at its next priced window (Sunday 20:00 New York after a weekend), not always at the open.
- **The owner's default pricing policy.** `Settings.defaultPricingPolicy` (initially `ANY_TIME_DEX`) is what
  `POST /api/strategies` uses when a request names no policy. `POST /api/strategies/pricing-policy` previews (`dryRun`, the
  default) which strategies a policy would change, with their unsigned buys, and applies it (admin scope, like an edit of one strategy's policy); each change replans.
- **Market status.** `GET /api/market`: the US market phase now (pre, regular, post, overnight, closed), when it changes, and
  which reference sources price the share in each part of the day. MCP `get_market_status`.
- **Why a strategy's stocks wait.** `Strategy.state.stockWaits` lists each waiting stock with its reason in numbers (the session
  and when it opens, a premium against the limit, the smallest buy that passes the price check); readiness gains `stockWindow`
  (when the policy lets the next stock buy run, and whether against a share price or at the DEX price) and per-token `hold`.
- **Optional guard for buys without a share price.** `stockRules.maxLastClosePremiumPct` (`ANY_TIME_DEX`, off by default): while
  no current share price exists the DEX price may be at most this far above the share's last close.
- **Small buys accumulate to the size the price check passes.** A buy refused because the aggregator pays a few cents less than
  our own prices on a tiny amount (a route's fixed cost) now says about how large a buy would pass, and in the modes that keep a
  token's share its money is kept until it reaches that size instead of retrying every few minutes.
- **Stocks bought the moment money arrives: pricing policy `ANY_TIME_DEX`.** Any hour, at once. While a current share price
  exists (the regular session, and pre-market and after-hours) the premium is checked against it as before; at night, on
  weekends and holidays the buy goes at the DEX price, guarded by the slippage, the price impact limit and the aggregator check
  against our own token prices. Sources that disagree or a pending corporate action still hold it. It may be saved without a
  premium limit.
- **The xStocks issuer price counts in pre-market and after-hours.** Its quote follows the share then (it moves minute to
  minute), so `EXTENDED_HOURS` now buys from 04:00 to 20:00 New York time instead of behaving like `STRICT_MARKET_HOURS`.
- **Transfers you hold to confirm.** Send is Amount → Recipient → Review → Result: the amount is the main figure (token chips,
  25/50/75/Max), the review shows the amount, from, the whole recipient address with its ends emphasised, network and fee in one
  block with LIVE or PAPER beside the title, and the transfer goes only after the button is held until it fills (Space or Enter
  from the keyboard, or "Press twice instead"). A single click or Enter never sends; letting go, leaving the page or a change of
  the fee drops the hold. Picking a saved address's Send skips the Recipient step. The result says Not sent, Sending, Awaiting
  confirmation, Confirmed, Partially completed, Failed or Status unknown, and offers a retry only where nothing left the wallet.
- **Deposit tab in three parts.** Where (the network once, the risk of another network in one visible line), what (the
  strategy's own payment tokens and the fee coin as icons), and a compact Network fees status (have / need with a bar, what is
  missing, Top up, the breakdown on request). The QR code can be enlarged and downloaded.
- **Strategy overview at a glance.** A summary strip (collected, ready to buy, assets, how it buys), the next buy as an amount with
  token icons and "N assets · X% each", readiness as ready / total with one line per reason, delivery as recipient, address and
  method. The engine's own English wording moved to Technical details. Money icons replace the paper plane.

- **Fee policy per strategy.** `feePolicy`: `individual` (each buy within `maxFeePct`, as always), `portfolio` (the batch's buys
  together within `maxFeePct` of what they spend, each capped at `maxLegFeePct`, three times the limit when not set) or `hybrid`
  (portfolio with the cap you set). Each buy carries its share of the budget and the executor holds it to it. Panel: Costs & fees.
  See [docs/FEES.md](docs/FEES.md).
- **Minimum deposit for the whole basket.** Readiness `basketMinimum`: the batch and the deposit that buy every token at once at
  today's fee; MCP `get_strategy_readiness` says it.
- **Transfers between your wallets that an agent may ask for.** `POST /api/transfer-requests` (admin key: free balances only, to
  another of your wallets on the same chain, nothing moves) and approve or reject (owner only, in Wallets). MCP
  `request_wallet_transfer`, `list_transfer_requests`.
- **MCP `get_permissions`** (`GET /api/whoami`): what the connection may do; moving funds is the owner's session's only.

- **Pricing policies for stock buys.** One strategy field, `pricingPolicy`: `STRICT_MARKET_HOURS` (the regular US session, with a
  current reference price), `EXTENDED_HOURS` (also pre-market and after-hours, 04:00 to 20:00 New York, holidays and early closes
  included, with a current extended-hours reference price; no source prices those hours yet, so it behaves like the strict policy and
  says so), `ADAPTIVE` (the regular session; outside it only when two independent current reference prices agree within the premium
  limit) and `TWENTY_FOUR_SEVEN_VERIFIED` (any time, never without a verified current reference price). The older
  `stockRules.tradingHours` and `closedMarket` are still read and written and map to a policy (in the session only is strict, any
  time is `TWENTY_FOUR_SEVEN_VERIFIED`); a strategy saved before keeps its plan. Every policy but the strict one needs
  `stockRules.maxPremiumPct`. A refused stock buy names the check that refused it (`market_session`, `reference_price`,
  `reference_agreement`, `premium`, ...) and when it looks again. A select in the strategy's advanced settings, with an explanation
  each.
- **Catalog filters and company search.** `GET /api/tokens` filters by `issuer`, `availableToBuy`, `availableToSell`,
  `availableForUsd` and `tradingStatus` (`available_now`, `available_from`, `waiting_for_market`, `insufficient_liquidity`,
  `alternative_route`, `restricted`, `data_unavailable`, `not_checked`) from each token's last tradability assessment; a token never
  assessed is `not_checked`, never unavailable, and shows no numbers. Rows carry `availability`. A search for a company in the panel
  groups its tokens by issuer and chain with a comparison (`GET /api/assets/representations`, now with the company name and the same
  reading). MCP `search_tokens` takes the same filters.
- **Reclaim account deposits (Solana).** Empty token accounts (SPL Token and Token-2022) can be closed to get their rent back to the
  same wallet: `GET /api/wallets/:id/token-accounts` (what can be closed, why the rest stays, what it returns and costs) and
  `POST /api/wallets/:id/close-token-accounts` (owner only, idempotent by key, execution kind `close_accounts`). Accounts of
  tokens a strategy still buys or pays with, with a balance, withheld fees or an open buy are kept; the transaction is checked
  before signing. Wallets page: "Reclaim account deposits"; MCP: read-only `list_token_accounts`.
- **Every token, every batch.** `maxAssetsPerBuy: "all"` gives each token of the basket the share its weight sets. A leg smaller than
  the smallest buy worth its network fee is held, not dropped: its money stays in the pot, kept for that token, and later batches
  add to it until what is kept for the token is worth a buy (a token the batch buys anyway takes its kept money along). A pot in
  which no share is worth a buy waits whole. Numbers and `"auto"` work as before.
- **Execution mode** per strategy: `instant` (what strategies always did: buys what is buyable now, drops legs that are too small),
  `adaptive` (buys the legs worth their fee, keeps the rest per token; the default for a new strategy) and `economy` (like adaptive,
  with a leg bought only once its fee is within half of `maxFeePct`). A strategy saved before the setting reads back as `instant`, and
  its plans stay valid (the mode is part of the configuration fingerprint only when it isn't `instant`).
  `GET /api/strategies/:id/readiness` gives each token a `minimum`: the technical minimum buy, the economic minimum its mode plans,
  what is kept for it, what is missing and why.
- **Logical baskets (partial).** A basket item may list `alternatives` (up to 5 other tokens of the same chain, the owner's choice).
  While the item's own token is set aside the planner buys the first alternative that isn't, and never a token that isn't listed; the
  buy records the token bought and, in its params, the item it stands for (`basketToken`). Money returned from it stays kept for the
  item. What the alternatives hold counts toward the item's weight. The basket editor adds and removes alternatives per item.
- **Execution venues (off by default).** `settings.venues`: `jupiterOrder` (Solana, Jupiter Swap API V2 `/order` + `/execute`) and
  `uniswapApi` (Ethereum and BNB Chain, Uniswap Trading API classic routes; needs `DIVERSIFY_UNISWAP_API_KEY` or the panel's key).
  A venue is used only when its quote beats the route pinned in code by `minAdvantageBps` (what the wallet receives, after the
  venue's fees), and only after the transaction it returns passed the venue's own guard (`chains/solana/order-guard.ts`: only the
  verified `jupiterz` RFQ router, paying the wallet itself; `chains/evm/uniswap-guard.ts`: Universal Router calldata, exact Permit2
  allowances). Changed only by the owner's session. See [docs/PROVIDERS.md](docs/PROVIDERS.md).
- **Connections (Settings).** The owner's own service keys (Jupiter, Uniswap, Pyth, CoinGecko) and RPC endpoints per chain, entered
  in the panel: `GET`/`PUT /api/providers` (owner only; keys are returned masked and never logged; a key set in the environment
  wins), `POST /api/providers/test` (a read-only call that checks the key or endpoint). RPC endpoints are the same list as
  Settings › Data sources and apply at once; the Jupiter and Uniswap keys apply at once (the chain's driver is rebuilt); Pyth and
  CoinGecko keys at the next start. Step-by-step setup in Russian: [docs/OWNER_SETUP.ru.md](docs/OWNER_SETUP.ru.md).
- **Cross-chain (off by default).** A read-only route planner (`POST /api/crosschain/preview`; MCP `preview_cross_chain_route`; the
  panel's "Compare routes") weighs buying where the money is, another issuer's token there, a free balance held elsewhere, bridging
  USDC then buying, and waiting, by cost, time, transactions and risks, local first with a minimum gain. Bridge operations for EVM
  chains through Circle CCTP V2 are a persisted state machine (`/api/crosschain/bridges`, owner only, an exact plan approved by
  hash, resumes after a restart, never re-sends a transaction of unknown status); they run only while the owner has turned on
  `Settings > Cross-chain`. Solana legs are plan-only; BNB Smart Chain has no USDC route. See [docs/CROSS_CHAIN.md](docs/CROSS_CHAIN.md).
- **Replanning.** Plans belong to the configuration they were made with (a fingerprint per batch, a version per strategy). After a
  change of basket, weights, maxAssetsPerBuy, price or session rules, fees, DEX, wallet or destination, money an old plan kept for
  a token is free again and unsigned buys of old plans are cancelled with their money back; signed or sent buys settle first.
  `GET /api/strategies/:id/plan-state`, `POST /api/strategies/:id/replan` (dry run by default), `pnpm cli replan [--apply]`;
  MCP `inspect_strategy_state`, `replan_strategy`. The preview answers while waiting (status, reasons, next check).
- **RPC reliability.** SDK errors are read from their fields (no more "Solana error #8100002 … npx decode"); 429 honours
  Retry-After and moves to another endpoint; 403 denies that method on that endpoint instead of retrying it; confirmations and
  withdrawals go before background scans; per-endpoint condition and capabilities (`GET /api/diagnostics/providers`).
- **Withdrawals.** RPC failures before signing wait for the network (up to 6 hours) instead of using up attempts; idempotency
  keys; several assets as one operation (`GET /api/withdrawals/:groupId`) with a retry of the failed one only; phase and funds
  status per execution; the chain's coin is sent last.
- **Primary wallet** per chain (`/api/primary-wallets`, set by the owner only) and settlement on close: return the strategy's own
  pot to it, send it to an allowed address, or buy the basket one last time. A new recipient typed in the panel is confirmed
  with the master password. `GET /api/wallets/:id/residuals`. MCP `get_primary_wallet`, `list_wallet_residuals`,
  `get_transfer_status`.
- **Convert and send.** Turn selected free balances of a wallet (or, when closing a strategy, exactly its pot) into one asset from the
  catalog and deliver it to the wallet itself, the primary wallet, another own wallet or an address-book address; a new address
  only with the master password and a name. Each input is one manual buy through the engine's own checks, direct delivery or
  forward; an input that already is the asset is sent as it is. `POST /api/convert/preview` (quote, impact, fees, reference
  deviation, the executor's checks, whether the recipient can receive; an API key may read it), `POST /api/convert/execute`
  (owner only: within the previewed bounds and hash, else `plan_changed`; one group of buys with idempotency keys),
  `GET /api/convert/:groupId`; pot action `convert_send` on close; MCP `preview_convert` (read-only); panel: wallet card menu and
  the close dialog. Nothing already bought is converted unless the owner selects it.
- **Event log**: repeats of a system problem within 15 minutes are one entry with a count; categories and a filter.
- Docs: [docs/PROVIDER_SETUP.md](docs/PROVIDER_SETUP.md), [docs/IMPLEMENTATION_CHECKLIST.md](docs/IMPLEMENTATION_CHECKLIST.md).
- **Wallet card and Send, redesigned (panel).** A card shows the wallet's name, network, role (primary, strategy wallet, vault,
  archived), total available value, address, status and strategies, with Receive, Send and a Manage menu (send all, set as
  primary, attach, history, rename, pause, delete). Key source, derivation path, gas and contract state sit under "Technical
  details". Send goes From, What (one token, several, or all; 25/50/75/Max or an amount), To, Review (recipient, network, fees,
  what arrives, what stays, number of transactions), Confirm and Result; no recipient is picked for the owner, an address can
  be pasted or, where the browser can read QR codes, scanned, and the result window can be closed while the transfers go on.

- **Tradability from quotes, both ways.** `POST /api/tradability` and `POST /api/baskets/:id/tradability` quote each token
  at sizes (default $1, $10, $100): stablecoin to token, then exactly that back. Status per size (TRADABLE,
  TRADABLE_WITH_LIMITS, EXCESSIVE_PRICE_IMPACT, NO_BUY_ROUTE, NO_SELL_ROUTE, MARKET_CLOSED, REFERENCE_PRICE_UNAVAILABLE,
  PROVIDER_UNAVAILABLE, HALTED, UNKNOWN), round-trip cost and deviation from the share price. Runs as a background operation
  (`GET /api/operations/:id`); the last result per token at `GET /api/tradability/:chain/:address`.
- **Read-only venue quotes.** On Solana, Jupiter's `/swap/v2/order` (it replaced Ultra) is quoted next to the executable
  route: it reaches RFQ market makers, OKX and Ondo tokens. Shown as `executable: false`; never used to trade.
- **Capabilities and representations.** `GET /api/capabilities` (chains, venues, reference sources, issuers in the catalog),
  `GET /api/assets/representations?query=` (one share's tokens by issuer and chain). See [docs/PROVIDERS.md](docs/PROVIDERS.md).
- **Strategy lifecycle.** Strategies are draft, active, paused, closing, settlement pending or archived.
  `GET /api/strategies/:id/close-preview`, `POST /api/strategies/:id/close` (unsigned buys cancelled, pot released to the
  wallet or moved to another strategy on the same wallet; nothing sold, nothing sent), `POST /api/strategies/:id/archive`.
  The panel closes instead of deleting and lists archived strategies apart.
- **Readiness grouped by reason** (`groups`): one line per cause with the earliest next check, in the panel and MCP.
- **MCP:** `get_capabilities`, `get_tradability`, `analyze_basket`, `get_operation_status`, `compare_asset_representations`,
  `preview_strategy_close`, `close_strategy`, `archive_strategy`; errors add `category` and `nextRetryAt`.

- **Costs in the open.** Preview, one-time runs and MCP show a batch's network fees (base and priority fee per swap)
  apart from the rent locked in new token accounts (refundable), with the wallet's coin and any shortfall.
- **Batch size explained.** Preflight says how many of the basket's tokens one batch can buy and whether
  `maxAssetsPerBuy`, the fee limit or the basket limits it, and blocks when a wallet holds less than its pots claim.

- **One-time runs.** Buy one batch of a strategy's basket with money already on its wallet, without switching the strategy
  on: `GET /api/strategies/:id/preflight` (mode, emergency stop, vault, chain, free balances, each token's readiness, every
  blocker with a next action), `POST /api/runs` (the plan with its bounds: amount, tokens, most network fees, mode, a
  10-minute expiry, and a hash), `POST /api/runs/:id/confirm` (that hash, once; a live plan needs `acknowledgeLive`),
  `POST /api/runs/:id/execute` (only within the bounds, otherwise `plan_changed`), `GET /api/runs/:id` (status and report:
  each buy, its transaction, why one was skipped, what went back to the pot). MCP: `preflight_strategy`, `prepare_run`,
  `confirm_run`, `execute_run`, `get_run_status`. See [docs/ONE_TIME_RUNS.md](docs/ONE_TIME_RUNS.md).
- **Machine-readable MCP errors.** Every tool error has `structuredContent.error`: `code`, `kind`, `status`, `retryable` and
  `nextAction`; API errors carry `nextAction` where there is one.
- **`unavailableFunds`** (strategy): `keep` (default) leaves the share of a token that can't be bought in the pot,
  reserved for it, and spends it on that token once it can be bought; `redistribute` spends it on the other tokens (the
  token is then owed it). In the panel under Advanced settings › Limits.
- **`stockRules.closedMarket`**: `wait` (default) or `last_close`, which, with trading hours "any", checks the premium of a
  stock buy outside the US session against the last price of the latest session (at most four days old).

- **Readiness of every basket token.** `GET /api/strategies/:id/readiness` says per token what the next batch does and why
  (ready, accumulating, awaiting the session, thin pool, coin needed for account rent, no reference price, no route,
  deferred, infrastructure error), with the planned amount, the next check, what it is owed, the reference price used
  (source, quote time, fetch time) and the pot's available and reserved funds. MCP: `get_strategy_readiness`.
- **Diagnostics and reconciliation.** `GET /api/diagnostics/assets` (tokens set aside), `/providers` (reference price
  sources and Solana RPC endpoints), `/reconciliation` (every pot's books, with `onchain=true` against wallet balances) and
  `/reconciliation/repair-plan` (dry run). `POST /api/diagnostics/reconciliation/repair` returns orphaned money to the pots:
  owner session only, the buys from the dry run, the phrase `RETURN TO POT`. CLI: `pnpm cli reconcile`,
  `pnpm cli reconcile-repair <ids…> "RETURN TO POT"`, `pnpm cli backup <file>`. MCP: `list_unavailable_tokens`,
  `get_reconciliation`, `get_provider_status`.
- **Pyth as a second reference price.** With `DIVERSIFY_PYTH_API_KEY`, Pyth's US equity feeds back up and cross-check the
  issuer's share price.
- **Token-account rent in planning.** A token new to a Solana wallet needs a token account; its rent (a refundable
  deposit, not a fee) is planned against the wallet's SOL. Tokens whose account the wallet can't pay for yet wait and stay
  owed; a gas refill is sized to cover the rent.

- **Catch-up speed.** Each strategy has a catch-up speed (`catchUpBps`, 0 to 10000; *Catch up* Off, Gently or Fast in
  the panel): the share of each batch that goes to the tokens furthest below their target weight, the rest split by the
  weights. Buy-only, as before. New strategies start at Off. What happens when you change a basket:
  [docs/BASKET_CHANGES.md](docs/BASKET_CHANGES.md). Closes #13.
- **What the next buy will be.** `POST /api/strategies/:id/next-split` (read-only) works out the next batch's split for
  what a strategy holds now and roughly how many batches until every token is on target. The basket editor shows it for
  each strategy that buys the basket before you save, and *Holdings vs targets* in a strategy is now a table: target, share
  now, share of the next buy and a note per token, under a line with the next buy's amount and split.
- **bStocks.** Binance's tokenized US stocks on BNB Chain are a third stock issuer in the token catalog
  (`stock.provider: "bstocks"`), read from Binance's own list on www.binance.com together with the other stock lists.
  They follow the same stock rules as xStocks and Ondo: US market hours, the premium limit against the share price
  xStocks quotes, and a halt. They are not in the trusted universe yet (whether any wallet may receive them is still
  open), so *Top 1000 only* lists them apart. Hong Kong listings in the same list are left out: the stock rules know US
  hours only. Part of #28.
- **Token search finds what people mean.** A company name finds its stock from every issuer ("nvidia" finds NVDA), and
  `GET /api/tokens` takes `relevance=true` for the picker order: the chain's coin as its wrapped token first ("bnb" finds
  WBNB), then exact symbols and named stocks, with the issuers of one stock listed together. `untrusted=true` lists what
  `trusted` leaves out, `stablecoin=true` lists dollar stablecoins, and with `trusted` and `q` the answer says how many
  matches it hid (`hidden`). MCP `search_tokens` uses the new order.
- **Token picker for baskets.** *Add tokens…* in the basket editor opens a wide picker (a sheet on a phone) to pick several
  tokens and add them in one go: search by symbol, company name or address, quick sections (Popular, Stocks,
  Stablecoins, Favorites, Recent), sort by rank, liquidity or name, and the keyboard from the search box (arrows, Enter,
  Ctrl+Enter to add). A stock's issuers are listed under one heading, each with its liquidity and premium,
  and what *Top 1000 only* hides is listed after the rest, with how many. Searching the chain's coin ("BNB", "ETH")
  shows it first: a basket holds it as the wrapped token (WBNB, WETH), and the row says so. Tokens already in the basket
  are marked and can't be added twice. Recent is kept in this browser. Part of #28.
- **Most tokens per batch: auto.** `maxAssetsPerBuy` also takes `"auto"`: as many tokens as the fee limit allows. In the
  panel a blank field means auto, and new strategies start there. Numbers keep working as before; the API default is
  still 1.
- **Smallest buy at your limit.** The strategy dialog shows, under *Highest fee share*, the smallest buy that limit allows
  and one buy's network fee, for the chain, the wallet and what the strategy pays with. It comes from
  `GET /api/chains/:chain/buy-fee?walletId=`; MCP `get_wallet_gas` shows the same fee.

### Changed

- **Edits replan.** A weight change (or any plan-relevant change) now cancels the strategy's unsigned buys planned before it, and
  the next batch splits the pot by the new configuration; before, those buys ran with the old weights.
- A Solana transaction no node returns yet no longer stalls the deposit scan: it is retried from a queue in the cursor.
- Scans of wallets whose strategies are all off run every 10 minutes on the timer (a rescan still reads everything).

- **`DELETE /api/strategies/:id` refuses a strategy money went through** (`409 has_history`): deleting cascaded its
  credits, batches and runs. Close it instead. A draft can still be deleted.
- Reconciliation counts `transferredIn`, `transferredOut` and `released`.

- **`rebalance` became the catch-up speed.** Existing strategies keep their split: a database migration sets
  `rebalance: "drift"` (also the default until now) to catch-up 10000 and `"weights"` to 0. `rebalance` is still
  accepted and returned (`"drift"` above 0): on input `catchUpBps` wins when both are given, an edit with neither keeps the
  speed, and a new strategy with neither starts at 0, where it was `"drift"`. MCP `create_strategy` and `update_strategy`
  take `catchUpBps`, and `list_strategies` shows it.
- **A token taken out of a basket still counts in what a strategy holds**, with a target of 0%, and is never bought. The
  remaining weights are measured against the whole portfolio. Strategies that catch up (`rebalance: "drift"`) measured
  them against the basket's tokens only, so after a removal their next batches are split differently. A rotation still
  catches up within its active basket only.
- **The fee limit is per buy, and planned in.** `maxFeePct` now holds every buy: its network fee (the swap, plus the
  approval a buy paid with a token sends first) may be at most that share of it. A batch is split into no more buys than
  clear that, so a small pot buys fewer tokens and the rest next time; before, it was split over every token and the
  small buys were sent back to the pot one by one. A pot too small for one buy waits, and says how much it holds and the
  smallest buy. Run now is held to the limit too. A buy whose fee rose above the limit after planning still goes back to
  the pot, at the limit itself rather than twice it. `minTradeUsd` now also means no buy below it: a batch smaller than
  it waits instead of buying one leg. Part of #26.
- Database schema 9: on the first start a migration adds a column to the trades table (`executions.not_before`). The
  schema only moves forward: to go back to an older version, restore the copy of the data directory you took before
  upgrading.
- Setting up the recovery phrase no longer creates the "Ethereum deposits", "BNB Smart Chain deposits" and "Solana
  deposits" wallets. Each strategy gets an address of its own when you create it, and that is where you send its money.
- New addresses start at index 1 of the recovery phrase (`m/44'/60'/0'/0/1`, `m/44'/501'/1'/0'`): index 0 is the account
  other wallet apps show first for the same phrase, so it is never given to a strategy. Wallets you already have keep
  their keys and derivation paths, an index-0 wallet included; nothing is deleted.
- The Wallets page lists wallets by strategy: each strategy's deposit address, with its gas and holdings, under the
  strategy's name. A wallet with a key that no strategy uses, such as an index-0 "deposits" wallet from an earlier
  version, shows under *Unassigned* with its balance: money there is not invested. *Attach to a strategy* moves a
  strategy without deposits or trades to that address, or starts a new strategy on it; *Sweep* opens Send with a
  strategy's wallet picked as the destination. An index-0 wallet that is empty and never received anything is hidden
  behind a switch that shows empty addresses. Watch-only wallets and vaults have groups of their own.
- *Receive* on the Wallets page offers only the addresses strategies use. With no strategy on a network, it and Home
  point you to creating one instead of creating a bare address.
- Deleting a strategy whose address still holds funds, and that no other strategy uses, asks what to do with them:
  sweep them (Send opens after the delete) or keep them on the address, which then shows under *Unassigned*. The server
  deletes a strategy as before: its wallet, key and funds stay.
- **Basket weights always add up to 100%, and a weight you type stays.** Typing a weight (or dragging its slider) pins
  that row (a lock next to it); the rows not pinned make room in proportion to their shares, so 40, then 30, then 20
  gives 40 / 30 / 20 / 10. When only pinned rows are left to give, the one pinned longest ago gives way, by only as much
  as needed, and is unpinned. A pin can be set or taken off by hand; *Split equally* takes every pin off. A new token
  gets an equal share of the new total, a stablecoin share starts at 10%, and a removed token's share goes to the rows
  not pinned. The "Allocated · left" line and the *Fill the rest* / *Scale to 100%* / *Keep the rest in stablecoins*
  buttons are gone. The server's rule is unchanged.
- **The basket editor is one line per token**: the token, its slider, the exact percent, the pin, and a menu with the
  contract checks and *Remove*. Name, chain, description and sector sit in a compact grid above.
- **One token picker everywhere.** Choosing one token (a basket row, send, a simulated deposit, the trigger assets, the
  watchlist) opens the same picker as *Add tokens…*: search, sections with icons, one sort menu, a *Top 1000 only*
  switch. A row shows the symbol, name and issuer, liquidity (and a stock's premium), and only the warnings that change
  a decision: halted, outside the top 1000, thin liquidity and contract notes, the last two as one mark. The rows no
  longer open to details. Picked tokens wait as chips above *Add N tokens*.
- **Home's top is a compact block of five numbers** for the last 30 days (bought, success rate with failures, average
  fee with its share of volume, active strategies, deposits) and a small status pill instead of a large heading; *Tokens
  held* is left to *What you hold*. Held executions are one line with *Cancel all* and *Release all*, both confirmed.
- The account menu shows the trading mode and the connection as two pills under the address ("Synced", "Reconnecting…",
  "Offline", no longer "Live updates", which read like live trading), groups the vault and sign-in items under
  *Security*, and names the theme and language switches.
- Strategies, Baskets and Tokens are tabs on a line, with icons; strategy cards are bigger, two per row.
- **Failed buys get one small line at the top of Home** ("3 buys failed · Review"), in the middle of the row with
  *Customize*. *Review* opens Activity filtered to failures; it, or closing the line, marks them seen in this browser,
  and the line stays away until a new buy fails. The status pill in the numbers block no longer counts them.
- README screenshots retaken for the new interface, with token icons. `node apps/web/scripts/capture-screens.mjs`
  takes them from the mock panel; `scripts/frame-screenshots.py` frames them as before.
- Overlapping token icons (a basket's tokens on cards and lists) fall back to the token's mark or initials when there
  is no logo, instead of "?". The mock panel now shows the bundled marks, as the app does when the server has no logo.
- Binance-Peg tokens read "ETH (Binance-Peg)" instead of "Binance-Peg Ethereum Token" wherever token names are shown.
- A tokenized stock's premium in its details counts shares per token the way the engine's premium check does: the
  multiplier on Solana xStocks, and min(1, multiplier) on bStocks.
- **One icon route, trusted sources first.** Token icons come from `GET /api/icons/:chain/:address` (it replaces
  `/api/tokens/:chain/:address/icon`; `native` still means the chain's coin). The server asks the issuer's own metadata
  first (the xStocks API's logo, Ondo's token list), then the curated lists (Jupiter's verified list, Uniswap,
  PancakeSwap), then CoinGecko's image for a ranked coin and the Trust Wallet assets repository, and the same asset on
  another chain (same CoinGecko id, or the same issuer and underlying stock). When none has a logo it draws one itself: the
  ticker's first letters on a neutral disc. A logo is never looked up by symbol or name, and a logo a project reports
  about itself (DexScreener) or a token read from the chain is no longer served, so a look-alike token shows initials
  where it used to show whatever it claimed. The answer is cached for 7 days (an older one is served while it is
  refreshed in the background); finding nothing is remembered for a day. A database migration (v15) keeps each source's
  logo URL apart in a new `token_logos` table, and the market-cap sync now records CoinGecko's image.
- A token's icon falls back to a bundled mark only for the chain's coin; a token that the server cannot draw an icon for
  shows its initials. The mock panel shows the coin marks and coloured initials for tokens.

### Fixed

- **A 20-token Solana batch took 45 minutes.** A pending transaction was sent once and again 15 s later; a loaded leader drops a
  transaction it was handed once, so about half of the swaps and forwards missed their blockhash and were rebuilt, a minute lost
  each time. Solana now sends the same signed transaction again at every look of the engine (1.5 s apart at least) until its
  blockhash is gone, and the first send goes before scans at a shared RPC. The engine also starts a wallet's next execution as
  soon as one ends (it waited a full 1.5 s tick between any two steps), and an RPC endpoint that rate limited is asked by
  background scans at most every 200 ms for five minutes, so their 429s stop holding up the sends.
- **Micro-buys refused for a fee they don't pay.** A forward was priced as a second swap: a $0.15 buy of a 20-token Solana basket was
  refused at "fee ~$0.0017, over 1%" while it paid $0.00115 (0.76%). A send is now priced as a transfer (Solana: exactly the signed
  variant's fee), and the planner counts it where the executor does, so preview and execution agree.
- **Unbought tokens' money spread over the whole basket after a settings change.** A new fee level, fee limit, slippage or delivery
  freed every reservation; money kept for a token now stays kept unless the allocation (basket, weights, wallet) changes.
- **Endless retries of a swap failing in simulation** (Jupiter `0x1772`): the failing program is read from the logs and the error
  classified; after its attempts the token waits with a growing delay instead of the strategy failing and replanning the same buy.
- Activity: a deferred buy no longer shows its delivery as waiting; returns of one asset are one line ("Returned from 12 held-back
  buys").
- **Wallet balances showed only the coin.** `GET /api/wallets/:id/balances` read each asset in parallel and silently
  dropped every one whose read failed (a burst of per-asset reads drew 429s, so USDT vanished). It now reads the coin
  and every token account of both Solana token programs (SPL Token, Token-2022) in three requests, lists every token the
  wallet holds, and answers 503 `balances_unavailable` instead of leaving a token out.
- **Preview and executor disagreed.** `preview_batch` showed quotes the executor then refused. Both now run the same
  checks (`engine/buy-checks.ts`), and each preview leg carries the verdict (`check`).
- **RPC:** requests to one Solana endpoint are paced; when all endpoints refuse (429, -32020) or fail, up to three
  rounds with a jittered pause. A swap fee estimate that times out falls back to the last one (30 minutes, marked stale).

- **A locked vault no longer queues buys.** Buys that would need a signature are not planned while it is locked, and one
  already planned waits without quotes or attempts until it is unlocked.
- **Missing liquidity data is not a thin pool**: it waits a short while as a data problem (`liquidity_unknown`).
- **Stock buys wait around a corporate action**: within two hours of an announced xStocks multiplier change.
- **Balance read errors no longer show RPC URLs**, and every stored or shown error text has URLs cut to their host.

- **Money of a failed buy is no longer lost from the pot.** A batch buy that ends without spending (failed after its
  retries, skipped, cancelled by the operator, reverted on chain, expired) gives its money back to the pot in the same
  database transaction as its final status, exactly once; a buy the limits made smaller gives back the rest when it is
  confirmed. A buy whose swap was given up as expired is the exception: the RPC's "expired" is not a proof,
  so its money waits for the owner to verify the swap on an explorer (repair with `expiredVerified`). Before, failed buys and operator cancels kept their share: in the Tech Future 20 incident nine INTUx buys took
  0.630202 USDT out of the pot with no transaction behind them. Existing records: see
  [docs/incidents/2026-12-tech-future-20.md](docs/incidents/2026-12-tech-future-20.md).
- **No retry storms on a token that can't be bought.** Errors are classified; a token Jupiter can't route
  (`TOKEN_NOT_TRADABLE`, no route) is quoted once and set aside with a growing wait (1 h, 2 h, … up to a day) instead of
  five quotes per buy and a new buy every batch, and the rest of the basket goes on. Price impact, premium, missing
  reference price, thin pools and halts set aside the token, not the whole strategy. A strategy that plans 30 buys in an
  hour with none confirmed is paused.
- **xStocks reference prices.** `{"quote": null}` is read as "no price now", not as a broken answer, and never replaces the
  last good price. The issuer's quote has no time, so it counts as current only during the US session: outside it, a stock
  buy with a premium limit waits for the open.
- **Simulated money returned to a pot stays simulated** (migration v11): before, it came back as real money.
- **Solana RPC endpoints have their own health**: three failures in a row skip an endpoint for a growing wait.

- A small deposit into a large basket no longer turns into buys too small for their fee. In issue #26, $4.40 over seven
  tokens planned seven buys of $0.29 to $0.99; five went back to the pot, and the next batch split them again, down to a
  $0.003 leg that could never pass and buys that paid up to 12% in fees. Now that deposit buys the two largest tokens
  (about $2.36 and $2.04, by their weights), and the next deposits buy the tokens it left out first (with catch-up off;
  the other speeds already buy what is missing). Part of #26.
- Gas top-ups: a top-up is taken only from a batch that buys something, is sized back to the reserve plus the fees of the
  buys planned (it was the reserve plus 20 swaps), and its own swap and approval count in the batch's fee estimate. It
  never makes another buy smaller than the fee limit allows, and vault wallets, whose operator pays the gas, get none.
  Part of #26.
- Strategies with stocks set to US market hours: outside the session the crypto legs of a mixed basket now buy as
  usual, and the stock legs are planned at the same time, at the same split, to buy when the market opens (the trade
  list shows them waiting, with the time). Before, the whole basket waited in the pot. A basket of stocks only still
  waits, and Run now still buys everything at once. Daily caps count a waiting stock leg on the day it can buy, not
  the day it was planned, and drift rebalancing counts the waiting stock legs, so the batches of a closed weekend do not
  keep adding to the stocks. Fixes #9.
- EVM: when a node refuses to take a transaction, the trade's error now says what the node said and the nonce, for
  example `Sending the transaction with nonce 5 failed: nonce too low: next nonce 6, tx nonce 5`. It said only
  `Missing or invalid parameters`, which is viem's name for every JSON-RPC `-32000` answer. Part of #26.
- EVM: an approval now covers every buy of the wallet from that token that is still to run (never more than the wallet
  holds, never unlimited), and a buy uses an allowance only when it covers them all. Each buy approved its own amount, so
  a later buy could spend an earlier one's allowance before that one's swap landed: the earlier swap then reverted and
  still paid its fee, or paid for a second approval. A batch from one token now usually pays one approval per router
  instead of one per leg. Part of #26.
- EVM: the swap after its approval is simulated, and its gas estimated, at the approval's block, and signed with a nonce
  above the approval's. Right after the approval's receipt, an RPC node one block behind saw no allowance yet, so a sound
  buy failed with `Simulation failed (swap): STF` after paying for its approval, or it still counted the approval's nonce
  as free and the swap was refused (`nonce too low`). Part of #26.
- A wallet with a transaction a node may hold now starts nothing else until that transaction settles, also while the
  engine waits to check or send it again. A retry after an RPC error, or the pause between two expiry checks, let the
  wallet's next buy start: it signed on the same nonce and could spend the allowance the waiting swap relied on, which
  is how a swap sat in *Signed* while later buys went through. A transaction only signed and held back by the emergency
  stop or the live switch doesn't hold the wallet, so withdrawals still go out. Part of #26.
- Basket editor: setting a weight, by its box or its slider, no longer rescales every other row, so a split such as
  40 / 30 / 20 / 10 stays as typed instead of moving each time another row is set. Fixes #27.

### Security

From a review of the money path and the API-key rails (2026-12-12), see `docs/THREAT_MODEL.md` gaps 20 to 23:

- The daily caps count a buy on the UTC day it is sized, so a buy held past midnight (emergency stop, retries, a stock
  leg waiting past its open) can no longer spend on a day that doesn't count it.
- Gas top-ups count toward the strategy and global daily caps; the per-trade caps still leave them alone.
- A run that an API key forces (`run-now`, *fund and run*) keeps stock legs waiting for the US session; only the
  owner's session may buy them outside it.
- `PATCH /api/settings` refuses a gas reserve of 0, and the settings form says so.
- **Icons: no SVG from outside, bytes checked.** The downloader accepts PNG, JPEG, WebP and GIF only, and only when the
  file's first bytes are what its content type says; an SVG (scripts, external references) is refused, and the only SVG
  the panel's origin serves is the one the server builds from a fixed template with the ticker's letters. Downloads take
  8 seconds at most in all, are limited to four at a time, and are made only for tokens the catalog knows. Icon answers
  carry `X-Content-Type-Options: nosniff` and a `default-src 'none'; sandbox` policy. An SVG an earlier version cached is
  never served and is fetched again.

## [0.3.0] - 2026-12-27

Tagged but never published: its release run could not start. Everything meant for it is in 0.3.1.

## [0.3.0-rc.2] - 2026-12-11

### Changed

- The panel's Send dialog: one large amount field with its USD value and the balance under it, 25/50/75% and *Max*
  (which takes this transfer's network fee off the chain's coin and says so); destinations grouped as *Your wallets*
  (strategy wallets first, with the strategy and the balance) and *Address book*; a review of from, to, the amount
  received and the network fee; and after sending, each transfer's progress (queued, sent, confirmed) with its explorer
  link, or why it failed. Watch-only wallets are no longer offered as destinations; the server never accepted them.

### Fixed

- Deleting a wallet while the engine was preparing a trade for it no longer stops the engine: the trade's row is gone,
  so the engine logs it and carries on. Before, the error handler read the missing row and the engine pass failed.
- A passkey with an RSA key is refused when its modulus is shorter than 2048 bits even if it is padded with leading zero
  bytes. The check counted bytes, so a padded 1024-bit key could be registered.
- The panel's new-strategy form starts with *Start collecting deposits* off, as the Strategies page and the API say
  ("New ones start paused"). It started on, so a strategy saved as the form opened began collecting at once.
- Token icon downloads now give up after 10 seconds in total, redirects included, so a slow host cannot hold a download
  open. Fixes #8.
- EVM: a node's internal error (`-32603`) on the reference quote no longer switches off the price-impact limit for that
  buy; the quote fails and is retried. An RPC error now counts as a revert only when the node says so (revert data, or a
  message that the call reverted), so a failing node also no longer reads as "no route" or as a failed simulation, and an
  HTTP 5xx or 429 answer is always retried. Fixes #7.
- MCP: the kill switch is described as it works: new buys and gas top-ups wait as `pending` (a signed one is not sent),
  while withdrawals and forwards still go out. The texts said new executions were "held", which agents read as the
  `held` status, and the review prompt sent them looking for `held` executions that no code creates any more; it now
  asks for `skipped` ones.
- Sending a wallet's whole balance of the chain's coin sends the balance minus the network fee, and the transfer says
  so ("Sent balance minus the network fee"); paper mode records the same amount. Before, the fee was not taken off:
  on Solana the transfer waited for gas forever, elsewhere it failed. On EVM the engine keeps the most the network
  can charge plus 30%; on Solana, exactly the fee. A balance that can't cover the fee fails at once with the amounts,
  instead of waiting. The owner can ask for the fee and the most a transfer can send:
  `GET /api/wallets/:id/withdraw-estimate` (owner session only). Fixes #11.

### Security

- API keys can no longer add a wallet whose address they might control: registering a watch-only address and importing
  a private key now need the owner's session, and every non-custodial vault route (`/api/vaults/…`) is owner-only, as
  `/api/vault/…` already was. A strategy's deposit address can therefore only be a wallet whose key the vault made or
  the owner added. Agents can still derive and generate wallets.
- MCP: a token symbol in a strategy's pot reaches the agent marked as untrusted text («…», on one line), like every
  other third-party name. `list_strategies` and `get_strategy` printed it raw, so a token deployer could put lines
  into the agent's context that looked like they came from the server.

## [0.3.0-rc.1] - 2026-12-11

**Upgrading from 0.2.x with Docker: stop the old stack with `docker compose down --remove-orphans` and follow
[UPGRADING.md](UPGRADING.md) before starting 0.3, or the panel will start with an empty data volume.**

### Changed

- **The project is called diversify everywhere.** Up to 0.2.x it was called accrue. What an existing installation
  wrote carries over by itself. Your vault, passkeys and backup files are unchanged and open in both versions. Steps
  and a way back: [UPGRADING.md](UPGRADING.md).
  - Environment variables: `DIVERSIFY_*` (for example `DIVERSIFY_PORT`, `DIVERSIFY_RPC_BSC`).
  - Database file: `diversify.sqlite`, renamed from `accrue.sqlite` on the first start, before it is opened
    (`Migrated data file accrue.sqlite -> diversify.sqlite`). If both files are present the engine refuses to start
    and changes nothing.
  - Lock file `diversify.lock`; session cookie `diversify_session`. Signed-in sessions and browser settings (theme,
    privacy mode, language, Home layout) carry over.
  - Docker: compose project `diversify`, services `diversify` and `diversify-on-demand`, image `diversify:local`,
    data volume `diversify-data` (another one can be chosen with `DIVERSIFY_DATA_VOLUME`). An engine started on an
    empty data directory says where 0.2.x data is.
  - MCP: command `diversify-mcp`, server name `diversify`, resource `diversify://guide`.
  - Workspace packages `@diversify/*`.
  - Vault contracts `DiversifyVault` and `DiversifyVaultFactory`, with the same bytecode as before: deployed vaults
    are unaffected.
  - User-Agent `diversify/<version>` (`diversify-icons/<version>` for token icons).
- **Strategies pay in dollars by default.** A new strategy is funded by the chain's USDC and USDT ("Pays with" in the
  strategy form); other tokens can be added. The chain's coin (ETH, BNB, SOL) on a strategy wallet pays the network fees
  and funds buys only when it is chosen explicitly: "any token" no longer includes it, whatever the amount. Before, a
  native deposit above five gas reserves was spent on buys.
- **The vault ABI comes from [diversify-vaults v0.1.0](https://github.com/hlibsuslov/diversify-vaults/releases/tag/v0.1.0).**
  `apps/server/src/chains/evm/vault-abi.ts` is the release's file under a header with its tag, commit and sha256;
  `pnpm sync:vault-abi <tag>` moves it to another release after checking it against the release manifest. The ABI
  itself is unchanged.

### Removed

- `contracts/` in this repository: the vault contracts, their tests and the vendored libraries moved, with their
  history, to [hlibsuslov/diversify-vaults](https://github.com/hlibsuslov/diversify-vaults). Foundry is no longer
  needed to develop the app; the end-to-end vault test runs against a diversify-vaults build when
  `DIVERSIFY_VAULTS_OUT` points at it.

### Deprecated

The former names keep working until 0.4.0:

- `ACCRUE_*` environment variables, with one warning at start-up that lists each name and its replacement. Both
  names set to different values stop the start-up with an error naming both.
- The `accrue_session` cookie: accepted once and replaced by `diversify_session`.
- The `accrue-mcp` command and the `accrue://guide` resource (readable, no longer listed).
- `accrue.lock`: the engine also holds it, so a 0.2.x engine started by mistake on the same data refuses to start.

## [0.2.0] - 2026-12-10

### Added

- **Direct delivery.** Where a route can prove it, the swap itself pays the strategy's destination address (your cold
  wallet from the address book): one transaction instead of a buy plus a separate transfer, and nothing to sign on the
  receiving side. Supported: Uniswap and PancakeSwap V2 for any token, V3 for tokens that cannot change their transfer
  rules and for the native coin, Jupiter for SPL and harmless Token-2022 tokens (the recipient's token account is
  created first when missing). See [docs/DIRECT_DELIVERY.md](docs/DIRECT_DELIVERY.md).
- **Delivery policy per strategy**, chosen once: straight from the swap or buy then send (default for new strategies),
  straight from the swap or wait in the pot, or the original buy then send. Contract vaults and tokens such as Solana
  xStocks (transfer hook, permanent delegate) always use the transfer.
- The activity trace shows how each buy reached its address, the amount measured there (or the guaranteed minimum when
  it can't be measured), the real costs and the transaction ids; the strategy preview shows the recipient and the plan.

### Changed

- Strategies saved before this version keep buying to their wallet and forwarding until you switch them.
- Existing database rows migrate automatically (schema 8).

### Security

- Before signing, the engine checks the recipient again against the address book (including a revoked address), refuses
  a swap that pays anyone else, and on Solana decodes the Jupiter instruction strictly (recipient account, amounts,
  minimum output, no platform fee) and proves the delivery by simulation.
- Only the owner's session can set or change where a strategy's assets go, move a forwarding strategy to another
  wallet, or buy to another address; API keys of any scope are refused.
- The engine's own deliveries are never counted as deposits on a watched recipient wallet.

## [0.1.0] - 2026-12-10

First public release.

### Added

- **Deposit-triggered DCA.** Money sent to a strategy's own address is detected, credited to the strategy's pot in the
  same database transaction as the deposit and the scan cursor, and spent on every deposit, once a day or when the pot
  reaches an amount, only if the network fee is an acceptable share of the buy. A failed or gas-starved buy returns the
  money to the pot with a cooldown instead of dropping it.
- **Baskets.** Weighted baskets that mix top-1000 crypto and tokenized stocks (xStocks, Ondo) with a cash share kept
  in stablecoins, sector rotation and buy-only rebalancing toward target weights. Stock legs can wait for US market
  hours.
- **Chains and DEXes.** Ethereum (Uniswap V3 and V2), BNB Smart Chain (PancakeSwap V3 and V2) and Solana (Jupiter).
  Testnets (`sepolia`, `bsc-testnet`, `solana-devnet`) and an in-memory simulator chain. Chains are pluggable behind one
  driver interface ([docs/CHAINS.md](docs/CHAINS.md)); RPC endpoints fail over and can be your own.
- **Self-custody.** Keys are derived from a recovery phrase you back up, sealed with scrypt and AES-256-GCM bound to
  each wallet, decrypted only to sign and never sent anywhere. One deposit address per strategy. No hosted backend,
  account, token or telemetry. Sign-in with an EVM wallet (EIP-6963) or a Solana wallet (Wallet Standard); the first
  sign-in with the one-time setup code makes that wallet the owner.
- **Paper and live modes.** Paper by default: real deposits are detected and real DEX quotes are simulated against chain
  state, but nothing is signed. Live needs `ACCRUE_ALLOW_LIVE=true` on the server and the owner's switch in the panel,
  both re-checked right before every signature.
- **Safety guards.** Per-trade, per-strategy and global USD caps, a gas reserve that is never spent, price impact,
  slippage with `minOut` enforced on-chain, minimum liquidity, fee share and transaction simulation before signing;
  a swap is refused when the simulated output is below `minOut`. On Solana only Jupiter swap instruction shapes are
  signed, with a capped priority fee. Signed transactions are stored before they are broadcast, so a crash never causes
  a second signature. Forwards and withdrawals go only to your address book or your own wallets, and adding a
  destination needs the master password. Emergency stop from the panel, the CLI, MCP and Telegram.
- **Activity trace.** The full path of every deposit in one timeline (deposit, batch, buys, delivery) with a grouped feed
  and filters.
- **Telegram bot.** Notifications, `/status`, `/addresses`, `/strategies`, `/stop` and `/resume`. The bot binds to its
  owner with a one-time code (stored hashed, 15 minutes, single use).
- **MCP server** (`apps/mcp`). Lets an AI agent inspect the engine, design baskets and strategies and use the
  emergency stop, with `read`, `control` and `admin` key scopes. Strategies created through MCP start disabled. There are
  no tools for live mode, trades, withdrawals, the address book or keys. Text that comes from chains and token lists is
  marked as untrusted data.
- **Data sources** (owner-only). Your own block explorers, contract checkers, RPC endpoints and the AI assistant that
  token-check links open in. Token analysis is shown for information and does not block a purchase.
- **Privacy mode.** Blurs amounts, addresses and QR codes in the panel.
- **Passkey unlock.** Unlock the vault after a restart with a device-bound passkey (WebAuthn PRF) instead of typing the
  master password ([docs/adr/0001-passkey-unlock.md](docs/adr/0001-passkey-unlock.md)).
- **On-demand mode.** Run the engine only when you need it (`accrue-on-demand` Compose profile or
  `ACCRUE_EXIT_WHEN_IDLE_SEC`): it catches up on missed blocks, answers `/api/ready` when done and stops itself when idle.
- **Admin panel.** React panel with a home page of configurable widgets, strategy editor with Economy, Standard and Fast
  presets, tokens page with sortable table and filters, wallets with receive QR and send with a confirm step, activity,
  settings, API keys. English and Ukrainian.
- **Basket edits on a running strategy.** Holdings, cost basis and PnL come from executed trades, so a token removed
  from the basket keeps its row (target 0%) and adding it back continues the same position. Every change of tokens or
  weights is recorded and shown as a timeline; unsigned buys of a removed token are cancelled and returned to the pot
  exactly once.
- **CLI** (`pnpm cli <status | kill | paper | reset-owner>`): status, emergency stop, back to paper mode and owner reset
  without the panel.
- **Deployment.** Docker image for linux/amd64 and linux/arm64 (runs on a Raspberry Pi), Compose file with a read-only
  root filesystem, dropped capabilities and a health check, `/api/health` and `/api/ready` endpoints.
- **Release pipeline.** Tagged releases build a multi-arch image published to `ghcr.io/hlibsuslov/diversify`, signed with
  cosign (keyless) and shipped with an SBOM and build provenance.
- **Experimental non-custodial vault** contracts (`contracts/`, Foundry). Unaudited; not for mainnet.
- Documentation: architecture, chain-driver guide, non-custodial vault design, threat model, performance notes, security
  policy, contributing guide and disclaimer.

### Security

- Telegram binding requires the one-time code; a username is only a hint.
- Deposits are credited only up to a safe height: 12 confirmations on Ethereum, 15 on BNB Smart Chain (configurable) and
  the finalized commitment on Solana. Native arrivals the engine cannot explain raise a warning.
- Watch-only wallets never count as the engine's own transfer destinations.
- Authorization is decided on the routed path, so percent-encoded or absolute-form request targets cannot skip sign-in
  or the owner-only routes of API keys; the panel answers only to loopback names and `ACCRUE_ALLOWED_HOSTS` (DNS
  rebinding); internal errors are not echoed to clients; frame, sniffing and referrer headers are set.
- A replacement transaction reuses the nonce of the one it replaces, and a transaction is given up on only after
  repeated checks, so a lagging RPC node cannot cause a second buy or withdrawal. The emergency stop is re-checked right
  before signing and broadcasting; state changes are conditional, so a cancelled buy is never signed.
- Jupiter quotes are checked against the strategy's slippage and independent prices; the global daily cap is reserved
  before a buy starts; native output is measured, and a native forward never touches the gas reserve.
- Token icons cannot be fetched from private IPv6 or IPv4-mapped addresses; third-party responses are size-capped;
  a backup is restored only if every key matches its address and its KDF is not weaker than the current one.
- Vulnerabilities are reported privately: see [SECURITY.md](SECURITY.md).

[Unreleased]: https://github.com/hlibsuslov/diversify/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/hlibsuslov/diversify/compare/v0.3.0-rc.2...v0.3.1
[0.3.0]: https://github.com/hlibsuslov/diversify/compare/v0.3.0-rc.2...v0.3.0
[0.3.0-rc.2]: https://github.com/hlibsuslov/diversify/compare/v0.3.0-rc.1...v0.3.0-rc.2
[0.3.0-rc.1]: https://github.com/hlibsuslov/diversify/compare/v0.2.0...v0.3.0-rc.1
[0.2.0]: https://github.com/hlibsuslov/diversify/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/hlibsuslov/diversify/releases/tag/v0.1.0
