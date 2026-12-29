# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). While the major version is 0, a minor release
may contain breaking changes; they are listed under **Changed** or **Removed** and called out in the release notes.
How releases are cut: [docs/RELEASING.md](docs/RELEASING.md).

## [Unreleased]

### Added

- Many assets go from one wallet to one address at once: 20 tokens and SOL in about 8 seconds instead of a minute, with one password check and the reason for
  each asset that can't go. In the terminal as `diversify withdraw-many`; the panel's window follows.

### Changed

- The result of a transfer is compact: a line per asset with its explorer link, and the buttons stay in view under a long list.
- Theme, language, mascot and color palettes are one group in Settings on phones.

### Fixed

- A page opened from the navigation starts at its top. Going back keeps your place.
- An AI agent that sets up a strategy is told when nobody chose its wallet and that purchases stay there, and to ask you before it turns the strategy on.
- With live trading switched off in the middle, a send, a purchase by hand or a conversion that was not signed yet fails and says so: it was shown as done.
- On EVM networks a withdrawal is signed only while the wallet's coin covers its fee. When gas got too expensive meanwhile it fails and says so: it was signed,
  refused by the network and held the wallet until coin arrived.
- Closing a strategy with a conversion checks first that the fee for what is sent on is free. If it isn't, nothing is closed and you see how much is missing.
- Sending all of a wallet's SOL goes out: it was refused by the engine's own check before it was signed.
- A send to a new address you confirm with the master password goes out without saving the address too: it was accepted and then failed.
- Sending several assets no longer waits for the wallet to be read again after each one: on a busy Solana node that took most of the time.

## [0.4.0] - 2026-12-29

**In short**: the panel is new from Home to Settings, small buys are refused less often, and a strategy can take deposits on networks it doesn't buy on.

**Highlights**

[![Home in 0.4.0: what was bought by day, the deposit addresses and what you hold](https://raw.githubusercontent.com/hlibsuslov/diversify/v0.4.0/docs/media/framed/home.png)](https://raw.githubusercontent.com/hlibsuslov/diversify/v0.4.0/docs/media/framed/home.png)

- **A new panel.** Home starts with what was bought and when, a strategy's window with its balance and next buy, and assets are found in one searchable
  window. Four color palettes for light and four for dark.
- **Small buys go through more often.** An automatic buy that is over a percent limit by a cent or less is no longer refused.
- **Deposits on other networks.** A strategy takes USDT and USDC on networks it buys nothing on and moves them to where it buys. The first transfer waits
  for your approval.
- **Try now.** When a buy didn't go through, you see when it is tried next and can run it at once. The strategy's limits still apply.
- **A mascot that shows the state.** The small blue octopus in the top bar works, waits, stops or calls you, and never stands at a question about money.
- **`diversify` in a terminal takes the whole window**, with the prompt at the bottom.

**Before you update**

- **Rename every `ACCRUE_*` variable to `DIVERSIFY_*`.** One that is still set stops the start. The command `accrue-mcp`, the resource `accrue://guide` and the
  cookie `accrue_session` are gone, too. How to find them: [UPGRADING.md](UPGRADING.md). Vaults, passkeys and backups of earlier versions open as before.
- **Make a backup.** The database moves to schema v35 at the first start; the engine keeps a copy beside it, and an older version refuses the new one.
- **Limits are softer for automatic buys, and no setting changes for it**: at most $0.01 over the limit, and at most half of the limit, for price impact, our own
  price and the network fee. The stock premium, slippage, halts and price checks are as strict as before.
- **More tokens per batch.** With "Most tokens per batch" left blank, a batch buys more tokens where a buy's network fee is a cent or less.
- **"Total purchases" may be smaller**: test buys and sales by hand no longer count.
- Update the server, the MCP server and the command line together. From 0.2.x follow [UPGRADING.md](UPGRADING.md) first.

Every change in detail: [docs/changelog/0.4.0.md](docs/changelog/0.4.0.md).

### Added

- Networks to deposit on for a strategy. Choosing one in the panel turns on the moves of its money between networks.
- *Try now* for a buy that didn't go through, on Home and in the strategy.
- Strategies as cards, a grid or a list.
- In *Networks & keys*: Paste, an eye to show the key, a Test button and a link to the provider's page.
- The bot's picture, name and texts in *Settings › Notifications*; an account without a Telegram username can be bound by its ID.
- The mascot in the panel and, as stickers and emoji, in Telegram.
- A stock whose issuer gives no logo shows another issuer's logo of the same share.
- A three-page PDF for newcomers: [docs/diversify-how-it-works.pdf](docs/diversify-how-it-works.pdf).

### Changed

- A stock with small pools may be recommended when its quote is within 3% of the share's price.
- A buy counts on the day it went through, not the day it was planned. Earlier buys keep the planned day.
- A bot's token is not replaced in place any more: disconnect the bot, then connect the other one.
- Attaching a free wallet says what happens to new deposits and to the money already there.
- The volume and fees of the last 24 hours count the mode shown, not test and real buys together.
- Adding tokens to a basket shows the contract of each token with a copy button, and the kinds of token are in one menu.
- Home loads faster, and the first picture never hides a server that doesn't answer.

### Removed

- The former accrue names: `ACCRUE_*` variables, `accrue_session`, `accrue-mcp`, `accrue://guide` and the lock file `accrue.lock`.

### Fixed

- A strategy on several networks could be saved with a token it never credits. Only USDT, USDC or "any token" are taken there.
- A transfer the network refused was shown as "status unknown", and a conversion whose transfer may still have arrived as failed. Now neither is waited for or sent
  twice by mistake.
- The next buy's split shows the tokens the next batch really buys.
- `get-deposit-addresses` called a strategy's addresses on its other networks "not invested".
- Going to another page lost the pop-up of a buy that ended in the next seconds.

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

[Unreleased]: https://github.com/hlibsuslov/diversify/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/hlibsuslov/diversify/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/hlibsuslov/diversify/compare/v0.3.0-rc.2...v0.3.1
[0.3.0]: https://github.com/hlibsuslov/diversify/compare/v0.3.0-rc.2...v0.3.0
[0.3.0-rc.2]: https://github.com/hlibsuslov/diversify/compare/v0.3.0-rc.1...v0.3.0-rc.2
[0.3.0-rc.1]: https://github.com/hlibsuslov/diversify/compare/v0.2.0...v0.3.0-rc.1
[0.2.0]: https://github.com/hlibsuslov/diversify/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/hlibsuslov/diversify/releases/tag/v0.1.0
