# Architecture

## Goals, in priority order
1. Never lose or double-spend funds: correctness over speed.
2. Keys never leave the process unencrypted, and never leave the machine.
3. Survive restarts at any instruction without manual repair.
4. React to deposits within seconds; stay cheap on RPC usage.

## Components

```mermaid
flowchart LR
    web["apps/web<br>React panel"]
    mcp["apps/mcp<br>MCP server (stdio, HTTP)"]
    shared["packages/shared<br>zod contracts"]
    subgraph server["apps/server"]
        api["api<br>Fastify, sign-in, API keys"]
        engine["engine<br>monitor, planner, scheduler,<br>executor, prices, delivery"]
        vault["vault<br>scrypt + AES-256-GCM"]
        chains["chains<br>evm, solana, mock"]
        tokens["tokens<br>catalog, lists, market data"]
        db[("db<br>SQLite (node:sqlite, WAL)")]
        notify["notify<br>Telegram bot"]
    end
    rpc["EVM and Solana RPC"]
    jup["Jupiter API"]
    dexs["DexScreener"]
    cg["CoinGecko"]
    tg["Telegram Bot API"]
    web -- "HTTP, session cookie" --> api
    mcp -- "HTTP, API key" --> api
    web -.-> shared
    mcp -.-> shared
    api -.-> shared
    api --> engine
    api --> vault
    api --> db
    engine --> chains
    engine --> tokens
    engine --> vault
    engine --> db
    notify --> engine
    notify --> db
    notify --> tg
    tokens --> chains
    tokens --> dexs
    tokens --> cg
    tokens --> jup
    chains --> rpc
    chains --> jup
```

`packages/shared` holds every API contract as a zod schema; the server validates with them, the panel and
the MCP server type against them. The panel signs in with a wallet and holds a session cookie; the MCP server holds
only an API key and reaches nothing but the HTTP API.

Outbound calls besides the chains' RPC endpoints: the Jupiter API (Solana quotes, swap transactions and token
search), DexScreener (market data for the token catalog), CoinGecko (market-cap ranking, token lists and asset prices), DefiLlama
(prices of tokens without a DEX pair), KyberSwap and the Uniswap Trading API (quotes on Ethereum and BNB Chain, the latter only with
a key), Relay and Circle (transfers between a strategy's own chains), Pyth (share prices, only with a key), the Nasdaq Trader directory (which tickers are
funds), SEC EDGAR (companies' share counts, only with `DIVERSIFY_SEC_CONTACT`), the Telegram
Bot API (only once the bot is set up), the Uniswap, PancakeSwap and Jupiter token lists, the xStocks and Ondo APIs
and Binance's list of bStocks (tokenized stocks and their reference prices; Backpack Securities' tokens come from CoinGecko's coin list
and the Solana RPC, no new host) and token icon hosts. A full cycle on the simulator chain makes no
outbound call.

Imports in the server go downwards only: `api` and `notify` use `engine`; `engine` uses `tokens`, `market`, `chains`, `vault`, `db` and
`lib`, and none of these knows `engine` or `api`. Within `api`, `http.ts` puts the routes together and decides which key may call which;
`request.ts` holds what every route needs of a request. A test keeps it so (`apps/server/test/code-rules`).

### Inside the engine

```mermaid
flowchart LR
    drv["chains<br>driver per chain"]
    mon["monitor<br>DepositMonitor"]
    pla["planner<br>planDeposit"]
    db[("db")]
    sch["scheduler<br>BatchScheduler"]
    exe["executor<br>Executor"]
    del["delivery<br>chooseDelivery"]
    pri["prices<br>PriceService"]
    tok["tokens<br>catalog"]
    vault["vault"]
    drv -- "deposits up to the safe height" --> mon
    mon --> pla
    pla -- "deposit, pot credits, cursor:<br>one transaction" --> db
    db -- "open credits" --> sch
    sch -- "batch: one pending buy per leg" --> db
    db -- "due executions,<br>one per wallet" --> exe
    exe -- "direct, forward or none" --> del
    exe -- "USD values" --> pri
    sch -- "USD values" --> pri
    pri -- "market prices" --> tok
    exe -- "sign" --> vault
    exe -- "quote, simulate, broadcast, status" --> drv
```

- **Wallet pool** (`engine/wallet-pool.ts`, ADR 0014). A strategy leases a wallet of the recovery phrase per chain and gives it back when
  it is archived; a new one takes the lowest free account. A deposit is a strategy's only if it arrived during its lease.
- **Removal** (`engine/removal.ts`, ADR 0029). A removed wallet, strategy or basket keeps its row (`removed_at`) for the history. `listX` and
  `getX` of the store leave it out; only code that shows the past reads `walletRecord`, `strategyRecord` and `basketRecord`.
- **Monitor.** One loop per chain, every `DIVERSIFY_POLL_MS` (slower while idle). It scans each deposit wallet from
  its cursor to the chain's safe height. In one database transaction it stores the deposits, credits each matching
  strategy's pot (`planDeposit`) and moves the cursor.
- **Scheduler.** Every 5 seconds, per strategy: it checks the schedule and the pot, splits the pot over the active
  basket and, in one transaction, consumes the credits and inserts the batch with one `pending` buy per leg.
- **Schedule** (`packages/shared/src/schedule.ts`, [ADR 0021](adr/0021-flexible-schedules.md)). On each deposit, at a pot size, or on a clock:
  `interval` (hourly, daily or weekly in UTC) or `calendar` (several days and times, every Nth day or week, days of the month, a time zone).
  It decides only when a pot is spent. `nextRunAfter` counts from the lane's last batch, so any number of missed runs is one buy.
- **Executor.** Every 1.5 seconds it starts at most one step per wallet, in-flight transactions first, so EVM nonces
  stay ordered; different wallets and chains run in parallel. A step quotes and checks a buy, signs, broadcasts or
  tracks it. A wallet with a transaction a node may hold (sent, or a send tried) starts nothing else until it settles,
  also while it waits for its next check; one only signed and parked by the switches doesn't hold the wallet. The first send also needs an
  enabled wallet and an allowed recipient: without them the never-sent transaction is dropped for good and the row is judged like
  one that was never signed. Two settings
  let the token-paid buys of one Solana batch, and transactions that forward several bought tokens, share their wallet:
  each claims its input, fee and rent first (`engine/wallet-work.ts`, ADR 0015). The transfers of one send of several assets
  (`POST /api/withdraw/group`) share it too, on Solana six tokens a transaction, on EVM on consecutive nonces ([ADR 0035](adr/0035-one-send-of-many-assets.md)). On EVM an
  approval covers every open buy of the wallet from that token (at most its balance, never unlimited), and a swap uses an
  allowance only when it covers them all, so no buy spends what another one's swap relies on. The swap after its
  approval is simulated at the approval's block and signed above the approval's nonce.
- **Prices.** Stablecoins count as $1; other tokens use the catalog's market data (DexScreener), cached for five
  minutes, and only a price that an independent source or deep pools bear out
  ([ADR 0017](adr/0017-trusted-prices.md)). These prices feed USD limits and checks that can only hold a buy back; they never set an amount or a
  minimum output.
- **Market figures on screen** (`packages/shared/src/market-data.ts`, `market/service.ts`). Price, 24h change, 24h volume and
  market cap shown in the panel and MCP come from `marketFigures`: the token's DEX pair (`tokens.market`) and a quote from
  another source (`tokens.quote`: CoinGecko's figures for the asset, written to every token sharing its CoinGecko id, swept
  every 30 min; DefiLlama's price of a token without a pair; a share's price and its company's market cap). Order, budget and
  sources: [MARKET_DATA.md](MARKET_DATA.md). Each figure carries its source and time; a stale one shows its age, a missing one says why. Display only:
  the prices above stay the ones limits and checks use.
- **Portfolio** (`packages/shared/src/portfolio.ts`, `engine/portfolio.ts`, `market/price-history.ts`). Everything bought, replayed from
  the confirmed buys and valued at stored daily prices (`price_days`): [PORTFOLIO.md](PORTFOLIO.md). Display only.
- **Reference share prices** (tokenized stocks, `tokens/reference-prices.ts`). The issuer's API and, with
  `DIVERSIFY_PYTH_API_KEY`, Pyth's `Equity.US.<TICKER>/USD` feeds; never the token's own pool or feed. A quote counts when
  its source set it within five minutes (Pyth), or (the issuer, which gives no time) when it was fetched within five
  minutes during the US session. Current quotes more than 2% apart, or a Pyth confidence wider than 1%, give no reference.
  Per source: a one-minute cache, a rate limit and a circuit breaker; the last good quote is kept and never overwritten by
  an empty answer. The premium check holds a buy back (the token waits) whenever there is no current reference.

## Chain drivers
`ChainDriver` (`apps/server/src/chains/types.ts`) is the only place that knows about RPCs, DEXes and
transaction formats. The engine works with opaque cursors, `SwapQuote`, `PreparedTx`, `SignedTx`, `TxStatus`.
Adding a chain = implementing this interface and registering it.

Moving USDC between chains (the read-only route planner, and bridge operations through Circle's CCTP) is a separate, owner-gated
layer on top of the drivers: its switch is on by default since ADR 0005, each transfer needs the owner's approval, one persisted state machine per transfer. See [CROSS_CHAIN.md](CROSS_CHAIN.md).
A basket spread over several chains (one strategy, a wallet and a pot per chain, USDT or USDC moved between them in batches) is described
in [CHAIN_LANES.md](CHAIN_LANES.md): its transfers are on by default, and the first live one waits for the owner's approval
([ADR 0005](adr/0005-lane-transfers-on-by-default.md)). A strategy may also take deposits on a chain it buys nothing on
([ADR 0031](adr/0031-deposits-on-chains-the-basket-does-not-buy-on.md)).

Drivers must:
- return deterministic deposit ids (tx hash + log index) for the same scan range;
- exclude transfers initiated by the wallet itself (our own swap outputs are not deposits);
- return the hash from `sign()` before broadcast, accept re-broadcasts, and report `expired` only when a
  transaction can no longer land (EVM nonce consumed, Solana blockhash over) and the node doesn't show it. That is one node's
  answer, not the proof that it never landed (`engine/landing.ts`, "Books" below).

The monitor also drops what the engine itself delivered to a watched wallet (a direct buy or a forward), so one
strategy's delivery never becomes another strategy's deposit.

## Data flow and guarantees

| Step | Persisted state | Guarantee |
|---|---|---|
| Scan | deposits + pot credits + cursor, one transaction | no deposit lost or credited twice: deposits UNIQUE(chain, wallet_id, tx_hash, log_index), credits UNIQUE(deposit_id, strategy_id) |
| Batch | credits consumed + batch + one `pending` buy per leg, one transaction | a credit is spent once (the consumed count is checked); one buy per leg: UNIQUE(batch_id, asset_in, asset_out, kind) |
| Quote / limits / guards / simulate | status `quoted` → `simulated` | on restart reset to `pending` (nothing signed yet) |
| Settle | final status and the unspent rest of the buy's pot share as one credit, one transaction (`engine/settlement.ts`) | planned = spent + returned + unbacked; the money returns once: UNIQUE(source_execution_id); never while a tx may still land; a buy whose money is back never runs, and a retry is refused |
| Sign | raw tx stored, status `signed`; the first send attempt marked on it | recovery point: re-broadcast, never re-sign; once a send was tried the wallet waits for it. A transaction shared by several forwards is stored in each of them in one write, and so is its outcome |
| Broadcast | `submitted` | re-broadcast while pending; `expired` only after three answers 15 s apart; a swap, forward or withdrawal is replaced only with the proof that it never landed ("Books" below), looked for at growing intervals (15 s to 1 min); without one after 30 minutes it ends `failed`, its money withheld, and goes to the owner. An approval's replacement needs no proof and reuses the nonce |
| Confirm | `confirmed`, fee, measured output | forward child created once (UNIQUE(parent_id, kind)) |

### Execution states

The values of `ExecutionStatus` (`packages/shared/src/api.ts`) and the moves between them in `executor.ts`,
`scheduler.ts`, `basket-edit.ts` and `routes-trading.ts`. The path of a buy that goes through:

```mermaid
stateDiagram-v2
    direction LR
    [*] --> pending: planned
    held --> pending: release
    pending --> quoted: quote and guards pass
    quoted --> confirmed: paper, nothing signed
    quoted --> simulated: live, or the simulator
    simulated --> signed: simulation ≥ minOut, switches on
    signed --> submitted: broadcast
    submitted --> simulated: approval landed, swap next
    submitted --> confirmed: receipt
    confirmed --> [*]
```

Executions are created as `pending`: batch legs and gas top-ups by the scheduler, manual buys, withdrawals and
account closings (`close_accounts`, below) by the API, forwards by the executor after a confirmed buy. A signed transaction stays `signed` while the kill switch or the
live switches block its first broadcast. No current code creates `held`; the API can still release or cancel one.

Reclaiming account deposits (Solana). A token account holds a rent deposit, which closing it returns: 754,475 lamports (0.00075 SOL) for one opened since 2026-12-10, up to
2,039,280 for an older one (the rent per byte was lowered in steps from 2026-09-03; `getMinimumBalanceForRentExemption`, read 2026-12-24).
`POST /api/wallets/:id/close-token-accounts` (owner only, idempotent by key) queues one `close_accounts` execution per
transaction (at most 20 accounts each) and goes through the same prepare, simulate, sign, send and track path as a
withdrawal. Only the wallet's own empty accounts are ever offered or closed, and the request carries no address: the rent
returns to the wallet itself, which is also the only authority. An account is kept when it holds tokens, withheld
Token-2022 transfer fees, a close authority other than the wallet or an extension that can block closing, when a strategy
of the wallet (not closed) buys, pays with or keeps the token, when another strategy delivers it to this wallet, or when
an open buy or transfer moves it. The executor reads the chain and the strategies again right before building, leaves
out what changed since, and the driver refuses to sign anything but CloseAccount instructions of the two token
programs that name an approved account, the wallet as destination and the wallet as the only authority.

The engine can do the same by itself ([ADR 0026](adr/0026-reclaim-solana-rent.md); `engine/rent-reclaim.ts`): an owner switch, off by
default (`PATCH /api/settings/reclaim-rent`, owner session only). It queues the same `close_accounts` execution, marked `params.auto`,
through the same path. Besides everything above it keeps the coins buys are paid in (USDC, USDT, wrapped SOL), any token the wallet
ever received as a deposit or traded in the last 7 days, and an account with a delegate: an account reopened soon returns nothing and
costs the fee. Per wallet at most one transaction a day, up to 20 accounts, and only when the rent is at least 20 times the fee. It is
queued only in live mode with the vault unlocked, obeys the emergency stop, and is not signed once the switch is off. The rent arrives
in a transaction the wallet signed, which the deposit scan never counts.

Errors, restarts and the operator's actions:

```mermaid
stateDiagram-v2
    pending --> skipped: a guard refuses
    pending --> failed: permanent error, or 5th attempt
    quoted --> failed: simulation fails, or live is off
    simulated --> failed: simulation fails or is below minOut, or live is off
    simulated --> skipped: recipient left the address book
    quoted --> pending: restart
    simulated --> pending: kill switch, no gas, market closed, or restart
    pending --> cancelled: cancel, or the token left the basket
    quoted --> cancelled: cancel, or the token left the basket
    held --> cancelled: cancel, or the token left the basket
    pending --> submitted: an expired tx turned up after all
    submitted --> pending: proven never landed, or a preparation tx landed
    submitted --> failed: reverted, expired at the 5th attempt or without a proof, or preparation repeats
    failed --> pending: retry
    skipped --> pending: retry, unless the money went back to the pot
```

Every batch buy (and gas top-up) settles against the pot share it was given (`params.potAmountIn`): when it ends without
spending (`failed`, `skipped`, `cancelled`, reverted or expired on chain) the money goes back to the pot as one credit in
the same transaction as its final status; a confirmed buy the caps made smaller gives back the rest. Such a buy can't be
retried, because the pot will buy again. Errors are classified (`engine/failure.ts`): a token that can't be bought (no
route, not tradable, thin pool, price impact, premium, no reference price, halt, failed simulation) is set aside in
`asset_status` with a growing, jittered wait (`engine/asset-health.ts`); the scheduler gives it no leg until its next
check and keeps its weight (it is owed what it missed), and a buy of it already planned goes back without a quote.
Reasons of the strategy or wallet (fee limit, caps, gas, recipient) pause the strategy instead. Before anything is signed, an
RPC node that limits or fails is waited for (15 s growing to 5 min, up to six hours) without using an attempt; a swap service that does
is asked again from 30 s on, and after five attempts the money goes back. A swap the market refuses is tried another way within the strategy's
`retryMinutes` instead (ADR 0008). 30 buys in an hour with none confirmed pause
the strategy (retry storm); on a strategy with lanes (`CHAIN_LANES.md`) a pause and a storm belong to the lane they happened on, and only the
daily cap pauses every lane. Once a transaction is `signed` or `submitted`, an error keeps the status and tracking goes on.
The books can be checked at any time: `GET /api/diagnostics/reconciliation`, `pnpm cli reconcile`.

**Books** (`engine/books.ts`, every five minutes, read-only except for the first step):

1. Settles what the chain proves. An operation given up on as expired is asked about again: found on the chain, it goes back to the
   executor; proven never to have landed (`engine/landing.ts`), its money returns once. The proof on Solana, at
   finalized commitment: the blockhash is over, and one list of the wallet's transactions goes back to one older than this
   transaction could be, without it. Every configured endpoint is asked: one complete list is enough, one that fails, limits or
   pruned that time abstains, and "landed" from any of them wins. A Jupiter order is bounded by the slot stored when it was
   signed, every other transaction by its last valid block height, read from our own node and never taken from the provider that built it;
   no step uses the local clock. No complete list, or an order without a stored slot, leaves it unknown. The id that Jupiter's
   /execute names counts only when the transaction under it carries the wallet's own signature. On EVM the proof is another transaction of ours on the
   same nonce, read again as mined at confirmation depth. Without a proof nothing moves. Money returned to an archived strategy goes
   where its pot went at closing.
2. Checks every strategy's identity, and hourly the wallets' balances (a shortfall counts from the second sighting in a row).
3. Lists operations older than is normal for their state, with the money they claim and the owner's one action (`engine/stuck.ts`).

The report is stored (`GET /api/diagnostics/books`, the Books window in the panel). A mismatch is told once when it appears and
once when it clears, and one that comes and goes is not told again for six hours; a repair stays the owner's. A buy that finds less
on the wallet than its pot claims is made smaller and the rest returns to the pot: only the check in step 2 calls it a shortfall.

When a Solana cursor is older than the history of the nodes, the scan credits what it can read and keeps the cursor. It gives the
range up only after six looks, ten minutes apart, that every endpoint answered; an endpoint that stays silent is waited for three
hours, then the looks count without it, as long as another one answers (a list that goes back past the cursor settles it at
once; what a node says of its first block counts only at the end of those looks), and tells the wallet and the range
(`monitor.unchecked`).

EVM nodes differ in the logs they serve, so token logs are asked of each node by itself (`chains/evm/logs.ts`): one that serves none is
left out, one with a range limit is asked in smaller pieces (in full again after an hour), one whose logs are a block behind its own head is asked once more, and a node that is down is never taken for one that lost the blocks (only
words that say so count, never a 5xx or 429). The nodes that answer for every token come before those that answer only for named tokens,
in shorter ranges if they want them, and while all of them are down the scan waits. One scan reads at most 50 ranges, and the cursor never passes a block whose token logs were
not read. An answer counts only from a node that has the end of the range, and only if every log is of a block in it. When
no configured node keeps the logs of a range any more, the scan finds the oldest block they still answer for, reads from there to the
safe height, and compares what the wallet held at that height with the books. If they explain every watched token exactly, nothing
arrived in the range and the scan moves on. Otherwise the range is recorded with the amounts beyond the books, in the transaction that
moves the cursor (`engine/scan-gaps.ts`), told once (`monitor.unchecked`), and listed with what is stuck, coin by coin, until the money is
taken with "Use wallet balance" or the owner dismisses that coin. A coin is listed without an amount when its balance could not be read or
an open trade has a claim on it, because that can hide a deposit. While the wallet is a side of a live transfer between chains that is not
delivered or failed (`openMoveOn`), the scan leaves no block out: the payout or refund may be in them, and no balance tells it from a
deposit. The scan stays where it is, the wallet's money can't be funded from its balance, and the stuck list names the wallet, the transfer
and what to do (`scan_waits_transfer`); once the transfer is over the rule above applies. When the scan needs several steps to
reach the tip (short ranges), or no node keeps the state at the safe height, it goes on: the range is recorded without amounts and
compared by a later scan at the tip, once no trade of the wallet is open or ended in the last ten minutes.

A funding never takes money that landed after the scan's position, because the scan will credit it: what the token logs show since
then is left out. For the coin, which has no logs, it takes no more than the wallet held there, and nothing when the wallet (a vault:
its operator or owner) sent a transaction since, because equal amounts out and in leave no trace in a balance. An asset is refused
alone (`deposits_unread`) before the first scan, when the scan is far behind, or when the nodes are behind it or don't agree on the
balance at the head. What the books claim is compared again in the transaction that credits the money. What remains: no block is passed in silence unless the balances rule out the watched tokens (stablecoins, the wrapped coin,
trigger tokens); a token nobody watches is not noticed there. The coin is not affected: its blocks stay readable.

Measured 2026-12-22 on BNB Chain: `bsc-rpc.publicnode.com` keeps about 10,000 blocks of logs (75 minutes) and
`bsc-dataseed.bnbchain.org` serves none, so with the default nodes a longer outage leaves such a range on a wallet whose balance is not
all in the books. An own RPC with archive logs (`DIVERSIFY_RPC_BSC`, or Settings › Networks & keys) avoids it.

One wallet that can't be read does not make its chain fail: the other wallets are scanned at the normal pace, and the warning and the
stuck list name that wallet; it is tried again with growing pauses, which a wake-up (a look that saw a change, an awaited transfer) does not cut short. `/api/ready` still says no, and an on-demand engine doesn't stop, until every wallet is read.

### One deposit, from detection to delivery

```mermaid
sequenceDiagram
    participant C as Chain (RPC, DEX)
    participant D as Chain driver
    participant M as DepositMonitor
    participant DB as SQLite
    participant S as BatchScheduler
    participant E as Executor
    participant V as Vault
    M->>D: scanDeposits(cursor, safe height)
    D->>C: blocks and logs up to the safe height
    D-->>M: deposits, new cursor
    M->>DB: one transaction: deposit, a pot credit per matching strategy, cursor
    S->>DB: open credits (every 5 s)
    Note over S: due? minimum batch? active basket, legs no smaller than the fee limit allows
    S->>DB: one transaction: consume the credits, batch, one pending buy per leg
    E->>DB: next due execution of each idle wallet (every 1.5 s)
    E->>D: balance, quote
    Note over E: gas reserve, USD limits, independent price, price impact, stock rules, liquidity, fee, delivery
    E->>DB: quoted: amounts, minOut, delivery
    alt paper
        E->>D: simulate (real deposits only)
        E->>DB: confirmed, nothing signed
    else live (or the simulator)
        E->>DB: simulated
        E->>D: simulate: output ≥ minOut?
        Note over E: live switches and kill switch checked again
        E->>V: withSecret: decrypt the wallet's key for one signature
        E->>D: sign
        E->>DB: signed: raw transaction stored before it is sent
        Note over E: live switches and kill switch checked again
        E->>D: broadcast
        D->>C: send
        E->>DB: submitted
        loop until a receipt
            E->>D: status (re-broadcast while pending)
        end
        D-->>E: confirmed, fee, amount received
        E->>DB: confirmed, measured output
    end
    alt direct
        Note over E,C: the swap itself paid B: nothing follows
    else buy, then send
        E->>DB: forward execution: the amount received, to B
        Note over E,C: the forward is a transfer A → B: address book checked again, signed, sent, confirmed the same way
    else no destination
        Note over E,C: the tokens stay on A
    end
```

## Modes
- `paper` (default): real quotes and, for real deposits, a simulation of the first transaction against chain state;
  nothing signed. The buy is recorded as confirmed with the quoted output; its forward is quote only.
- `live`: requires `DIVERSIFY_ALLOW_LIVE=true` **and** the panel switch (owner session, confirmation phrase, unlocked
  vault). The executor re-checks both before a buy is marked `simulated`, right before signing and before a signed
  transaction is first broadcast. A start without the flag switches the panel back to paper. Simulated deposits are
  always paper, and a forward takes the mode of its buy.
  What a person confirmed live (a send, a purchase by hand, a one-time run, the purchase after a bridge) is never filled on paper once
  live is off: what isn't signed yet fails, and a run's money goes back to the pot.
- Simulator chain: full pipeline including signing against in-memory pools; never real funds.

## Safety checks before a buy

When the scheduler plans a batch: the strategy's schedule, the minimum deposit (smaller deposits are set aside as
dust), the minimum batch, an active basket, US market hours for tokenized stocks if the strategy asks for them, and the
fee limit. One buy's network fee (`engine/fees.ts`: the swap, plus an approval when it pays with a token, about 2.1 times
as much from a vault) over `maxFeePct` is the smallest leg; with the minimum trade, no leg is planned below it, and a
batch makes at most batch / smallest leg legs (all the basket allows with `maxAssetsPerBuy` "auto"). A pot smaller than
one leg keeps accumulating, with the amounts in the waiting reason, and so does a pot whose fee can't be estimated; an
asset of the pot too small to pay for the legs stays in it. With catch-up off, the tokens a batch leaves out are owed
their share (`owed:<strategy>`) and go first next time; a buy sent back to the pot is owed again. A gas top-up comes
out of a batch that buys anything at all, sized back to the reserve plus the fees of the swaps planned; its own fee
counts against the limit, and it never shrinks a leg below the smallest. "auto" also remembers what a token got beyond its share
(below zero in the ledger), so the weights come back (ADR 0016), and with the catch-up off counts only buys worth making: a network fee of at most a quarter
of the limit, or of at most $0.01 within it, or one token from a pot that pays for none of those (ADR 0024, 0034). A strategy with `gasWaitHours` lets a batch due on its
schedule wait up to 12 hours while Ethereum's base fee is above its 7-day median (`engine/gas-wait.ts`, ADR 0025; off by default). With `maxAssetsPerBuy` "all", or a number in the adaptive
or economy execution mode (`engine/execution-mode.ts`), a leg below the smallest is held instead of dropped: the batch keeps every
token's weighted share, buys the legs worth their fee and leaves the others' money in the pot reserved for their token
(`held`, like a token set aside under policy "keep"); a token the batch buys anyway takes its reserve along, and a reserve alone
worth a buy is spent on the next tick. A numeric `maxAssetsPerBuy` counts the tokens bought from reserves too. A pot in which no share is worth a buy waits whole. Economy asks for half of `maxFeePct`.
A basket item's `alternatives` stand in for its token while that is set aside (the plan keeps the item, the buy is of the first
alternative that isn't set aside; `params.basketToken` records the item). Outside the US session a strategy's stock legs
are planned with the rest of the batch but may not start before the next open; a batch of stock legs only keeps
accumulating. Run now skips the market hours, not the fee limit.

When the executor runs a buy, in this order (before any of it, and again right before signing, a stock buy of a
strategy held to US market hours goes back to waiting for the next open while the market is closed, without using an
attempt; manual buys and Run now go ahead):

1. gas reserve and balance clamp (no coin for fees: back to the pot);
2. USD limits: max trade, global max trade, daily cap, global daily cap (a limit set but no price: retry later; a daily cap
   spent: back to the pot until the next UTC day);
3. DEX quote (zero output: back to the pot);
4. independent price: at our own USD prices the output must be worth at least the input minus the max price impact (for an on-chain
   quote also minus the pools' fees and 1%), otherwise back to the pot; a quote of KyberSwap or the Uniswap API without a price of ours
   to hold it to is refused;
5. price impact limit (back to the pot);
6. tokenized stocks: trading halt, missing reference price, premium over the reference price (back to the pot);
7. liquidity minimum (back to the pot);
8. fee limit: the fee now above `maxFeePct` of the buy, after a rise since it was planned (back to the pot, and owed to
   its token when catch-up is off);
9. delivery: whether the swap can pay the destination directly, and otherwise the strategy's policy (buy then send,
   or back to the pot); the recipient must be in the address book;
10. paper: simulate (real deposits only), record, sign nothing;
11. live and simulator: simulate, the simulated output must reach `minOut`, both live switches and the kill switch are
    checked again, sign; the switches are checked again before the first broadcast.

Token risk is not a gate: contract flags (freeze authority, permanent delegate, proxy, …) are stored and shown
as notes, and the panel links every token to checkers (explorer, RugCheck/GoPlus/TokenSniffer, a prefilled
ChatGPT review). Deciding whether a contract is acceptable is the owner's call.

## Security model
- Threat: someone on the network reaching the panel → loopback bind, host allowlist against DNS rebinding, wallet
  sign-in, SameSite=Strict cookie, origin check, rate-limited auth, narrow API-key scopes.
- Threat: database copied → keys are useless without the master password (scrypt N=2^17).
- Threat: third-party data poisoning (token lists, market data) → used for display, USD limits and checks that can
  only hold a buy back. Amounts and minimum outputs come from DEX quotes: on-chain quoter contracts on EVM, with the
  router addresses pinned in code; on Solana, the Jupiter API, whose quote is checked against our own prices and whose
  transaction is inspected and simulated before signing.
- Not covered: a compromised host OS (it can read the unlocked key from memory). Keep the server minimal.
