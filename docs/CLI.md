# diversify: every command

<!-- Made from the commands themselves by `pnpm contracts:update`. Do not edit: a test compares it. -->

What the program knows about itself, for reading and searching. How it is meant to be used: [apps/mcp/README.md](../apps/mcp/README.md);
why it is so, and what the exit codes promise: [design/cli.md](design/cli.md); for an AI agent: `diversify guide`.
`diversify help <command> --full` has the complete text of a command, `--json` its schemas.

```text
diversify: your engine from the terminal

  diversify                                  interactive: type / for commands
  diversify login                            sign in, in the panel or with an API key
  diversify <command> [--option value ...]   one command, for scripts and agents

  diversify portfolio                        what you hold
  diversify run "Weekly mix"                 buy now; a name goes wherever an id does
  diversify watch                            what the engine does now, step by step
  diversify completion                       Tab for commands, options and names in bash, zsh, fish
  diversify agent setup claude-code          give an AI agent all it needs: a key you approve, the tools, the skill
  diversify connect                          only the key: approved in the panel by a code, never typed or shown
  diversify mcp add claude-code              only the tools over MCP; also Cursor, VS Code and others, here or over SSH
  diversify guide                            how an AI agent works with it (--skill: as a skill file)

  diversify check                            whether anything needs attention, for cron and agents (exit code 0 or 1)
  diversify export-setup > setup.json        baskets and strategies as a file to edit
  diversify plan setup.json                  what the file would change (apply makes the changes)

  diversify status                           who you are, the trading mode, the vault
  diversify stop --reason "..."              stop buying now
  diversify api GET /api/overview            any request to the engine's API
  diversify commands [words]                 all 181 commands, or those about something
  diversify help <command>                   one command and its options

Options for every command:
  --json        the full result as JSON on stdout
  --pick A,B.C  only these fields of the result, as JSON
  --csv, --ids  a list as a table for a spreadsheet, or only its ids
  --wait        follow the buy or the send the command starts to its end (--timeout 10m)
  --out FILE    save the result as JSON to a new file only you can read
  --args JSON   all arguments as one JSON object (or @file, or - for stdin)
  --dry-run     show the request and what would change; send nothing
  --profile P   the sign-in saved as P (diversify login --profile P), or DIVERSIFY_PROFILE
  --yes, -y     consent to a change without being asked
  --no-input    never ask, even in a terminal

DIVERSIFY_API_KEY, when set, is used instead of the sign-in, with DIVERSIFY_URL for the engine's address.
Exit codes: 0 done, 1 refused or failed (plan: there are changes; check: something needs attention), 2 wrong call, 3 needs the owner's consent, 4 not signed in or not allowed, 5 accepted and still going, 75 try later.
```

## The program's own commands

`login`, `logout`, `status`, `profiles`, `mcp`, `watch`, `apply`, `guide`, `help`, `commands`, `completion`, `version`.

```text
login: sign this terminal in

  --panel      the panel shows who asks and takes the master password: everything the owner can do, until the session ends
  --key        an API key, typed when asked or piped in on stdin: what that key may do
  --profile <name>  save it under a name, beside the others: a key per agent, or several engines. Use it with --profile or DIVERSIFY_PROFILE
  --url <url>  the engine's address; the last one used, DIVERSIFY_URL or http://127.0.0.1:8787 when left out

The sign-in is kept in a file only you can read (~/.config/diversify). diversify logout ends it.
```

```text
connect: ask the owner for an API key; nobody types or copies it

  Shows a code and where to approve it. The owner compares the code in the panel, chooses the access and its limits, and approves.
  The key is saved here in a file only you can read, and never shown.

  --profile <name>    save it under this name (agent). Then: --profile <name>, or DIVERSIFY_PROFILE
  --access <level>    the access to ask for: read, control, admin or full (full). The owner decides
  --url <url>         the engine's address; the last one used, DIVERSIFY_URL or http://127.0.0.1:8787 when left out
  --timeout <time>    stop waiting after this long, like 50s or 5m. The code stays good for 10 minutes: run the command again to go on
                      waiting. Without a terminal it is 50s
  --cancel            forget the code that is waiting
  --allow-plain-http  send the key unencrypted to an engine on another machine
  --json              one JSON object per line: first the code and the link, then the result

Exit codes: 0 connected, 75 not approved yet (run it again), 4 the code expired.
```

```text
agent: give an AI agent all it needs, in one command

  diversify agent setup <client>   claude-code, claude-desktop, cursor, vscode, codex, gemini

  1. asks the owner for an API key by a code, when the profile has none that works
  2. registers the MCP server with the client (Claude Code; for the others it prints what to paste)
  3. writes the skill that teaches the agent the diversify command (Claude Code)
  4. prints the rule that lets the client call the tools without asking at each one, and what is in the way of a buy

  --access <level>    the access to ask for: read, control, admin or full (full). The owner decides
  --profile <name>    the name the key is saved under; the client's when left out
  --url <url>         the engine's address, when it runs somewhere else; as for connect. The entry keeps it
  --name <entry>      what the client calls the server (diversify)
  --scope <scope>     Claude Code's: user (every project, the default), local (this folder) or project
  --skill-dir <dir>   where skills are kept (~/.claude/skills); --no-skill writes none

Safe to run again: what is done already stays. Exit code 75: the owner has not approved yet, run it again.
```

```text
mcp: connect an AI client (claude-code, claude-desktop, cursor, vscode, codex, gemini)

  diversify mcp add <client>      register the server; Claude Code at once, for the others it prints what to paste
  diversify mcp config <client>   only print it
  diversify mcp serve             the server itself, over stdio: what the client starts

  --profile <name>      the API key to use, by the name it is saved under; the client's name when left out. Without one the owner is asked
                        for a key by a code, in the panel
  --access <level>      the access to ask for then: read, control, admin or full (full)
  --name <entry>        what the client calls the server (diversify)
  --scope <scope>       with add claude-code: local (this folder, the default), user (every project) or project
  --url <url>           with add and config: the engine's address, as for connect. The entry keeps it
  --via-ssh <me@host>   with config: for a client on another machine, which starts the server here over SSH. Nothing new listens

The key stays in a file only you can read (~/.config/diversify), never in the client's settings.
serve also takes --http [host:port], --allow-remote and --allow-host <name>: one server for many clients, each with its own key.
--door [host] makes it the public door for ChatGPT, Claude and others on the internet (docs/HOSTED_APPS.md).
```

```text
watch: follow buys, sends and moves step by step, as they happen

  diversify watch                   everything the engine does; in a terminal a live screen, Esc leaves it
  diversify watch <strategy|id>     one strategy (id or exact name), or one batch or transaction by its id

  --jsonl          one JSON object per change on stdout (type, id, state, wait, legs): for programs and agents
  --until-done     end once everything being followed is over: exit 0 all done, 1 something was not, 75 still going at the timeout
  --timeout <30s>  stop following after that long: 30s, 10m, 2h (10m with --until-done, else none)

Watching only reads. Leaving it stops nothing. A command that starts a buy or a send takes --wait to do the same for what it started.
```

```text
apply: make the engine as a setup file says

  diversify apply setup.json     (or - for stdin) the changes diversify plan setup.json shows, in that order
  --plan-hash <hash>             only if the plan is still the one with this hash: what was looked at is what is made
  --yes                          consent to all of it; without it a person is asked, and asked again before a strategy goes on
  --dry-run                      show the plan, change nothing
  --json                         every step with its status: done, failed, unknown, not_started

Each change is the request of the single command (update-basket, create-strategy, ...), with the rights and the consent that one needs. New
strategies are created switched off; "enabled": true switches them on at the end. What the file does not name is never deleted. Before each
step the engine is read again: somebody else's change in between stops it. It stops at the first failure; run it again to finish.
Exit codes: 0 the engine is as the file says, 1 a step failed or the plan is another by now, 2 the file is wrong, 3 consent, 75 try again.
```

```text
completion: Tab completes commands, options and the names of your strategies in your own shell

  bash   add to ~/.bashrc:                 source <(diversify completion bash)
  zsh    add to ~/.zshrc, after compinit:  source <(diversify completion zsh)
  fish   run once:                         diversify completion fish > ~/.config/fish/completions/diversify.fish
```

## With a `read` key

They look and change nothing.

### get-overview

Engine overview. Current state of the diversify engine. For people also `overview`.

### get-permissions

What this connection may do. The permissions of this connection, so you can tell before asking whether an action is allowed.

### get-settings

Engine settings. Trading mode, kill switch, whether live mode is allowed on this server, global trade limits, gas reserves and top-up, confirmations and market-data sources.

### list-chains

List chains. Supported chains with health (RPC reachable, head block), enabled state and the DEXes available on each.

### list-wallets

List wallets. Wallets the engine watches or trades with. For people also `wallets`.

### get-wallet-balances

Wallet balances. Native and token balances of one wallet with USD values where a price is known.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.

### list-token-accounts

Token accounts. Solana wallets only.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.

### get-wallet-gas

Wallet gas health. How many swaps a wallet's native balance still pays for.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.

### get-deposit-addresses

Deposit addresses. Where the human should send money.

### list-address-book

Address book. The owner's address book.

### list-baskets

List baskets. Baskets. For people also `baskets`.

### list-strategies

List strategies. Auto-buy strategies with their basket or rotation, schedule, rebalancing, fee guard, stock rules, limits and live state (pot, next run, why it is waiting). For people also `strategies`.

### get-strategy

Strategy details. One strategy in full, with its live state.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.

### preview-batch

Preview the next batch. Dry run with live quotes, on the strategy's current configuration (enabled or not).

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.

### search-tokens

Search the token catalog. Search the engine's token catalog by symbol, name, stock ticker, company name or address, with filters.

- `--query <text>`: Free text.
- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>`: Restrict to one chain.
- `--asset-class <crypto|stock>`: crypto or tokenized stock.
- `--issuer <xstocks|ondo|bstocks|backpack>`: Only tokenized stocks of one issuer.
- `--verified-only`: Only tokens from curated lists.
- `--include-unverified`: Also list unverified tokens in a search (ranked last); they are easy to fake.
- `--min-liquidity-usd <number>`: Minimum liquidity of the top pair, in USD.
- `--max-risk <low|medium|high>`: Highest acceptable risk level.
- `--available-to-buy`: Only tokens whose last tradability check found a size that works (bought and sold back).
- `--available-to-sell`: Only tokens whose last tradability check quoted a way to sell what a buy returns.
- `--available-for-usd <number>`: Only tokens whose last check found this amount within the sizes that work (between the smallest and the largest checked).
- `--trading-status <available_now|available_from|waiting_for_market|insufficient_liquidity|alternative_route|restricted|data_unavailable|not_checked>`: Last check's reading.
- `--sort <liquidity|volume|marketCap|change24h|symbol|updated>`: Sort order after the match and trust tiers.
- `--limit <number>`: Maximum number of rows to return (1-100, default 20).

### get-token

Token details. Full details of one token.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Chain key, e.g. ethereum, bsc, solana.
- `--address <text>` (required): Token contract or mint address.

### refresh-token-analysis

Refresh token market data and risk analysis. Ask the engine to re-fetch market data and re-run the risk checks for one token now, then return the updated token. It asks nothing.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Chain key, e.g. ethereum, bsc, solana.
- `--address <text>` (required): Token contract or mint address.

### list-deposits

Recent deposits. Most recent incoming deposits detected on the watched wallets, newest first, with amount, USD value, confirmation status and whether it was simulated. For people also `deposits`.

- `--limit <number>`: Maximum number of rows to return (1-100, default 20).

### list-executions

Recent executions. Recent buys, forwards and other executions with status (held, pending, submitted, confirmed, failed, skipped, cancelled), amounts, DEX, fees and errors (with their DVF code. For people also `buys`.

- `--status <text>`: Only executions in this status.
- `--kind <auto_buy|manual_buy|forward|withdraw|gas_topup|close_accounts>`: Only this kind, e.g. withdraw.
- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>`
- `--strategy-id <text>`
- `--wallet-id <text>`
- `--limit <number>`: Maximum number of rows to return (1-100, default 20).
- `--offset <number>`: Rows to skip, for the next page.

### get-analytics

Performance analytics. For what was bought in a time range.

- `--range <7d|30d|90d|all>`: Time range (default 30d).

### list-events

Engine event log. Recent engine log entries (deposit detected, trade skipped, errors, kill switch changes). For people also `events`.

- `--level <debug|info|warn|error>`: Only this level.
- `--category <financial|system|security|debug>`: financial, system, security or debug.
- `--limit <number>`: Maximum number of rows to return (1-200, default 30).

### get-strategy-readiness

Readiness of each basket token. Per basket token, what the strategy's next batch will do and why, by the engine's own rules (no quotes are made).

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.

### list-unavailable-tokens

Tokens set aside. Tokens the engine has set aside because they can't be bought right now (no route, token not tradable, no reference price, thin pool, halt, closed session, failed simulation), with the failure class, the number of failures in a row and when each is checked again.

### get-reconciliation

Reconcile the pots. Checks every strategy's books (real money only).

- `--onchain`: Also read wallet balances on chain (RPC calls).

### get-provider-status

Outside providers. Health of the outside services the engine depends on.

### quote-swap

Quote a swap. Get a price quote for swapping one asset for another from a wallet on its chain.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--asset-in <text>` (required): Asset to sell.
- `--asset-out <text>` (required): Asset to buy.
- `--amount <text>`: Amount in human units, e.g. "0.25".
- `--amount-base-units <text>`: Exact amount as an integer in base units (wei, lamports, token units).
- `--slippage-bps <number>`: Slippage tolerance in basis points (100 = 1%).
- `--dex <auto|uniswap-v2|uniswap-v3|pancake-v2|pancake-v3|jupiter|mock>`: DEX to use, or "auto" for the best quote (default).

### preflight-strategy

Check whether a strategy can run now. Everything that decides whether a strategy's basket can be bought now, in one answer. For people also `ready`.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.
- `--wallet-id <text>`: Only for a strategy with a basket on several chains.

### get-run-status

State and report of a one-time run. A one-time run's status (planned, confirmed, executing, done, expired, superseded), its bounds and plan, and once it executes the report.

- `--run-id <text>` (required): Run id as returned by the list tools.
- `--wait-seconds <number>`: Wait up to this long for the report to be done (0 to 45, default 0).

### preview-convert

Preview converting balances into one asset and sending it. Read-only plan of converting SELECTED free balances of a wallet (or, with strategyId, what closing a strategy would release from its pot) into ONE asset, delivered to a recipient.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--asset <text>` (required): The asset everything is converted into.
- `--to <json>` (required): Where it goes.
- `--inputs <json>` (required)
- `--strategy-id <text>`: Preview what closing this strategy would release from its pot instead of the wallet's free balances.
- `--slippage-bps <number>`: Slippage tolerance in basis points (default 100).
- `--max-impact-bps <number>`: Refuse an input whose price impact is above this (default 500).
- `--max-fee-pct <number>`: Refuse an input whose network fees are above this share of its value (default 2).

### get-capabilities

What this installation can do. Chains enabled here, the venues on each (executable, or quotes only.

### get-market-status

The US market now and the reference prices that cover it. The US equity market right now. For people also `market`.

### get-tradability

Can these tokens be bought and sold back, at which sizes. Quotes each token both ways at each size (stablecoin -\> token, then exactly that amount back).

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): The tokens' chain.
- `--tokens <a,b,…>` (required): Token addresses.
- `--sizes-usd <a,b,…>`: USD sizes to quote, e.g. [0.01, 1, 10, 100, 1000].

### get-liquidity

How liquid these tokens are, in one look. Liquidity profile of up to 60 catalog tokens from the engine's own executable quotes (buy, then sell straight back) at $10, $100, $1,000 and $10,000 and at the token's own buy size.

- `--tokens <json>` (required)
- `--check`: Queue a measurement for tokens not measured lately.

### analyze-basket

Tradability of a basket at an amount. Quotes every token of a basket at its share of an amount (what one batch of that size would buy of it), both ways, as get\_tradability does.

- `--basket-id <text>` (required): Basket id as returned by the list tools.
- `--amount-usd <number>` (required): The batch size in USD.

### get-operation-status

State and result of a background operation. Progress of a background operation (get\_tradability, analyze\_basket) and, once done, its result.

- `--operation-id <text>` (required): Operation id as returned by the list tools.

### compare-asset-representations

Every token of one share, by issuer and chain. Shares only.

- `--query <text>` (required): Ticker or name, e.g. NVDA or Nvidia.

### recommend-asset-placement

Where to buy an asset: issuer and chain. For an asset the owner wants (a stock or ETF ticker such as NVDA or SPY, gold as XAU or gold, a crypto symbol, or one token by chain and address).

- `--query <text>`: Ticker, gold/XAU, or crypto symbol.
- `--kind <crypto|stock|etf|commodity>`: With query.
- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>`: With token.
- `--token <text>`: With chain.
- `--buy-usd <number>` (required): One buy of this asset, USD (its weight times a typical batch).
- `--deposit-chain <ethereum|bsc|solana>`: Where the strategy's money lands.
- `--deposit-coin <USDT|USDC>`: With depositChain.
- `--strategy-id <text>`: The strategy that buys it.
- `--max-fee-pct <number>`: The strategy's fee limit, %.

### browse-assets

Browse assets by kind and theme. What can be bought here, by kind (crypto, stock, etf, commodity) and theme (funds.

- `--kind <crypto|stock|etf|commodity>` (required): crypto, stock, etf or commodity.
- `--theme <text>`: Left out.
- `--buy-usd <number>`: One buy, USD.
- `--limit <number>`: Assets per page.
- `--offset <number>`

### preview-strategy-close

What closing a strategy would do. Before close\_strategy.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.

### check-basket

Check a basket before saving it. Runs exactly the rules create\_basket runs, and saves nothing.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): The basket's own chain.
- `--items <json>` (required)
- `--weights <json>`: Manual weights alone must add up to 10000; with cashBps, capBps or floorBps they are proportions.
- `--amount-usd <number>` (required): One typical batch over the whole basket, USD.
- `--deposit <json>`: Where the money lands.

### preview-cross-chain-route

Compare routes for buying an asset across chains. Compares ways to put an amount of stablecoin into an asset.

- `--source-chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): The chain the money is on.
- `--amount-usd <number>` (required): How much to place, in USD of the chain's stablecoin.
- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>`: With token.
- `--token <text>`: With chain.
- `--underlying <text>`: Instead of chain and token.
- `--wallet-id <text>`: The paying wallet on the source chain.
- `--speed <standard|fast>`: Bridge transfer.

### preview-chain-lanes

Price a basket spread over several chains. For a basket whose tokens live on several chains (its weight per chain, 100% in all).

- `--shares <json>` (required): The basket's weight on each chain, basis points, 10000 in all; each chain once.
- `--deposit-chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Where the deposit lands.
- `--deposit-coin <USDT|USDC>` (required): USDT or USDC.
- `--deposit-usd <number>` (required): The deposit, USD.
- `--max-fee-pct <number>`: Most a lane transfer may cost, % of what it moves.

### list-strategy-lanes

A strategy's lanes and their wallets. For one strategy.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.

### list-lane-transfers

Transfers between chains. Transfers of money between chains, newest first.

- `--strategy-id <text>`: Only this strategy's lane transfers.
- `--kind <manual|lane>`: lane.
- `--open-only`: Only those not finished (not DELIVERED or FAILED).
- `--limit <number>`: Maximum number of rows to return (1-100, default 20).

### get-lane-transfer

One transfer between chains. One transfer between chains in full.

- `--transfer-id <text>` (required): Transfer (list\_lane\_transfers) id as returned by the list tools.

### get-cross-chain-capabilities

What can move between chains. Whether moving money between chains is on (the owner's switch.

### lookup-error-code

Explain an error code. The public error codes (DVF-\<area\>-\<number\>) that executions, transfers and tool errors carry.

- `--code <text>`: A code such as DVF-BUY-001.
- `--text <text>`: An error message, a number from it, or words to search for.
- `--transfer`: Read the text as a transfer between chains (its no-route and quote errors are the bridge's).

### get-error-report

Repeated failures and their fixes. What keeps failing. For people also `problems`.

- `--days <number>`: How far back, 1 to 90 days.
- `--strategy-id <text>`

### get-books-status

Do the books agree, and what is stuck. The engine's last scheduled check of every strategy's books.

### preview-next-split

How the next batch would split. For one strategy.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.
- `--basket <json>`: One of the strategy's baskets as it would be after an edit.

### get-activity-trace

The path of a batch's money. For a batch (or one of its buys, or the transfer after a buy).

- `--id <text>` (required): Batch or execution (list\_executions) id as returned by the list tools.

### list-basket-changes

Edits of a strategy's baskets. Edits of the baskets a strategy buys, newest first.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.
- `--limit <number>`: Maximum number of rows to return (1-100, default 20).

### get-transfer-status

State of a withdrawal of several assets. Withdrawals sent together (from the panel, or one send\_assets) share a group id.

- `--group-id <text>` (required): The group id (Execution.groupId of any of them).

### list-transfer-requests

Transfer requests waiting for the owner. Transfers between the owner's own wallets that an agent asked for.

- `--status <pending|approved|rejected|expired>`

### get-primary-wallet

The owner's primary wallet per chain. The wallet (or address-book address) the owner chose per chain as primary.

### list-wallet-residuals

What a wallet holds that no strategy owns. Per asset of a wallet.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.

### get-coverage

What can really be bought, per chain. The latest coverage benchmark of each enabled chain.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>`: One chain; default every enabled chain with a report.

### inspect-strategy-state

A strategy's money and plans, structured. Per input asset.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.

### replan-strategy

Retire plans of an earlier configuration. After the basket, weights or rules of a strategy changed. It asks nothing, or asks for consent.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.
- `--dry-run`: true.

### get-convert-status

State of a conversion. How a conversion went, per input.

- `--group-id <text>` (required): The groupId execute\_convert returned (not your idempotency key).

### get-owner-answer

Read the owner's answer. The answer to a question this key asked with ask\_owner.

- `--question-id <text>` (required): The id ask\_owner returned.
- `--wait-seconds <number>`: Wait up to this long for the answer (0 to 45, default 0).

### get-portfolio-history

Portfolio over time, and what made the result. How the portfolio did over a period and because of what, by the panel's Portfolio page. For people also `history`.

- `--mode <live|paper>`: live.
- `--period <7d|30d|90d|365d|all>`: Longer than the history.
- `--strategy-id <text>`: One strategy only (list\_strategies); "none".
- `--group-by <asset|strategy|kind|chain>`
- `--points <number>`: Days in series.

### get-portfolio

Portfolio: holdings, cost and performance. Everything the owner holds in one answer. For people also `portfolio`.

- `--chain <text>`: Only this chain (list\_chains).
- `--include-paper`: True (default).

### get-strategy-funding

Wallet money a strategy could use. Money already on a strategy's wallet that no pot, open trade or gas reserve holds.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.

### check

Does anything need attention. One look for cron and agents.

- `--ignore <a,b,…>`: Leave these out, for a state that is meant to be.

### export-setup

Write the baskets and strategies as a file. Every basket and every open strategy as one JSON document to read, edit, keep in version control and apply again with plan and apply.

### plan

What a setup file would change. Compares a setup file (export-setup) with the engine and says what apply would change, step by step.

- `--setup <json>` (required): The setup.

### api

Any request to the engine's API. Any request to the engine's API. It asks nothing, or asks for consent, because it moves money or lets it move.

- `--method <GET|POST|PUT|PATCH|DELETE>`: HTTP method.
- `--path <text>` (required): Address, with its query.
- `--body <json>`: JSON body.

## With a `control` key

They stop and resume buying.

### set-strategy-enabled

Enable or disable a strategy. Turn one strategy on or off. It asks nothing, or asks for consent. For people also `on`, `off`.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.
- `--enabled` (required): true to enable, false to disable.

### emergency-stop

Emergency stop (kill switch on). Switch the kill switch ON. It asks nothing. For people also `stop`.

- `--reason <text>` (required): Why trading is being stopped (logged in the event log).

### ask-owner

Ask the owner in Telegram. Send the owner one question with 2 to 4 answer buttons through their diversify Telegram bot, for when they are not in this conversation. It asks nothing.

- `--question <text>` (required): The question, up to 500 characters.
- `--options <a,b,…>` (required): The answers to choose from, up to 40 characters each, for example ["Yes, enable it", "No"].
- `--expires-in-min <number>`: Minutes the question stays open (5 to 1440, default 60).

## With an `admin` key

They set up baskets and strategies and start buys.

### request-wallet-transfer

Ask the owner to move free funds between their wallets. Asks for a transfer of free balances (list\_wallet\_residuals. It asks nothing.

- `--from-wallet-id <text>` (required): Source wallet id as returned by the list tools.
- `--to-wallet-id <text>` (required): Destination wallet (the owner's own, same chain) id as returned by the list tools.
- `--assets <json>` (required)
- `--note <text>`: Why, shown to the owner.

### start-coverage-benchmark

Measure a chain's coverage (background). Counts a chain's whole catalog per issuer and quotes a seeded random sample both ways at each size (default 60 tokens at $1, $10, $100). It asks nothing.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required)
- `--sample <number>`: Tokens to quote (default 60).
- `--sizes-usd <a,b,…>`
- `--seed <number>`

### create-basket

Create a basket. Create a basket. It asks nothing. For people also `new-basket`.

- `--name <text>` (required): Basket name, up to 60 characters.
- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): The basket's own chain.
- `--description <text>`: Short description (up to 300 characters).
- `--sector <text>`: Sector or theme label for grouping, e.g. "AI", "Blue chips", "US tech stocks".
- `--items <json>` (required): 1-60 tokens.

### update-basket

Update a basket. Change a basket. It asks for consent. For people also `edit-basket`.

- `--basket-id <text>` (required): Basket id as returned by the list tools.
- `--name <text>`: Basket name, up to 60 characters.
- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>`: The basket's own chain.
- `--description <text>`: Short description (up to 300 characters).
- `--sector <text>`: Sector or theme label for grouping, e.g. "AI", "Blue chips", "US tech stocks".
- `--items <json>`: 1-60 tokens.

### delete-basket

Delete a basket. Delete a basket. It asks for consent.

- `--basket-id <text>` (required): Basket id as returned by the list tools.

### create-strategy

Create a strategy (always disabled). Create an auto-buy strategy. It asks nothing. For people also `new-strategy`.

- `--lane-wallets <json>`: Which free wallet to use on a chain the strategy has none on yet.
- `--name <text>` (required): Strategy name, up to 80 characters.
- `--wallet-id <text>`: Deposit wallet the strategy runs on.
- `--trigger-assets <a,b,…>`: What pays for the buys.
- `--percent-bps <number>` (required): Share of each deposit put into the pot, in basis points (2500 = 25%, 10000 = 100%).
- `--allocation <json>` (required): What to buy.
- `--rebalance <weights|drift>`: Older form of catchUpBps, still accepted.
- `--catch-up-bps <number>`: Catch-up speed, basis points of each batch (0-10000) that go to the tokens furthest below their target weight; the rest is split by the weights.
- `--max-assets-per-buy <number|auto|all>`: At most this many different tokens per batch (1-60, default 1), "auto".
- `--execution-mode <instant|adaptive|economy>`: How eagerly the strategy spends.
- `--schedule <json>`: When the pot is spent (never how much of it, nor at what price).
- `--min-batch-usd <number>`: Do not spend the pot until it holds at least this many USD (null = no minimum).
- `--max-fee-pct <number>`: No buy is planned whose network fee (the swap, plus an approval when it pays with a token) is above this percent of it (0.1-50, default 2).
- `--retry-minutes <number>`: How long a buy the market refused (the price moved, a venue failed) is tried again before its money returns to the pot, minutes (5-360, default 30).
- `--gas-wait-hours <number>`: How long a batch that is due on its schedule may wait for a cheaper network fee on a chain with costly gas (Ethereum), whole hours 0-12, default 0 (never waits…
- `--fee-policy <individual|portfolio|hybrid>`: What maxFeePct is held to.
- `--max-leg-fee-pct <number>`: With feePolicy portfolio or hybrid.
- `--fee-level <economy|standard|fast>`: Network fee level.
- `--min-deposit-usd <number>`: Ignore deposits below this many USD (dust and spam).
- `--min-trade-usd <number>`: Smallest single swap in USD.
- `--max-trade-usd <number>`: Largest single swap in USD.
- `--daily-cap-usd <number>`: Most this strategy may spend per UTC day in USD.
- `--slippage-bps <number>`: Slippage tolerance in basis points (default 100 = 1%).
- `--max-price-impact-bps <number>`: Skip a swap whose price impact exceeds this many basis points (default 300 = 3%).
- `--min-liquidity-usd <number>`: Skip tokens whose pool liquidity is below this many USD.
- `--unavailable-funds <keep|redistribute>`: The share of a token that can't be bought right now.
- `--on-close <ask|return_primary|keep>`: What closing the strategy proposes for the money left in its pot.
- `--stock-rules <json>`: {"maxPremiumPct":number|null,"tradingHours":"market\_hours"|"any","closedMarket":"wait"|"last\_close","maxLastClosePremiumPct":number|null}.
- `--pricing-policy <STRICT_MARKET_HOURS|EXTENDED_HOURS|ADAPTIVE|TWENTY_FOUR_SEVEN_VERIFIED|ANY_TIME_DEX>`: When and against which price tokenized stocks are bought; crypto legs are unaffected.
- `--dex <auto|uniswap-v2|uniswap-v3|pancake-v2|pancake-v3|jupiter|mock>`: "auto" (default, best quote across the chain's DEXes) or one DEX id.
- `--destination <json>`: {"mode":"hold"} keeps bought tokens in the wallet (default, the only value an agent key may create with).
- `--deposit-chains <a,b,…>`: Chains the strategy also takes USDT and USDC on, besides those its baskets buy on.

### update-strategy

Update a strategy. Change a strategy's configuration. It asks for consent. For people also `edit-strategy`.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.
- `--lane-wallets <json>`: Which free wallet to use on a chain the strategy has none on yet.
- `--name <text>`: Strategy name, up to 80 characters.
- `--wallet-id <text>`: Deposit wallet the strategy runs on.
- `--trigger-assets <a,b,…>`: What pays for the buys.
- `--percent-bps <number>`: Share of each deposit put into the pot, in basis points (2500 = 25%, 10000 = 100%).
- `--allocation <json>`: What to buy.
- `--rebalance <weights|drift>`: Older form of catchUpBps, still accepted.
- `--catch-up-bps <number>`: Catch-up speed, basis points of each batch (0-10000) that go to the tokens furthest below their target weight; the rest is split by the weights.
- `--max-assets-per-buy <number|auto|all>`: At most this many different tokens per batch (1-60, default 1), "auto".
- `--execution-mode <instant|adaptive|economy>`: How eagerly the strategy spends.
- `--schedule <json>`: When the pot is spent (never how much of it, nor at what price).
- `--min-batch-usd <number>`: Do not spend the pot until it holds at least this many USD (null = no minimum).
- `--max-fee-pct <number>`: No buy is planned whose network fee (the swap, plus an approval when it pays with a token) is above this percent of it (0.1-50, default 2).
- `--retry-minutes <number>`: How long a buy the market refused (the price moved, a venue failed) is tried again before its money returns to the pot, minutes (5-360, default 30).
- `--gas-wait-hours <number>`: How long a batch that is due on its schedule may wait for a cheaper network fee on a chain with costly gas (Ethereum), whole hours 0-12, default 0 (never waits…
- `--fee-policy <individual|portfolio|hybrid>`: What maxFeePct is held to.
- `--max-leg-fee-pct <number>`: With feePolicy portfolio or hybrid.
- `--fee-level <economy|standard|fast>`: Network fee level.
- `--min-deposit-usd <number>`: Ignore deposits below this many USD (dust and spam).
- `--min-trade-usd <number>`: Smallest single swap in USD.
- `--max-trade-usd <number>`: Largest single swap in USD.
- `--daily-cap-usd <number>`: Most this strategy may spend per UTC day in USD.
- `--slippage-bps <number>`: Slippage tolerance in basis points (default 100 = 1%).
- `--max-price-impact-bps <number>`: Skip a swap whose price impact exceeds this many basis points (default 300 = 3%).
- `--min-liquidity-usd <number>`: Skip tokens whose pool liquidity is below this many USD.
- `--unavailable-funds <keep|redistribute>`: The share of a token that can't be bought right now.
- `--on-close <ask|return_primary|keep>`: What closing the strategy proposes for the money left in its pot.
- `--stock-rules <json>`: {"maxPremiumPct":number|null,"tradingHours":"market\_hours"|"any","closedMarket":"wait"|"last\_close","maxLastClosePremiumPct":number|null}.
- `--pricing-policy <STRICT_MARKET_HOURS|EXTENDED_HOURS|ADAPTIVE|TWENTY_FOUR_SEVEN_VERIFIED|ANY_TIME_DEX>`: When and against which price tokenized stocks are bought; crypto legs are unaffected.
- `--dex <auto|uniswap-v2|uniswap-v3|pancake-v2|pancake-v3|jupiter|mock>`: "auto" (default, best quote across the chain's DEXes) or one DEX id.
- `--destination <json>`: {"mode":"hold"} keeps bought tokens in the wallet (default, the only value an agent key may create with).
- `--deposit-chains <a,b,…>`: Chains the strategy also takes USDT and USDC on, besides those its baskets buy on.

### delete-strategy

Delete a strategy. Delete a strategy. It asks for consent.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.

### run-strategy-now

Spend a strategy's pot now. Spend the strategy's pot immediately, ignoring its schedule, minimum batch and fee guard. It asks for consent, because it moves money or lets it move. For people also `run`.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.

### import-token

Import a token into the catalog. Add a token by address to the catalog (reads its metadata on-chain, fetches market data, runs the risk checks) and return it. It asks nothing.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Chain key, e.g. ethereum, bsc, solana.
- `--address <text>` (required): Token contract or mint address.

### set-token-favorite

Mark a token as favorite. Set or clear the favorite flag of a catalog token (a bookmark in the admin panel; it has no trading effect). It asks nothing.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Chain key, e.g. ethereum, bsc, solana.
- `--address <text>` (required): Token contract or mint address.
- `--favorite` (required): true to mark, false to clear.

### update-settings

Update engine settings. Change global limits and engine options. It asks for consent. For people also `settings`.

- `--global-max-trade-usd <number>`: Cap for any single trade in USD across all strategies; null removes the cap.
- `--global-daily-cap-usd <number>`: Cap for all trades per UTC day in USD; null removes the cap.
- `--gas-reserve <json>`: Native coin kept untouched for fees, per chain, in base units and above 0, e.g. {"ethereum":"5000000000000000"}.
- `--confirmations <json>`: Confirmations to wait per chain.
- `--max-deposit-age-sec <number>`: Deposits older than this many seconds when first seen are recorded but not traded (min 60).
- `--market-data <json>`: Which public market-data sources are used (only token addresses are sent).
- `--gas-top-up <json>`: Swap part of a token batch to the native coin when the wallet runs low on gas.
- `--default-pricing-policy <STRICT_MARKET_HOURS|EXTENDED_HOURS|ADAPTIVE|TWENTY_FOUR_SEVEN_VERIFIED|ANY_TIME_DEX>`: The pricing policy a new strategy starts on when it names none (see create\_strategy pricingPolicy).

### derive-wallet

Derive a new wallet. Create the next wallet from the owner's recovery phrase for a chain (EVM or Solana), usually the address of a new strategy. It asks nothing.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Chain the wallet is for.
- `--label <text>` (required): Name shown in the admin panel.
- `--role <deposit|vault>`: "deposit" (default; strategies run on these) or "vault".

### simulate-deposit

Simulate a deposit (test funds). Record a fake incoming deposit on a wallet to exercise its enabled strategies. It asks for consent.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--asset <text>` (required): Deposited asset.
- `--amount <text>`: Amount in human units, e.g. "0.25".
- `--amount-base-units <text>`: Exact amount as an integer in base units (wei, lamports, token units).

### fund-strategy

Put wallet money into a strategy's pot. Adds money already on the strategy's wallet (get\_strategy\_funding) to its pot, and with runNow buys with the pot at once. It asks for consent, because it moves money or lets it move.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.
- `--asset <text>` (required): What to add.
- `--amount <text>` (required): Base units of the asset (or whole tokens with unit "token"), or "max" for all of it free on the wallet.
- `--unit <base|token>`: How amount is written.
- `--run-now`: true.

### manage-execution

Retry, cancel or release a buy. Acts on one execution (list\_executions). It asks for consent, or asks for consent, because it moves money or lets it move. For people also `retry`.

- `--execution-id <text>` (required): Execution id as returned by the list tools.
- `--action <retry|cancel|release>` (required)

### prepare-run

Plan a one-time run. Plans one batch of a strategy's basket from money already free on its wallet, without switching the strategy on. It asks nothing.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.
- `--asset <text>` (required): What pays.
- `--amount <text>` (required): Base units of the asset (or whole tokens with unit "token"), or "max" for all of it free on the wallet.
- `--unit <base|token>`: How amount is written.
- `--wallet-id <text>`: Only for a strategy with a basket on several chains.

### confirm-run

Confirm a one-time run. Records the human's approval of exactly one planned run (its planHash), once. It asks for consent, because it moves money or lets it move.

- `--run-id <text>` (required): Run id as returned by the list tools.
- `--plan-hash <text>` (required): The planHash prepare\_run returned for the plan the human approved.
- `--acknowledge-live`: true when the plan's mode is LIVE and the human knows real funds move.

### execute-run

Execute a confirmed one-time run. Starts a confirmed run. It asks for consent, because it moves money or lets it move.

- `--run-id <text>` (required): Run id as returned by the list tools.

### close-strategy

Close a strategy (irreversible). Closes a strategy for good. It asks for consent.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.
- `--transfer-to-strategy-id <text>`: Move the pot to this open strategy on the same wallet.
- `--confirm <text>` (required): Exactly "CLOSE STRATEGY", after the human approved.

### archive-strategy

Archive a strategy that holds nothing. Archives a strategy that is off, has an empty pot and nothing in flight (otherwise use close\_strategy). It asks for consent.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.

## With a `full` key

They send money out or trade it, within what the key allows.

### preview-send

Preview sending an asset. First step of a send.

- `--wallet-id <text>` (required): Source wallet id as returned by the list tools.
- `--asset <text>` (required): What to send.
- `--amount <text>`: Human units, e.g. "0.25", or "max" for everything free.
- `--amount-base-units <text>`: Exact amount as an integer in base units (wei, lamports, token units).
- `--to <json>` (required): Who gets it.

### send-assets

Send an asset, as previewed. Second step of a send. It asks for consent, because it moves money or lets it move.

- `--confirmation <json>` (required): The confirmation of preview\_send, unchanged.
- `--idempotency-key <text>` (required): Your own id for this one send (8-100 characters).
- `--acknowledge-live`: Required as true when the preview's mode is live.

### execute-convert

Convert balances into one asset, as previewed. Executes exactly the plan preview\_convert returned. It asks for consent, because it moves money or lets it move.

- `--confirmation <json>` (required): The confirmation of preview\_convert, unchanged.
- `--idempotency-key <text>` (required): Your own id for this one send (8-100 characters).
- `--acknowledge-live`: Required as true when the preview's mode is live.

## Signed in as the owner

`diversify login` in the panel; no key gets these.

### get-vault

Vault: open or locked, phrase, wallets. Vault.

### unlock-vault

Unlock the vault. Unlock the vault. It asks nothing. For people also `unlock`.

- `--password <-|@file>` (secret): The master password.

### lock-vault

Lock the vault. Lock the vault. It asks for consent. For people also `lock`.

### create-vault

Create the vault with a master password. Create the vault with a master password. It asks for consent.

- `--password <-|@file>` (secret): The new master password, 12 characters or more.

### change-master-password

Change the master password. Change the master password. It asks for consent.

- `--current <-|@file>` (secret): The master password.
- `--next <-|@file>` (secret): The new master password, 12 characters or more.

### create-seed-phrase

Create the recovery phrase. Create the recovery phrase. It asks for consent.

- `--words <number>`: 12 or 24 words.

### import-seed-phrase

Import a recovery phrase. Import a recovery phrase. It asks for consent.

- `--mnemonic <-|@file>` (secret): The phrase, words separated by spaces.

### confirm-seed-backup

Confirm the phrase is written down. Confirm the phrase is written down. It asks for consent.

### reveal-seed-phrase

Show the recovery phrase. Show the recovery phrase. It asks for consent.

- `--password <-|@file>` (secret): The master password.

### backup-vault

Encrypted backup of the vault. Encrypted backup of the vault, useless without the master password. It asks nothing.

- `--password <-|@file>` (secret): The master password.

### restore-vault

Restore the vault from a backup. Restore the vault from a backup. It asks for consent.

- `--backup <json>` (required): The backup file.
- `--password <-|@file>` (secret): The backup's master password.

### list-passkeys

Passkeys that open the vault. Passkeys that open the vault.

### delete-passkey

Remove a passkey. Remove a passkey. It asks for consent.

- `--id <text>` (required): Passkey id as returned by the list tools.

### withdraw

Send from a wallet to an address. Send from a wallet to an address. It asks for consent, because it moves money or lets it move. For people also `send`.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--asset <text>` (required): What to send.
- `--amount <text>`: Amount in human units, e.g. "0.25".
- `--amount-base-units <text>`: Exact amount as an integer in base units (wei, lamports, token units).
- `--to <text>` (required): The recipient's address.
- `--new-address`: The recipient is not in the address book yet.
- `--save-as <text>`: With newAddress.
- `--spend-committed`: Take money credited to strategies too, when the free balance is not enough.
- `--idempotency-key <text>`: Repeating the call with the same key returns the first result instead of doing it twice.
- `--password <-|@file>` (secret)

### withdraw-many

Send several assets from a wallet at once. Send several assets from a wallet to one address, together. It asks for consent, because it moves money or lets it move.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--assets <a,b,…>` (required): What to send, one each.
- `--to <text>` (required): The recipient's address.
- `--new-address`: The recipient is not in the address book yet.
- `--save-as <text>`: With newAddress.
- `--spend-committed`: Take money credited to strategies too, when the free balance is not enough.
- `--idempotency-key <text>`: Repeating the call with the same key returns the first result instead of doing it twice.
- `--password <-|@file>` (secret)

### estimate-withdraw-many

Fee, time and refusals of a send of several assets. Fee, time and refusals of a send of several assets. It asks nothing.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--assets <a,b,…>` (required): What to send, one each.
- `--to <text>` (required): The recipient's address.

### estimate-withdrawal

Most a wallet can send, and the fee. Most a wallet can send, and the fee.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--asset <text>` (required): What to send.
- `--to <text>`: The recipient.

### trade

Buy or swap now from a wallet. Buy or swap now from a wallet's free balance. It asks for consent, because it moves money or lets it move. For people also `swap`.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--asset-in <text>` (required): What to pay with.
- `--asset-out <text>` (required): What to buy.
- `--amount <text>`: Amount in human units, e.g. "0.25".
- `--amount-base-units <text>`: Exact amount as an integer in base units (wei, lamports, token units).
- `--slippage-bps <number>`: Most the price may move, in hundredths of a percent.
- `--dex <auto|uniswap-v2|uniswap-v3|pancake-v2|pancake-v3|jupiter|mock>`: Venue; auto takes the best quote.
- `--to <text>`: Pay the bought asset to this address of the address book instead of keeping it.
- `--delivery <direct_or_defer|direct_or_forward>`: With to.

### create-wallet

New wallet with a key of its own. New wallet with a random key that the recovery phrase does not cover. It asks for consent.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Network.
- `--label <text>` (required): The wallet's name.
- `--role <deposit|vault>`: Deposit wallet or vault.

### import-wallet

Import a private key. Import a private key. It asks for consent.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Network.
- `--label <text>` (required): The wallet's name.
- `--role <deposit|vault>`: Deposit wallet or vault.
- `--private-key <-|@file>` (secret): EVM.

### watch-wallet

Watch an address without its key. Watch an address without its key. It asks for consent.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Network.
- `--label <text>` (required): The wallet's name.
- `--role <deposit|vault>`: Deposit wallet or vault.
- `--address <text>` (required): Token contract or mint address.

### update-wallet

Rename a wallet, switch it on or off. Rename a wallet, switch it on or off. It asks for consent.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--label <text>`
- `--enabled`: Whether the engine uses it.

### delete-wallet

Delete a wallet. Delete a wallet. It asks for consent.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--transactions-checked`: You checked the transactions a refusal listed, on an explorer.

### reveal-private-key

Show a wallet's private key. Show a wallet's private key. It asks for consent.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--password <-|@file>` (secret): The master password.

### close-token-accounts

Close empty Solana token accounts. Close empty Solana token accounts and get their rent back. It asks for consent, because it moves money or lets it move.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--accounts <a,b,…>`: Which ones; every empty one when left out.
- `--idempotency-key <text>`: Repeating the call with the same key returns the first result instead of doing it twice.

### set-primary-wallet

Set a network's primary wallet. Set a network's primary wallet. It asks for consent.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Network.
- `--wallet-id <text>`
- `--address <text>`: An address of the address book.

### clear-primary-wallet

Clear a network's primary wallet. Clear a network's primary wallet. It asks for consent.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Network.

### add-address

Add an address to the address book. Add an address to the address book. It asks for consent.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Network.
- `--address <text>` (required): The address.
- `--label <text>` (required): Its name.
- `--password <-|@file>` (secret): The master password.

### set-address-icon

Set a saved address's icon. Set a saved address's icon. It asks nothing.

- `--id <text>` (required): Address book entry id as returned by the list tools.
- `--icon <json>` (required): The icon, or null to remove it.

### delete-address

Remove an address from the address book. Remove an address from the address book. It asks for consent.

- `--id <text>` (required): Address book entry id as returned by the list tools.

### approve-transfer

Approve a transfer an agent asked for. Approve a transfer an agent asked for. It asks for consent, because it moves money or lets it move.

- `--id <text>` (required): Transfer request id as returned by the list tools.

### reject-transfer

Turn down a transfer an agent asked for. Turn down a transfer an agent asked for. It asks nothing.

- `--id <text>` (required): Transfer request id as returned by the list tools.

### set-trading-mode

Switch between test and real trading. Switch between test (paper) and real (live) trading. It asks nothing, or asks for consent, because it moves money or lets it move. For people also `live`, `paper`.

- `--mode <paper|live>` (required): paper.
- `--confirm-phrase <text>`: For live.

### resume-trading

Turn the emergency stop off. Turn the emergency stop off. It asks for consent, because it moves money or lets it move. For people also `resume`.

### release-held-buys

Release every held buy. Release every held buy. It asks for consent, because it moves money or lets it move.

### cancel-held-buys

Cancel every held buy. Cancel every held buy. It asks for consent.

### apply-pricing-policy

One stock pricing policy for many strategies. One stock pricing policy for many strategies. It asks nothing, or asks for consent.

- `--policy <STRICT_MARKET_HOURS|EXTENDED_HOURS|ADAPTIVE|TWENTY_FOUR_SEVEN_VERIFIED|ANY_TIME_DEX>` (required)
- `--strategy-ids <a,b,…>`
- `--dry-run`: true only shows what would change.

### set-lane-transfers

Let a strategy move money between its networks. Let a strategy move money between its networks. It asks nothing, or asks for consent, because it moves money or lets it move.

- `--strategy-id <text>` (required): Strategy id as returned by the list tools.
- `--on` (required): On or off.

### update-cross-chain

Moving money between networks: switch and limits. Moving money between networks. It asks nothing, or asks for consent, because it moves money or lets it move.

- `--enabled`
- `--max-bridge-fee-pct <number>`
- `--min-gain-pct <number>`
- `--auto-lanes`
- `--max-in-transit-usd <number>`
- `--daily-transfer-usd <number>`

### set-rent-reclaim

Reclaim Solana account deposits automatically: on or off. Let the engine close the wallets' empty Solana token accounts by itself; their rent returns to the same wallet. It asks nothing, or asks for consent, because it moves money or lets it move.

- `--enabled` (required): On or off.

### set-history-on-remove

History of what you remove: keep or erase. Whether the purchases of a wallet, strategy or basket stay in the statistics when you remove it (keep, the default) or are erased for good. It asks nothing, or asks for consent.

- `--on-remove <keep|erase>` (required)

### create-bridge

Plan a transfer of USDC to another network. Plan a transfer of USDC between two of your wallets on different networks. It asks nothing.

- `--source-wallet-id <text>` (required)
- `--dest-wallet-id <text>` (required)
- `--amount <text>`: Amount in human units, e.g. "0.25".
- `--speed <standard|fast>`
- `--buy <json>`
- `--amount-base-units <text>`: Exact amount as an integer in base units (wei, lamports, token units).

### approve-bridge

Approve a transfer between networks. Approve a transfer between networks, exactly as planned. It asks for consent, because it moves money or lets it move.

- `--id <text>` (required): Transfer id as returned by the list tools.
- `--plan-hash <text>` (required): The hash of the plan you saw.

### cancel-bridge

Cancel a transfer between networks. Cancel a transfer between networks. It asks for consent.

- `--id <text>` (required): Transfer id as returned by the list tools.

### resume-bridge

Continue a stopped transfer. Continue a stopped transfer. It asks for consent, because it moves money or lets it move.

- `--id <text>` (required): Transfer id as returned by the list tools.

### requote-bridge

Buy again after a transfer, or keep the USDC. Buy again after a transfer, or keep the USDC. It asks for consent, because it moves money or lets it move.

- `--id <text>` (required): Transfer id as returned by the list tools.
- `--keep`
- `--max-price-impact-bps <number>`
- `--slippage-bps <number>`

### resolve-bridge

Say how a stuck transfer ended. Say how a stuck transfer ended, after checking it on an explorer. It asks for consent, because it moves money or lets it move.

- `--id <text>` (required): Transfer id as returned by the list tools.
- `--outcome <arrived|refunded|lost|not_sent>` (required)
- `--amount <text>`: Amount in human units, e.g. "0.25".
- `--tx-hash <text>`
- `--amount-base-units <text>`: Exact amount as an integer in base units (wei, lamports, token units).

### repair-books

Repair the books as the dry run planned. Repair the books. It asks for consent, because it moves money or lets it move.

- `--execution-ids <a,b,…>` (required)
- `--expired-verified <a,b,…>`
- `--sent-verified <a,b,…>`
- `--confirm <RETURN TO POT>` (required)

### dismiss-scan-gap

Stop reporting an unread range of blocks. Stop reporting an unread range of blocks. It asks for consent.

- `--id <text>` (required): Scan gap id as returned by the list tools.

### list-api-keys

API keys. API keys. For people also `keys`.

### create-api-key

Create an API key. Create an API key, with bounds of its own if you give any. It asks for consent. For people also `new-key`.

- `--name <text>` (required): What it is for.
- `--scope <read|control|admin|full>` (required): What it may do.
- `--strategies <a,b,…>`: Ids of the only strategies it may change, fund or run; one it creates joins them.
- `--daily-buy-usd <number>`: Its own limit for buying, USD in any 24 hours, under the one all keys share.
- `--daily-send-usd <number>`: Its own limit for sends, USD in any 24 hours.
- `--expires-at <text>`: When it ends, as 2027-03-01T00:00:00Z.
- `--password <-|@file>` (secret)

### set-key-bounds

Bounds of one API key. Change what one API key is held to. It asks for consent.

- `--id <text>` (required): API key id as returned by the list tools.
- `--strategies <a,b,…>`: Ids of the only strategies it may change, fund or run; one it creates joins them.
- `--daily-buy-usd <number>`: Its own limit for buying, USD in any 24 hours, under the one all keys share.
- `--daily-send-usd <number>`: Its own limit for sends, USD in any 24 hours.
- `--expires-at <text>`: When it ends, as 2027-03-01T00:00:00Z.
- `--password <-|@file>` (secret)

### revoke-api-key

Revoke an API key. Revoke an API key. It asks for consent.

- `--id <text>` (required): API key id as returned by the list tools.

### set-key-send-limit

Daily limit for what keys may send. Daily limit for what keys may send. It asks for consent.

- `--daily-usd <number>` (required): USD in any 24 hours, all keys together; 0 stops them.
- `--password <-|@file>` (secret)

### set-key-buy-limit

Daily limit for what keys may buy. Daily limit for what keys may buy. It asks for consent.

- `--daily-usd <number>` (required): USD in any 24 hours, all keys together; 0 stops them.
- `--password <-|@file>` (secret)

### list-sign-in-wallets

Wallets that can sign in. Wallets that can sign in.

### request-sign-in-wallet

Add a sign-in wallet: the text to sign. Add a sign-in wallet, step 1. It asks nothing.

- `--kind <evm|solana>` (required): Its network.
- `--address <text>` (required): Its address.
- `--password <-|@file>` (secret)

### add-sign-in-wallet

Add a sign-in wallet: its signature. Add a sign-in wallet. It asks for consent.

- `--kind <evm|solana>` (required): Its network.
- `--address <text>` (required): Its address.
- `--message <text>` (required): The text from step 1, unchanged and with its line breaks.
- `--signature <text>` (required): The wallet's signature of it.

### remove-sign-in-wallet

Remove a sign-in wallet. Remove a sign-in wallet. It asks for consent.

- `--kind <evm|solana>` (required): Its network.
- `--address <text>` (required): Its address.
- `--password <-|@file>` (secret)

### list-sessions

Signed-in browsers and terminals. Signed-in browsers and terminals. For people also `sessions`.

### end-session

Sign out a browser or terminal. Sign out a browser or terminal. It asks for consent.

- `--id <text>` (required): Session id as returned by the list tools.
- `--password <-|@file>` (secret)

### end-other-sessions

Sign out everywhere but here. Sign out everywhere but here. It asks for consent.

- `--password <-|@file>` (secret)

### get-telegram

Telegram bot: state and reports. Telegram bot.

### connect-telegram

Connect a Telegram bot. Connect a Telegram bot. It asks for consent.

- `--bot-token <-|@file>` (secret): The bot's token from @BotFather.
- `--owner-username <text>` (required): Your Telegram username.
- `--notifications <json>`: Which reports to send.
- `--password <-|@file>` (secret): The master password.

### update-telegram

Change the Telegram reports. Change the Telegram reports. It asks for consent.

- `--owner-username <text>`: Your Telegram username.
- `--notifications <json>`: Which reports to send.

### rebind-telegram

Bind the bot to another chat. Bind the bot to another chat. It asks for consent.

- `--password <-|@file>` (secret): The master password.

### test-telegram

Send a test message to Telegram. Send a test message to Telegram. It asks nothing.

### disconnect-telegram

Disconnect the Telegram bot. Disconnect the Telegram bot. It asks for consent.

### get-telegram-profile

The Telegram bot's name and texts. The Telegram bot's name and texts.

### set-telegram-profile

Change the Telegram bot's name and texts. Change the Telegram bot's name and texts. It asks for consent.

- `--name <text>` (required): The bot's name.
- `--about <text>` (required): Its About line.
- `--description <text>` (required): Shown in an empty chat.

### set-telegram-picture

Give the Telegram bot a mascot picture. Give the Telegram bot a mascot picture. It asks for consent.

- `--avatar <calm|hello|happy|send|look|sleep>` (required): Which mascot.
- `--background <dark|light>` (required): The ground it stands on.

### remove-telegram-picture

Remove the Telegram bot's picture. Remove the Telegram bot's picture. It asks for consent.

### list-providers

Services and their keys (masked). Services and their keys (masked).

### set-provider-key

Set a service's key. Set a service's key. It asks for consent.

- `--id <text>` (required): Service id as returned by the list tools.
- `--value <-|@file>` (secret): The service's key.

### remove-provider-key

Remove a service's key. Remove a service's key. It asks for consent.

- `--id <text>` (required): Service id as returned by the list tools.

### test-provider

Test a service. Test a service. It asks nothing.

- `--id <text>` (required): Service id as returned by the list tools.
- `--value <-|@file>` (secret)

### update-sources

RPC nodes, explorers and checkers. RPC nodes, explorers and checkers. It asks for consent.

- `--explorers <json>`
- `--checkers <json>`
- `--ai-assistant <json>`
- `--rpc <json>`

### test-rpc

Test an RPC node. Test an RPC node. It asks nothing.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet>` (required)
- `--url <-|@file>` (secret): The node's address; it may hold a key.

### get-watchlist

Watched tokens. Watched tokens.

### watch-token

Watch a token. Watch a token. It asks nothing.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Network.
- `--address <text>` (required): Token contract or mint address.

### unwatch-token

Stop watching a token. Stop watching a token. It asks nothing.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Network.
- `--address <text>` (required): Token contract or mint address.

### tag-token

Set a token's tags. Set a token's tags. It asks nothing.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required): Network.
- `--address <text>` (required): Token contract or mint address.
- `--tags <a,b,…>`: Its tags.
- `--favorite`: Favorite or not.

### sync-tokens

Read the token lists again. Read the token lists again. It asks nothing.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>`

### get-vault-contract

A non-custodial vault's state. A non-custodial vault's state.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.

### prepare-vault-contract

Prepare a non-custodial vault. Prepare a non-custodial vault. It asks for consent.

- `--chain <ethereum|bsc|solana|sepolia|bsc-testnet|solana-devnet|mock>` (required)
- `--owner <text>` (required)
- `--label <text>` (required)
- `--max-trade-usd <number>`
- `--max-day-usd <number>`
- `--max-slippage-bps <number>`

### vault-contract-transaction

A vault transaction for you to sign. A vault transaction for your own wallet to sign. It asks nothing.

- `--wallet-id <text>` (required): Wallet id as returned by the list tools.
- `--action <json>` (required): E.g.
