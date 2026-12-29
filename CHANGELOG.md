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

- **Adding tokens to a basket**: a narrower window with the contract of each token and a copy button, and the kinds in one menu. An opened basket row says each thing once.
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

Every change in detail: [docs/changelog/0.3.1.md](docs/changelog/0.3.1.md).

### Added

- **Access for agents**: an API key by a one-time code instead of copying it, with its own strategies, daily limits and end; MCP over HTTP (off by default).
  The new scope `full` sends free balances only to your wallets and address book, $500 per rolling 24 hours at first. Agents can ask you in Telegram.
- **AI apps on the internet** (ChatGPT, Claude): off until you start it, for keys with an end within 90 days and limits of their own
  ([guide](docs/HOSTED_APPS.md)). Not yet tried with real accounts.
- **`diversify`** for the terminal, scripts and cron ([docs/CLI.md](docs/CLI.md)), installed from your own engine on any computer.
- **Asset placement**: every issuer's token on every chain compared by address, halts, a quote at the buy's size and cost ([docs/ASSET_PLACEMENT.md](docs/ASSET_PLACEMENT.md)).
- **One basket on several chains**: USDT and USDC move between the strategy's own wallets, within a fee limit and caps ([docs/CHAIN_LANES.md](docs/CHAIN_LANES.md)).
  Off in a new strategy until you turn it on, and its first live move waits for your approval. Relay ends keyless requests on 2027-02-23.
- **Strategies**: calendar schedules, execution modes, a fee policy, a catch-up speed, one-time runs, closing with a choice of where the pot goes, an archive.
- **Baskets**: up to 60 tokens, fallbacks from other issuers, a check before saving. New issuers: Binance bStocks, and Backpack Securities, which you add by hand
  because one key of the issuer can freeze, pause or move its tokens ([ADR 0027](docs/adr/0027-backpack-stocks-on-solana.md)).
- **Pricing policies for stocks**: in market hours only, extended hours, or any time, each with its own check against the share's price.
- **More venues**: Jupiter's order venue, Uniswap's API and KyberSwap, all off until you turn them on.
- **Protection modes** for refused swaps: a fresh quote, another venue, a smaller slice, never a higher slippage.
- **The books**: balances are compared with what strategies hold every five minutes; `reconcile` shows and returns orphaned money.
- **Wallets**: convert and send, a primary wallet per chain, account deposits back on Solana, transfers an agent asks for and you approve.
- **A Portfolio page** with cost, value, profit and history. RPC endpoints and service keys are entered in Settings.

### Changed

- **API keys, existing ones too, buy and fund for at most $500 per rolling 24 hours together.** MCP tools refuse arguments they don't have.
- **The fee limit holds every buy**, its approval and transfer included. A small pot buys fewer, larger tokens and the rest next time; "auto" does so on purpose
  ([ADR 0024](docs/adr/0024-auto-buys-fewer-larger.md)). `minTradeUsd` now means no buy below it.
- **Money for a token that can't be bought now stays in the pot for it** (`unavailableFunds: "keep"`), also in existing strategies; `"redistribute"` is the old way.
- **New strategies** buy stocks at any hour, at the DEX price when the share has none (`ANY_TIME_DEX`), and don't move money between chains. Saved ones keep their settings.
- **Stock buys may go through USDC** and through Jupiter's order venue when that venue is on, and thin tokens are bought in slices.
- **An edit of a basket or strategy cancels its unsigned buys** and plans again. A token taken out of a basket still counts in what the strategy holds.
- **API**: analytics give the portfolio's figures and never add test trades to real ones; deleting a strategy that money went through answers `409 has_history`
  (close it); balances that can't be read answer 503; icons moved to `/api/icons/:chain/:address`; `rebalance` became `catchUpBps` and is still accepted.
- **Wallets**: a recovery phrase makes no "deposits" wallets any more, and new addresses start at index 1. Wallets you have keep their keys.
- **Telegram**: one panel, one card a day and alerts only when you are needed. Connecting a bot and every bind link take the master password; the bot's token is
  kept outside the vault, sealed with `telegram.key`, so the bot can say that the vault is locked.
- **Settings** are in new sections; old links work. Deleting a wallet or a strategy keeps its history unless you choose to erase it.

### Fixed

- **A buy that ends without spending returns its money to the pot, once.** It used to be lost from the pot ([incident](docs/incidents/2026-12-tech-future-20.md)).
- **False DEX prices** no longer reach the portfolio, limits or buys ([ADR 0017](docs/adr/0017-trusted-prices.md)). Stored prices are emptied once and read again.
- **An amount with a comma is refused** by the command line and MCP: `0,25` was sent as 25.
- **Deposits** were missed on idle Solana wallets and on EVM wallets far behind; the same money can no longer be credited twice.
  One first seen more than 24 hours late is still not invested by itself, but you are told.
- **Transactions**: two from one wallet no longer share a nonce or an allowance, and Solana ones are sent until they expire: a 20-token batch took 45 minutes.
- **Moves between chains**: a refunded one no longer starts again at once, and only money that provably came from Relay counts as a refund.
- **A manual buy** can't pay its network fee with coin credited to strategies. Enabled strategies on one wallet can't take more than 100% of a coin together.
- **Look-alikes**: a stock's fallback must be the same share, and known look-alikes are refused.

### Removed

- The setting `marketData.jupiterTokens`, which nothing read. An older MCP server or command line can't read a newer server's settings.

### Security

- A signed transaction that was never sent is dropped when its wallet is disabled or its recipient leaves the address book. Revoking a key stops what it started.
- A swap's facts come from your own node, not from Jupiter, and its simulation must show nothing else leaving the wallet.
- Locking the vault wins over an unlock, a restore or a passkey request still in progress. The master password has one shared attempt limit.
- Daily caps count a buy on the UTC day it is sized, gas top-ups included. A run forced by an API key keeps stocks waiting for the US session.
- A key pasted into the terminal stays hidden, error texts no longer show RPC addresses, and a used Telegram bind link can't be brought back.
- Icons: no SVG from outside, the bytes are checked, and only tokens the catalog knows are fetched. A gas reserve of 0 is refused.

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
