# Threat model

Scope: one self-hosted instance (server, SQLite database, admin panel, MCP server, optional Telegram bot) run by one
owner on their own machine. File references are under `apps/server/src/` unless stated otherwise.

The design goal is a workspace where the owner, or an AI agent acting for them, can operate strategies, while the
rails that protect funds and keys hold even if that operator is careless, compromised or manipulated.

## Assets

| Asset | Where it lives | Worst case if lost |
|---|---|---|
| Wallet private keys and the recovery phrase | `wallets` and `settings` tables, sealed with the vault key; decrypted in memory only for signing or an owner-confirmed reveal | Every wallet drained |
| Funds on deposit wallets (and in vault contracts) | On-chain | Bad trades, theft through a transfer |
| Master password / vault key | Owner's head; optionally `DIVERSIFY_MASTER_PASSWORD_FILE`; derived key in process memory while unlocked | Key decryption |
| Owner sessions | httpOnly cookie, server-side session table | Full owner powers until expiry |
| API keys | SHA-256 hash in `api_keys`; plaintext in the MCP client's config | Powers of the key's scope |
| Telegram bot token | `settings` table, sealed with `telegram.key` beside the database, not with the vault key | Read the bot's messages (balances, deposit addresses) and impersonate the bot to the owner; commands are only accepted from the bound Telegram account |
| Configuration (strategies, limits, address book, mode) | SQLite | Spending policy changed |

## Actors

1. **Network attacker**: can reach the panel's port or sit between the server and its RPCs.
2. **Malicious token or issuer**: a token contract with transfer taxes, blacklists, upgradeable logic, freeze or
   mint authority; an issuer that halts a tokenized stock.
3. **MEV searcher**: sandwiches or front-runs swaps in the public mempool.
4. **Compromised RPC or aggregator**: lies about state, quotes or deposits; Jupiter returns a hostile transaction.
5. **Malicious or prompt-injected AI agent**: holds an API key through MCP, reads untrusted text (token names, event
   messages, web pages) and may follow instructions hidden in it.
6. **Stolen session**: someone obtains the owner's session cookie or a signed-in browser.
7. **Physical or root access to the box**: reads the disk or the process memory.

## Surfaces and mitigations

### Key storage

- **Vault** (`vault/vault.ts`): master key derived with scrypt (N = 2^17, r = 8, p = 1, random salt); every wallet
  secret sealed with AES-256-GCM; the wallet's identity is bound as additional authenticated data
  (`walletAad`), so a ciphertext cannot be moved onto another wallet row; the recovery phrase is sealed with AAD
  `"seed"`. A copied database is useless without the password.
- Keys are decrypted inside `vault.withSecret` for the duration of one signature. The API never returns a key except
  through owner-only, password-confirmed, rate-limited reveal routes (`api/routes-keys.ts`), which are audited.
- External services receive public data only (token addresses, the wallet's public key for Jupiter).
- **Restoring a backup** (`vault/vault.ts`, `vault/address.ts`) treats the file as untrusted. The header's scrypt cost
  must be at least this app's own (N >= 2^17, r >= 8, p >= 1) and at most N = 2^17, r = 8, p = 4: an empty vault
  adopts the backup's header, so a cheap one would silently weaken the password, and an expensive one is a
  denial-of-service. Every restored key must derive the address it is filed under (EVM, Solana and simulator
  chains); one mismatch refuses the whole backup and nothing is written.

### Authentication and authorization (`api/http.ts`, `api/request.ts`, `api/auth.ts`)

- Binds to `127.0.0.1` by default; Docker publishes on loopback only. `DIVERSIFY_AUTH=none` is refused unless the host
  is loopback. A tunnel's connector arrives on loopback too, so `DIVERSIFY_TUNNEL=true` (the owner says one publishes the
  server) refuses to start without wallet sign-in, `DIVERSIFY_COOKIE_SECURE=true` and the tunnel's name in
  `DIVERSIFY_ALLOWED_HOSTS` (`config.ts`; design: `docs/design/tunnels.md`).
- Owner sign-in by wallet signature (EVM message / Solana ed25519); the first owner needs the one-time setup code
  printed in the server log. Sessions are httpOnly, `SameSite=Strict` cookies; non-GET cookie requests must pass an
  origin check; auth endpoints are rate-limited (20/min, sensitive key routes 5/min; per session once signed in, else per address).
- **Sessions** end a fixed time after sign-in (`DIVERSIFY_SESSION_HOURS`, 12 by default). Signing in again from a browser ends the
  one it had; the owner sees every signed-in browser in Settings › Account and can end it (one newer than the caller only with the
  master password, so a stolen session cannot keep the owner out). `/api/stream` re-checks its session
  or API key before every message, so an ended one stops receiving. Refused sign-ins are logged (`auth.refused`).
- **Wrong master passwords** are counted per session across every route that takes one, 5 a minute (`api/password-gate.ts`): guesses
  made with a stolen session do not pause the owner's.
- **Removing an owner wallet** needs an owner session and the master password (once a vault exists); the wallet in use always stays.
- **Another owner wallet** needs an owner session, that wallet's signature and the master password (once a vault exists), so a
  stolen session cannot turn itself into a lasting owner. Review: `docs/design/auth-flow.md`.
- **Request target and Host** (`onRequest` hook). Authorization is decided on the path the router actually matched
  (the route pattern, else the percent-decoded path), never on the raw URL, so `/%61pi/vault` cannot slip past the
  owner-only and public-route lists. Absolute-form targets (`GET http://x/api/...`) are refused with 400. The `Host`
  header must be a loopback name or listed in `DIVERSIFY_ALLOWED_HOSTS` (421 otherwise), which stops DNS-rebinding
  pages from reaching the panel through a browser that the owner is signed in on.
- **Response headers** (`onSend` hook), on every answer including errors and the web app: `X-Frame-Options: DENY`
  and `Content-Security-Policy: frame-ancestors 'none'` (no clickjacking of the panel), `X-Content-Type-Options:
  nosniff`, `Referrer-Policy: no-referrer`. There is deliberately no `script-src`: the web build's `index.html`
  carries a small inline boot script. The icon route (`/api/icons/...`) keeps its own, stricter
  `default-src 'none'; sandbox` policy, because an icon opened as a page of its own would be on the panel's origin.
- **Sign-in message**: the SIWE domain is the (allowlisted) `Host` header, and the `URI` uses `https` when
  `DIVERSIFY_COOKIE_SECURE=true` and `http` otherwise, so the signed text states the scheme the panel is served on. A message is accepted only on the host
  it names.
- **Owner-only routes**, refused to every API key regardless of scope: the vault, key and phrase reveal, the trading
  mode, the withdrawal route (`/api/withdraw`), the daily limits for sends and for buying by keys, closing token accounts and the switch that lets the engine close them by itself (ADR 0026), address-book writes, API-key management, integration writes, deleting wallets, the list of
  sign-in wallets and linking them, and data-source writes (RPC endpoints, explorers, checkers) (`OWNER_ONLY` in
  `api/http.ts`). A strategy's destination and delivery policy, and a manual buy paid to another address, need the
  owner's session too (`requireOwner`).
- **An AI client on another machine** starts the MCP server over SSH (`diversify mcp config --via-ssh`), so the engine gets no new listener. An SSH key
  runs anything as that user unless its line in `authorized_keys` holds it to one command: the program prints that line
  (`command="… mcp serve --profile x",restrict`) with the entry. The MCP server takes only API keys, never the owner's saved sign-in.
- **API key scopes**: `read` (reads, quotes, previews, analysis), `control` (plus strategy on/off, questions to the owner in Telegram and turning the kill
  switch on; turning it off lets money move again, so it is the owner's session only), `admin` (everything else that is not owner-only: baskets, strategies, settings, token import, deriving,
  generating and editing wallets, simulated deposits, spending a pot or the wallet balance now, retrying and
  cancelling executions, manual buys into the wallet itself), `full` (plus sending free balances within the bounds below; ADR 0009). Watch-only and imported wallets and every
  `/api/vaults/…` route need the owner's session, so an agent cannot bring in an address it controls. Keys are stored
  hashed.

### Bounds of one key (`api/key-reach.ts`, `engine/key-bounds.ts`; ADR 0020)

Several agents work on one engine, each with its own key. The owner can hold a key to a list of strategies, to its own daily limits for buying
and for sends (under the shared ones) and to an end. An agent misled by text it read then reaches its own strategies and its own part of the limits.

- **Refused unless sorted.** Every write route a key can reach is in the table `WRITES` with what it writes to. One that isn't is refused to a
  key with any bound, and a test that collects the routes the server registers fails.
- **By what the request names, wherever it names it**: ids in the address (after the router decoded it) and in the body: the strategy that takes a
  closed one's pot, a run's wallet, a list of strategies. The bulk routes for held buys take only what the key reaches.
- **Shared things** (settings, tokens, a new wallet) and baskets that another strategy uses, a closed one included, are out of reach.
- **Wallets.** What a strategy bought lies on its wallet as free money, so a key spends free money only from a wallet that its own strategies
  alone have or ever had, and sends nothing to a wallet another strategy has. The pool gives its new strategies no wallet others used.
  Nor may it turn a strategy on, raise its share or widen the coins it takes on such a wallet: that is the same money by another way.
- **Checked twice** when a route waits for the network: before it, and in the step that writes or queues. A key revoked meanwhile is refused there. Bounds are read from the database every time.
- **An end** is checked like a revocation: at sign-in, before the write, before every signature of a send and before every message of `/api/stream`.
- **Only the owner** sets bounds. Giving a `full` key more takes the master password; each change is in the log with what was before.
- Turning the emergency stop on is never refused by a bound.

What it isn't: a bounded key still **reads everything**. A basket no strategy uses yet may be edited by every key. Two keys with the same strategy
can undo each other's work. A key without bounds reaches all of it, as before.

### Moving funds out

- **Address-book allowlist** (`engine/address-book.ts`): strategy forwards may only target addresses in the owner's
  address book; manual withdrawals may target the address book or another enabled wallet of this server on the same
  chain. Checked when a strategy is saved (`strategy-rules.ts`), when a withdrawal is requested
  (`routes-trading.ts`) and again in the executor right before the transfer is built (`prepareTransfer`). A swap
  that pays a saved address directly is checked again right before signing. Adding an entry needs the master
  password (`api/routes-book.ts`).
- **Sends by API keys** (`api/routes-send.ts`, `api/routes-convert.ts`, `engine/key-sends.ts`, ADR 0009): only a `full` key, only a
  wallet's free balance, only to an own wallet or the address book, never out of a non-custodial vault. A preview returns a
  confirmation bound by an HMAC to the key, amount, address, mode, fee ceiling and expiry; execute checks everything again in the
  wallet's turn. An owner-set limit ($500 in any 24 hours by default, all keys together, fees included) is read in the transaction
  that queues the send and writes the `withdraw.apikey` audit row (kept apart from the other events, so a flood can't push it out). Every send notifies Telegram. Creating a `full` key and raising
  the limit need the master password (`withPassword` in `api/routes-admin.ts`, counted with every other password check), so a stolen session can do neither. Revoking a key cancels its
  unsigned sends, and the executor checks the key before every signature, so a swap after an approval or a transfer after a swap is not
  signed for a revoked key; only what was already signed finishes. The limit covers sends alone; the trades, conversions and funding a key
  starts have a daily limit of their own (`engine/key-buys.ts`, $500 by default, all keys together). Such funding writes a `fund.apikey` row and notifies Telegram.
- Forwards send exactly the amount the confirmed buy received, never the wallet balance.
- EVM approvals are never unlimited. An allowance belongs to the wallet and the pinned router, so a buy approves its own
  `amountIn` plus that of the other open buys of the same wallet from the same token, at most the balance
  (`allowanceTarget` in `engine/executor.ts`); only the wallet can make the router spend it. What a cancelled or failed
  buy leaves stays approved until the next approval of that token resets it.

### Live gates and the kill switch

- Real transactions need `DIVERSIFY_ALLOW_LIVE=true` on the server **and** the owner switching live on in the panel
  (owner session only, the exact confirmation phrase, an unlocked vault). The executor re-checks both before a buy is
  marked `simulated` and right before signing (`assertLiveAllowed`), and again before the first broadcast of a signed
  transaction (`firstSendBlocked`). A start without the flag switches the panel back to paper.
- What a person or a key confirmed keeps its mode (`params.runMode`): confirmed on paper, or with no mode stored, it is never signed
  live (`assertLiveAllowed`).
- Simulated deposits and the simulator chain are always paper.
- Kill switch: panel, `pnpm cli kill`, MCP `emergency_stop` (control scope; on only), Telegram. Only the owner turns it off. It stops new buys and gas
  top-ups and pauses batching. A buy caught between simulation and signing goes back to `pending` unsigned; a buy
  signed but not yet sent is parked. Transactions already sent are tracked to completion; forwards and withdrawals
  go on, except those an API key started: they wait unsigned until the owner turns the stop off.
- The engine's own close of empty Solana token accounts (ADR 0026) is one more owner switch, off by default and refused to every API key.
  It is queued only in live mode with the vault unlocked, waits out the kill switch (the owner's own close goes on), and `assertLiveAllowed`
  refuses it once the switch is off, also in the last look before the key is used. It can only close the wallet's own empty accounts with
  the rent returned to the wallet (`assertSafeCloseAccountsTx`); a deposit that lands first makes the token program refuse the whole close.

### Limits (`engine/limits.ts`, `engine/executor.ts`, `engine/scheduler.ts`)

- Per strategy: share of each deposit, max trade, daily cap (USD), minimum batch, max fee share of a trade
  (`maxFeePct`), slippage, max price impact, minimum liquidity, stock premium and halt rules.
- Global: max trade, daily cap, gas reserve per chain, max deposit age. The gas reserve must be above 0 and is never
  spent by buys, gas top-ups or forwards; the owner's withdrawal of the whole native balance sends it too, keeping only
  that transfer's fee (sweeping a wallet is the point of it).
- The daily caps count buys and gas top-ups on the UTC day they are sized, whatever day they were planned for; the
  per-trade caps leave gas top-ups alone (they are at most 15% of a batch). Rent of token accounts opened earlier that day is a
  deposit, not a buy, and is not in the day's total ([DIRECT_DELIVERY.md](DIRECT_DELIVERY.md)).
- A run forced from the owner's session may buy stock legs outside the US session; one an API key forces keeps them
  waiting for the open, like a scheduled run.
- When a USD limit is set and no price is available, the trade waits instead of running unchecked.

### Execution quality

- Quotes come from on-chain quoters (EVM: Uniswap/PancakeSwap QuoterV2 and V2 routers, addresses pinned in
  `chains/evm/dexes.ts`) or Jupiter. Third-party market data is used for display, USD limits and checks that can
  only hold a buy back, never for amounts or `minOut`. One such check compares every quote with our own prices:
  an output worth less than the input minus the strategy's max price impact (plus the pools' fees and 1% for an on-chain quote) returns the money to the pot
  (`checkQuote` in `engine/buy-checks.ts`).
- `minOut` is derived from the quote and the strategy's slippage and enforced on-chain by the swap; stale quotes are
  refused (EVM 60 s, Solana 30 s); EVM swaps carry a 5-minute deadline.
- A quote whose price impact exceeds the strategy's limit, or a network fee above its fee limit (`maxFeePct`, or the buy's share of the batch's fee budget),
  returns the money to the pot.
- Every transaction is simulated immediately before signing; a revert stops it, and so does a simulated swap output
  below `minOut`.

### Token risk: the owner decides

By the owner's decision, token risk is **not** a gate. The engine shows the analysis (`analyzeToken` in the chain
drivers: proxies, owner functions, freeze/mint authority, missing route back) and the user evaluates the contract
themselves. The panel links every token to its explorer (and its contract code on EVM), on mainnets to GoPlus and
TokenSniffer (EVM) or RugCheck (Solana), and to a prefilled AI review (ChatGPT by default; Claude, Perplexity or a
custom one)
(`packages/shared/src/sources.ts`, `apps/web/src/lib/token-check.ts`). Only execution-quality guards (price impact,
independent price, fee, stock rules, slippage via `minOut`, liquidity minimum, simulation) stop a trade;
`prepareBuy` stores the analysis and buys whatever the risk level. A token that can be bought but not sold, or that
taxes or freezes transfers, will be bought if the user chose it.

### Deposits

- Deposits are only scanned up to the safe height (confirmations / commitment).
- Deposit, pot credit and cursor are committed in one transaction; `UNIQUE (deposit, strategy)` credits and
  deterministic deposit ids make re-scans and restarts harmless.
- Transactions sent by the wallet itself (or by the vault operator) are never deposits, which prevents buy loops.
- Tokens a strategy buys never count as its deposits. The chain's coin pays network fees and funds buys only when a
  strategy names it, whatever the amount.
- Deposits older than the max deposit age when first seen are ignored.

### Recovery

- Every state change is persisted before the side effect that follows. The signed raw transaction is stored before
  broadcast: after a crash it is re-broadcast or proven dead, never signed twice. After three `expired` answers 15 seconds
  apart (EVM nonce consumed, Solana blockhash past its last valid height) what moves money is replaced only with the proof that it
  never landed (`engine/landing.ts`); without one it waits, then goes to the owner. An approval's replacement reuses the nonce.
- Without `DIVERSIFY_MASTER_PASSWORD_FILE` the engine waits for the owner to unlock after a reboot.
- Lost owner wallet: `pnpm cli reset-owner` (needs shell access to the box).

### MCP server and AI agents (`apps/mcp`)

- The MCP server is an HTTP client with an API key; it has no keys, database or chain access.
- **The public door** (`--door`, off by default; [ADR 0023](adr/0023-a-public-door-for-hosted-apps.md)) is the one part meant for the internet: a process of its own
  without keys or data. It marks its requests to the engine, which then takes only keys made for the internet (an end within 90 days, own daily limits) and no
  session; the mark only takes away, so it needs no secret. A key's shape is checked before the engine is asked, and the key before the request's body is read.
  Apps sign in with a 256-bit one-time code the owner makes in the panel; ChatGPT and Claude are pinned by client id and callback, and nothing a stranger names is
  fetched. PKCE (S256) is required, codes work once.
- The `diversify` command (`apps/mcp/src/cli.ts`) is the same client. Its questions, `--yes` and its refusal to spend prevent accidents;
  they are not a boundary: an agent with a shell can call the API with the same key. The key's scope is the boundary.
- No tool can switch to live, send outside the owner's wallets and address book, edit the address book, touch keys or the vault, or
  manage API keys; the server refuses all of these for every key. `send_assets` and `execute_convert` need the `full` scope and work
  within the bounds under "Moving funds out". An `admin` key can call
  `POST /api/trade/execute` directly for a manual buy into the wallet itself (never to another address).
- Strategies created through MCP are always disabled; `update_strategy` cannot enable them; enabling needs
  `set_strategy_enabled` (control scope), and the bundled guide and prompts require explicit human approval first.
- Third-party text in tool output (token names, risk messages, event text) is stripped of control characters and
  length-limited, and the server instructions tell the model to treat it as data.

### Third-party data and logos (`tokens/`)

- **Icons** (`tokens/icons.ts`, `tokens/safe-fetch.ts`, `api/routes-icons.ts`): logo URLs come from third-party token lists
  and provider APIs, so the server fetches and caches them and the browser never contacts those hosts (the panel loads
  `/api/icons/:chain/:address` only). Which source speaks for a token is fixed by the source, never by the token: the
  issuer's own metadata (xStocks, Ondo), then curated lists (Jupiter verified, Uniswap, PancakeSwap), then CoinGecko's image
  for a ranked coin and the Trust Wallet repository; the same asset on another chain is found by CoinGecko id or by issuer
  plus underlying stock, never by symbol or name, because any token can call itself USDC. A logo a project reports about
  itself (DexScreener) or a token read from the chain is not served. Otherwise the server draws an SVG from a fixed
  template whose only variable part is the ticker's first two ASCII letters or digits, escaped on top of that.
- **Logo fetching** (`safeFetchImage`): https only, no credentials in the URL, at most 2 redirects (each re-checked), 512 KB,
  8 s in all, four downloads at a time. The target must be public: an IP-literal host is range-checked after stripping the
  brackets of an IPv6 literal, IPv6 forms that merely wrap an IPv4 address (IPv4-mapped in either spelling, NAT64, 6to4) are
  judged by the IPv4 inside, and every DNS answer is checked inside the socket's own lookup, which also defeats DNS
  rebinding. Only PNG, JPEG, WebP and GIF are accepted, and only when the first bytes match the content type: an SVG from
  outside is refused (scripts, `foreignObject`, external references), so the one kind of image that can carry active
  content is never fetched. The cache (`<data dir>/icons`) is read back by its bytes, not by what was written beside them;
  an entry is refreshed after 7 days (the old one is served meanwhile), a miss is remembered for a day, and nothing is
  fetched or written for a token the catalog does not know. Icons are served with `nosniff` and a `default-src 'none';
  sandbox` CSP.
- **Market and token-list APIs** (`tokens/providers/http.ts`): every request has a timeout, and a response body is
  capped while it streams (8 MiB by default; 32 MiB for whole token lists; CoinGecko sets its own caps) before it is
  parsed and schema-validated. Third-party text is stripped of control and bidi characters.

- **Prices of venues nothing is bought at** (`chains/evm/cow-api.ts`, `engine/price-only.ts`): CoW Protocol is asked for a price with the two tokens, the amount and an address that is nobody's; it learns the server's address and
  which token is looked at (a basket's tokens too, at about the size of their buys, so what a server holds can be guessed), never a wallet. Its answer is shown and decides nothing: not whether a token can be bought, not a buy's price. An answer far from our own price is shown as such. Orders signed off chain would need
  a threat list of their own: [design/liquidity-providers.md](design/liquidity-providers.md), section 11 (proposed, not built).

### Telegram bot (`notify/telegram.ts`)

- The token is not in the vault, so that after a restart with a locked vault the bot can say that buying waits. It is sealed with a
  random key in `<data dir>/telegram.key` (owner-only rights): a copy of the database alone doesn't open it, but **whoever can read
  the server's disk can write as the bot**. They can't touch wallets, whose keys stay in the vault, and the bot takes commands
  only from the bound account, unlocks nothing and accepts no password. The bot binds to the Telegram user id that sends a private `/start` with a
  one-time code from the panel (random, valid 15 minutes, single use, stored only as a hash); a configured owner
  username is an extra check, never enough on its own. Wrong codes, groups and strangers get no answer. Setup and
  re-binding are owner-only and need the master password, so a stolen session can't take the bot; the bound chat is told of
  every new link, and the old chat when the bot leaves it.
- From the bound account it can read (state, portfolio, activity, strategies, deposit addresses with their balances, API keys' names
  and what they changed last), operate the kill switch, turn individual strategies on or off, and choose which reports it sends.
  The kill switch and strategies go through a confirmation button that expires after 10 minutes; the report switches act at once and
  are audited, and security notices can't be switched off. It cannot change limits or other settings, edit the address book,
  withdraw, switch to live, or touch keys and the vault.
- Anyone can name a token, and an `admin` key names strategies and wallets. Every such value is escaped, kept on one line, cut to a
  length, and broken where Telegram would make a link, a mention or a command of it (`esc` in `telegram-format.ts`), so it can't
  speak in the bot's voice or push other lines out.
- The picture of the portfolio is drawn by the server itself and goes to Telegram like the text: Telegram can read both.
- Security notices (sends and funding by API keys, sign-in wallets, bind links) are messages of their own that the bot never edits,
  merges or deletes. Ids of its other messages are in the database (`telegram.chat`), without their secrets: there are none in them.
- **Questions of agents** (`POST /api/owner-questions`, `notify/owner-questions.ts`). A `control` key can put a question with 2 to 4
  buttons before the owner. The text is the agent's, so it could try to pass for the bot or to phish: it stands in a quote under a
  header with the key's name and a line saying who wrote it, is one line of plain text without links, and links, mentions and
  commands in it are broken up. At most 3 are open and 20 asked a day per key. The answer is stored for the key that asked and read by no route:
  it authorizes nothing, so a misleading question gives the key no right it did not have.

### Host

- Docker: read-only root filesystem, `no-new-privileges`, all capabilities dropped, data in a named volume.

## Threats by actor

| Actor | What they could try | What stops it | Residual risk |
|---|---|---|---|
| Network attacker | Reach the panel | Loopback bind, wallet sign-in, rate limits, origin check, SameSite | Panel exposed by the operator against the docs; plain HTTP to a remote MCP URL (the MCP server warns) |
| Stranger at the public door | Guess or replay a key, catch the sign-in, flood it | Only keys for the internet, 256-bit codes for one pinned app, PKCE, bounds on slow and many requests, no route to the panel | A link to the sign-in page sent by someone else: paste a code only after starting it in the app yourself. A flood can make the door unreachable, an emergency stop through it included: use the panel or Telegram |
| Maker of the AI app, or who takes over the owner's account there | Use the key it holds; read all the app reads | The key's scope, daily limits, end; live trading and new recipients stay with the owner | Can spend up to the key's daily limits until it is revoked |
| Hostile web page | DNS-rebind to the panel, frame it, reach an owner-only route through an encoded path | Host allowlist, `frame-ancestors 'none'` / `X-Frame-Options`, authorization on the router's canonical path, SameSite and origin check | Every name in `DIVERSIFY_ALLOWED_HOSTS` is trusted; the check does not replace the loopback bind |
| Hostile token list or logo URL | Make the server fetch an internal address (SSRF), or an oversized body | Public-address check on IP literals and on every DNS answer, https only, size and redirect caps, image types only | Requests to public hosts still leave from the owner's IP |
| Hostile backup file | Plant a key under another address, adopt a cheap KDF | Address-from-key check, KDF floor and ceiling, whole-backup refusal | A backup that contains a non-custodial vault wallet is refused too: its sealed key is the operator key, which does not derive the vault contract's address (see gap 15) |
| Telegram account takeover | Resume trading, enable strategies, read balances and deposit addresses | Binding to the user id by a one-time code, expiring confirmations, live gates, limits, address-book allowlist | Can turn on any strategy the owner already configured; protect the Telegram account (2FA) |
| Network attacker | Tamper with RPC traffic | HTTPS endpoints | Plain-HTTP RPC URLs are accepted |
| Malicious token | Honeypot, tax, freeze, upgrade | Simulation catches buy-side reverts; `minOut` catches buy-side taxes beyond slippage; analysis is shown | Sell-side traps are by design the user's call (see above) |
| Issuer (tokenized stocks) | Halt, freeze, premium off-hours | Halt flag and premium rule defer the buy | Freeze after purchase |
| MEV | Sandwich the swap | `minOut` from slippage, price-impact limit, short deadlines | Loss up to the configured slippage on every Ethereum swap through the public mempool |
| Compromised RPC | Fake deposits, fake quotes, fake balances | Deposit dedupe; balance clamp; simulation; pinned routers; `minOut` enforced on-chain | A lying RPC can invent a deposit (the pot then spends real balance) and return a low quote that sets a low `minOut`; one RPC is trusted at a time (fallbacks are for availability, not cross-checking) |
| Compromised Jupiter | Hostile swap transaction, low quote | Quote/payload match check; swap guard (only the instruction shapes a Jupiter swap uses, value only to the wallet or the saved recipient); quote checked against our own prices; transaction must need only the wallet's signature; its expiry comes from our own node, and an order id from /execute counts only with the wallet's signature in that transaction; simulation before signing, output at least `minOut` | The Jupiter program's inner (CPI) behaviour is trusted; a quote low by less than the price-impact limit passes |
| Prompt-injected agent (`read`) | Exfiltrate data | Owner-only routes; no secrets via API | Balances, addresses and history are readable |
| Prompt-injected agent (`control`) | Start spending | Live gates; limits; destinations | Can enable a disabled strategy without human approval (approval is a prompt convention, not enforced); can send the owner misleading questions in Telegram, marked as its own words |
| Prompt-injected agent (`admin`) | Raise caps, loosen slippage/impact, pick junk tokens, spend the pot now | Funds stay on the owner's wallets or go to the address book; destinations are owner-only; live gates; the daily limit for buying and funding by keys, which no key can raise | Value loss through bad trades: up to the daily limit by the purchases it starts, all keys together. Past it by what the engine buys on its schedule with a basket, limits or schedule the agent changed, or a strategy it enabled: pots and new deposits, within whatever caps the agent itself set; it can change global caps. It can build a strategy on any wallet, but it can only add wallets whose keys the vault makes (derived or generated); watch-only addresses, imported keys and vaults are owner-only |
| Prompt-injected agent or stolen key (`full`) | Send funds to an attacker, or drain a wallet in many small sends | Recipients are the owner's wallets and address book only, and no key can add one; free balances only; the daily limit, counted atomically; preview hash and idempotency key; audit row and Telegram message per send; emergency stop | By sending: up to the daily limit, between the owner's own addresses, plus fees. Past it, and with an `admin` key too, up to the daily limit for buying: free money into a strategy that forwards to an address the owner chose (`/fund`, a one-time run), or into a worthless token. What the engine buys on its schedule after a key changed a strategy has neither limit, as for `admin`. Closing a strategy makes its pot free. The human's yes is a prompt convention |
| Stolen session | Act as owner | Session expiry, password confirmation for key reveal, vault export, password change, new address-book entries, new sign-in wallets, `full` API keys and a higher limit for what keys send or buy; the owner can end it from another browser | Can withdraw to existing address-book entries and own wallets, and switch to live if `DIVERSIFY_ALLOW_LIVE=true` |
| Program or agent running as the owner's user, after `diversify login` | Read the owner session from `~/.config/diversify/credentials.json` and act as the owner | File 0600, folder 0700, refused when others can read it; confirmed in the panel with the master password; 12 hours; listed and ended in Settings > Account or by `diversify logout`; a new recipient, a key, a phrase or a backup still needs the master password; the vault may be locked | As for a stolen session: withdrawals to the address book and own wallets, live trading if `DIVERSIFY_ALLOW_LIVE=true`. The terminal's questions prevent accidents, not this. Give agents an API key, not the sign-in |
| Someone sending the owner a code of `diversify connect`, or a link with it | Have the owner approve an API key for a stranger | The link only looks the code up: nothing is given before the owner approves. The dialog names who asks and from where, says to compare the code, shows the access and limits, and takes the master password for a `full` key; codes last minutes and work once, and the key is made when that terminal collects it. The key is listed and can be revoked; its creation is logged with `via: pairing` | The owner can still approve a stranger's code. The key then does what was approved, within its daily limits, and never the owner's part |
| Someone sending the owner a terminal's code | Have the owner confirm a sign-in that is not theirs | The page says to confirm only a code this person's own terminal shows, names the terminal (letters and digits only) and asks for the master password; codes last minutes and work once | The owner confirms a stranger's code anyway |
| Physical / root access | Read disk, memory | Vault encryption at rest | Unlocked key in memory; the password file if auto-unlock is used; `reset-owner` via CLI |

## Known gaps and recommendations

1. **Address-book writes: partly fixed.** Adding an entry now needs the master password (`api/routes-book.ts`), so a
   stolen session alone cannot add a destination. Recommendation, still open: a delay (e.g. 24 h) before a new entry
   can receive funds, with a Telegram notification.
2. **Admin API keys can loosen the rails.** `update_settings` and `update_strategy` can raise caps, slippage and
   price-impact limits. **Partly closed** by ADR 0020: a key held to its own strategies can't touch the settings all share, and has its own
   daily limits; it can still loosen its own strategies. Recommendation: make loosening global caps owner-only.
3. **Strategy enabling is not approval-gated.** A `control` key can enable any strategy. Recommendation: an optional
   owner confirmation (panel or Telegram button) before a strategy created or changed by an API key starts spending. An
   agent can now ask with `ask_owner`, but the server doesn't tie the answer to the change, so this stays a convention.
4. ~~Jupiter transactions are not inspected.~~ **Fixed:** `chains/solana/swap-guard.ts` decodes every returned swap
   and accepts only the instruction shapes a Jupiter swap uses (compute budget within the requested priority cap,
   token accounts created for the wallet, SOL wrapped only into the wallet's own wSOL account, unwraps back to the
   wallet, the Jupiter program); transfers, approvals, authority changes and unknown programs are refused. The
   executor also refuses to sign when the simulated output is below `minOut`. Since 2026-12-22 a swap to the wallet
   itself is held to what was asked like a direct one: one route instruction whose accounts, input amount, minimum and
   platform fee are decoded and compared, and a simulation showing at most the input, no other token, and SOL only for
   the fee and account rent. Remaining: the Jupiter program could behave differently on chain than in that simulation.
5. ~~Watch-only wallets count as "own" wallets.~~ **Fixed:** manual transfers may go to the address book or to a
   wallet whose key the vault holds; a watch-only address (added without the master password) does not qualify
   (`engine/address-book.ts`).
6. **Single-RPC trust.** Recommendation: optional quorum reads (two RPCs agree on head, deposits and quotes) for
   deposit detection and before signing; document using a private RPC.
   The proof that a transaction never landed, which returns money to the pot and allows a replacement, also rests on one endpoint:
   its complete list of the wallet's transactions is believed when no other endpoint says "landed" (public nodes keep only days, so
   asking for agreement would leave an idle wallet without any proof). An endpoint that hides one transaction from an otherwise
   complete list, while the others are silent or pruned that time, could make the engine buy twice; with one endpoint configured
   nothing cross-checks it.
7. **Public-mempool MEV on Ethereum.** Recommendation: support a private transaction endpoint (Flashbots Protect,
   MEV Blocker) as the broadcast RPC and document it; keep slippage tight for liquid pairs.
8. **Spam deposits under an "any token" trigger** (new strategies created in the panel pay with the chain's
   stablecoins; the chain's coin is fee money and never funds buys unless named). A worthless token sent to the
   wallet is credited to the pot and can waste gas on swap attempts. Mitigations today: USD limits require a price,
   `minBatchUsd`, fee guard. Recommendation: require a known USD price for "any asset" credits.
9. ~~Token-risk policy drift.~~ **Fixed:** `prepareBuy` no longer defers `high` risk tokens; it stores the analysis
   and buys. The panel shows the analysis with links to checkers and a prefilled AI review (see "Token risk: the
   owner decides").
10. **Auto-unlock password file.** It defeats encryption at rest for anyone who can read the volume. Recommendation:
    prefer manual unlock; when used, keep it on a separate, permission-restricted secret mount.
11. ~~Telegram binding by username.~~ **Fixed:** the bot binds only through a one-time code shown in the panel
    (random, 15 minutes, single use, stored as a hash); the username is an extra check (`notify/telegram.ts`).
12. **Smart contracts** in [diversify-vaults v0.1.1](https://github.com/hlibsuslov/diversify-vaults/releases/tag/v0.1.1)
    (`DiversifyVault`, `DiversifyVaultFactory`) are unaudited; the vault mode must not be used on mainnet before an
    audit.
13. **No reorg rollback for deposits (TODO).** The EVM scan trusts the heights it reads once they are `confirmations`
    deep (default 12 on Ethereum, 15 on BNB Chain) and stores only a block number as the cursor, no block hashes. A
    reorg deeper than that would leave a credited deposit that no longer exists on the canonical chain, and the pot would
    spend real balance against it. Recommendation: store `(height, hash)` checkpoints with the cursor, compare the hash
    of the cursor block on every scan, and on a mismatch walk back to the common ancestor, rewind the cursor and mark
    deposits above it as `reorged` (not credited, or reversed while still unspent).
14. **Internal transfers are reported, not credited.** A deposit sent by a contract call (a payout, some exchange
    withdrawals) is not in any block's transaction list. For a plain account whose nonce did not move, the scan compares
    the balance at the end of each range with the start and raises a `monitor.unexplained` warning (log and Telegram)
    for the part that no visible transfer explains; the owner invests it with "Use wallet balance". Not covered:
    ranges in which the wallet sent a transaction (its fee and value are not known without receipts), contract
    wallets, and ranges whose end state the node has already pruned. Recommendation: trace-based detection
    (`trace_block` / `debug_traceBlockByNumber`) or an indexer API for chains where it is affordable.
15. **Backups cannot carry non-custodial vault wallets.** Restore now requires each key to derive the address it is
    filed under; a vault wallet's sealed key is its operator key, and the backup format does not say which wallets
    are vaults, so a backup containing one is refused. Recommendation: record the key source in the backup and skip
    the check for `contract` wallets (their vault metadata is not in the backup either, so they cannot work after a
    restore today).
16. ~~Authorization decided on the raw URL.~~ **Fixed:** the owner-only and public-route checks use the path the router
    matched (so encoded or alternative spellings of `/api/...` cannot bypass them), absolute-form request targets are
    refused, and the `Host` header must be loopback or in `DIVERSIFY_ALLOWED_HOSTS` (DNS rebinding).
17. ~~Logo fetcher bypass through IPv6.~~ **Fixed:** bracketed IPv6 literals were never range-checked and IPv4-mapped
    (`::ffff:7f00:1`) and NAT64 forms were not unwrapped, so `https://[::1]/...` reached loopback without passing the
    DNS guard. All provider responses are now size-capped while streaming.
18. ~~No framing or sniffing protection.~~ **Fixed:** `X-Frame-Options`, `frame-ancestors 'none'`, `nosniff` and
    `Referrer-Policy: no-referrer` on every response. Remaining: no `script-src` (the inline boot script in
    `index.html` would need a nonce or hash first).
19. ~~Restore trusted the backup.~~ **Fixed:** weak scrypt parameters and keys that do not match their address are
    refused (see gap 15 for the one legitimate exception it also blocks). The sign-in message's URI scheme follows
    `DIVERSIFY_COOKIE_SECURE`.

20. ~~Daily caps missed late buys.~~ **Fixed** (review of 2026-12-12): a buy counted on the day it was planned for, so
    one held past midnight (by the emergency stop, a retry or a stock leg waiting past its open) spent on a day that did
    not count it. It now counts on the day it is sized (`countOnToday` in `db/store.ts`).
21. ~~An API key could force stock legs out of the US session.~~ **Fixed:** `run-now` and *fund and run* by an API key
    plan stock legs for the open; only the owner's session skips the session rule. Halt and premium rules applied
    either way.
22. ~~Gas top-ups outside every cap.~~ **Fixed:** top-ups count toward the strategy and global daily caps (not the
    per-trade caps).
23. ~~A gas reserve of 0.~~ **Fixed:** `PATCH /api/settings` refuses it (an `admin` key could set it and let buys spend the
    wallet's last coin, leaving it unable to pay fees).

Report vulnerabilities privately as described in [SECURITY.md](../SECURITY.md).
