# Performance, resource use and on-demand running

Measured on a Windows 11 PC (Node 26.15, SSD) against the public RPC endpoints from `.env.example`, one deposit
wallet per chain unless noted. Numbers are from single runs on a shared machine: read them as orders of magnitude,
not benchmarks. The Raspberry Pi 5 is slower per CPU second; network and disk volumes below do not depend on the host.

## Summary

| | before | after |
|---|---|---|
| Start to `/api/health` | 1.30-1.40 s | 0.72-0.76 s (module load 1.08 s -> 0.65 s) |
| BNB Chain, one wallet, idle, per day | 231,000 calls, **34 GB** downloaded | 15,000 calls, **~1.2 MB** |
| Ethereum, one wallet, idle, per day | 35,000 calls, 2.5 GB | 16,000 calls, ~1 MB |
| Solana, one wallet (no token accounts), per day | 61,000 calls | 18,000 calls |
| Start to ready (3 chains, public RPC, first scan) | 1.7-2.1 s to the first scan | 1.2-1.7 s |
| Catching up a 25-hour gap on BNB Chain | ~200,000 block downloads (~38 GB, hours) | 126 calls, 6 KB, ready after 8.8 s |
| SQLite write transactions per wallet | one per 4 s (~95 MB of WAL a day) | one per 60 s |
| `spentTodayUsd` (twice per trade leg), 3 years of history | 85-100 ms | 0.02 ms |
| Strategy trade list / holdings per token / activity "forwards" | 94 / 106 / 94 ms | 0.7 / 5.8 / 0.3 ms |
| Resident memory | 130-230 MB idle, ~400 MB peak on the very first start | unchanged (first start peak is the one-time token download) |

## How it was measured

Scripts live outside the repository (a fetch counter injected with `node --import`, a child-process boot timer, a
synthetic history built through the real `Store`). What they do, so the numbers can be reproduced:

* **Calls and bytes**: every `fetch` is counted by host and JSON-RPC method, response bodies measured. Steady state =
  a 70-100 s window after start-up, with persisted cursors reset so nothing is catching up.
* **History**: 2 wallets, 1 deposit a day each, 10 buys per deposit (+10 forwards for one wallet) for 1 and 3 years
  (32,850 trades, 164 MB). Payload sizes are estimates for a Jupiter route quote (2.4 KB), signed transaction (1.9 KB).
* **Plans**: `EXPLAIN QUERY PLAN` of every statement the store runs for the hot paths below.

## Findings, ranked by impact

1. **EVM coin deposits are found by downloading every block with its transactions.** BNB Chain: a block every 0.45 s at
   ~200 KB = 34 GB a day for one wallet, again per wallet (nothing is shared), and a day offline means a day of blocks
   to read before anything works. Ethereum: 2.5 GB a day. This is what made the on-demand idea impractical.
2. **Polling at a fixed 4 s.** Solana costs `getSlot` + 2x `getTokenAccountsByOwner` + 1 `getSignaturesForAddress`
   per token account + the wallet itself, per wallet per tick (4 calls for an empty wallet, 13 with 10 token accounts).
3. **Catch-up waited a full poll interval between slices** (300 blocks per tick), so even a cheap scan crawled.
4. **Missing indexes and one unindexable predicate** (3-year history): `spentTodayUsd` used `substr(created_at,1,10)`
   and read every trade (85-100 ms, called twice per trade leg, blocking the event loop; ~2 s per batch, several
   seconds on a Pi). Trade lists per strategy, holdings per token (drift mode), activity "forwards"/"withdrawals",
   a batch's credits, a wallet's deposits and filtered events were all full scans. Activity feed: 305 ms -> 166 ms
   (the rest is the feed's own "is this a child of a batch" check, see "left").
5. **A database write on every poll** (cursor) - flash wear on SD cards, WAL growth.
6. **Start-up**: `import "viem/chains"` loaded ~800 chain files (416 ms of 1,075 ms module load) to get four chain ids.
7. **Token sync at start**: lists and stocks already skip when the catalog is filled, ranks have a daily stamp, but the
   stamp is only written when the *whole* sync finishes. A start that is stopped during it (the on-demand case) starts
   over: 4.5 MB CoinGecko download + ~800 on-chain metadata calls on every start. A failed download was retried at every
   start. A configuration without any enabled chain that has stocks re-downloaded 8 MB at every start.
8. **No graceful shutdown**: `server.close()` waits for open event streams (SSE), so a `docker stop` with the panel open
   hit the kill timeout and never closed the database; loops re-armed themselves after `stop()`.
9. **Image**: 105 MB of `node_modules` of which 50 MB type declarations and source maps; pnpm (59 MB) shipped in the image.
10. Event log: bounded by a row cap (50,000 rows, ~16 MB) but only trimmed hourly, never at start, no age limit.
    Database growth for the heavy scenario above: ~150 KB a day (77 KB per 10-leg deposit cycle: 4 KB per trade row,
    mostly the stored quote and raw transaction). Not a problem on any disk; see "left".

Not a problem (measured): idle CPU 0.2-0.5 % even with 3 years of history; token catalog queries 1.5-5 ms for 7,000
tokens; `dueExecutions` 0.06 ms. Node's compile cache (`NODE_COMPILE_CACHE`) made start-up *slower*, not used.

## What changed

**Coin deposit detection (`chains/evm/scan.ts`).** A wallet that is a plain account (no code) can only gain coin
through an incoming transfer, and only its own transaction (which raises its nonce) can take coin out. So if balance
*and* nonce now equal what they were at the cursor, nothing arrived and the blocks are not read. The balance/nonce
pair is stored with the cursor (`probe:<wallet>` in `settings`), so it survives restarts and long gaps; only the current
state is asked from the node (old state is pruned on public nodes). In that case a scan covers up to 100,000 blocks (the
token log limit), four log queries at a time. Anything else - a deposit, an outgoing transaction, a contract wallet
(vault mode: never skipped), a node that cannot answer, a stored baseline that does not match the cursor - reads the
blocks exactly as before. Tests: 150 random chains compared with the full scan (same deposits, fewer reads), and the
check fails when the nonce or the balance comparison is removed.

**Polling (`engine/monitor.ts`).** Base rate (`DIVERSIFY_POLL_MS`, 4 s) for 2 minutes after start, after a deposit and
while a trade on that chain is open; idle rate (`DIVERSIFY_POLL_IDLE_MS`, 20 s) otherwise; immediately again while a chain
is behind; exponential back-off (to the idle rate) while the RPC fails. A wallet added while the chain is idle is
scanned within 3 s. The scan position is written when a deposit is found, at the first scan, and at most once a minute
otherwise (and on shutdown). Losing it only re-scans a few blocks, and deposits are deduplicated on insert, so nothing
can be processed twice.

**Solana deposits (2026-12-22).** Every 2 s one `getMultipleAccounts` request looks at all deposit wallets of the chain that
are not buying: their SOL, the token accounts the last scan saw, and the accounts where a first deposit of a deposit coin (USDT,
USDC, the strategies' trigger tokens) would land. A change starts the usual scan, at most one per 5 s; the scan and its cursor
decide what arrived. Measured on a simulated node, one idle wallet with 3 token accounts: 50 requests a minute instead of 20, and
a deposit found after 2.1 s instead of 19.7 s at the worst moment. The look stops for 5 minutes when the node answers 429. A coin
that is no deposit coin, on a wallet that never held it, is found by the timer's scan as before.

**Buys (2026-12-24, simulated clock).** A Solana plan reads which token accounts exist in two requests (`getMultipleAccounts`) in place of two or
three a token, and a transaction's fee is asked for beside its simulation. 20 buys with shared forwards over production's endpoints, median of
six timings: last buy after 31.3 s before, 28.3 s now; 338 requests answered before, 315 now; 99 refused before, 93 now. On EVM chains the same was
measured and not taken: [design/buy-speed.md](design/buy-speed.md), "What is left".

**Loops (2026-12-22).** What one loop produces wakes the next (`engine/loop.ts`): a deposit the scheduler and the lane funder, a
batch the executor, a finished step the wallet's next one, a filled transfer the scheduler. The timers stay as the safety net. 8 buys and
8 forwards on the simulator: over 45 s before, 3 s now. `GET /api/diagnostics/books` lists each loop with the seconds since its
last round and how long its oldest step is open.

**Long histories (2026-12-24).** Measured in a Linux container with 4 cores (Node 26.15) on a synthetic three-year database: 43,840 executions, 4,384
batches, 40,000 events, 7,000 tokens. The books and 69 read answers of a damaged copy of it (5,299 rows failed, returned, expired, simulated or
unsettled) are the same with the old and the new code.

| | before | after |
|---|---|---|
| One round of the books (every 5 min, on the engine's event loop) | 2,890 ms, all of it blocking | ~600 ms, longest block ~150 ms |
| SQL statements prepared in it | 92,120 | under 100 |
| `GET /api/diagnostics/reconciliation` | 2,850 ms | ~490 ms |
| 40 buys: CPU time / of it SQL | 1,760 / 1,250 ms | 960 / 410 ms |
| `GET /api/wallets/:id/residuals`, `/api/strategies/:id/funding` | 45, 62 ms | 16, 18 ms |

* The books read a strategy's buys in one pass (`Store.potBuys`) and give the event loop back between strategies.
* A question about open buys names `+kind`: without statistics SQLite prefers the index on `kind` and reads every buy ever made. The unary plus
  keeps it on the status index (`test/db-performance.test.ts` holds the plans).

**The panel's requests (2026-12-24).** Built panel, real server on the simulator, 5 wallets, one deposit bought as three tokens. Each step of a buy
made every open page ask again for all it shows; now the first news refreshes at once and the rest together, once a second
(`features/live/refresh.ts`).

| page | requests before | after |
|---|---|---|
| Wallets (two in three of them chain reads) | 484 | 30 |
| Home | 118-238 | 12 |
| Activity / Portfolio / Strategies | 82 / 44 / 41 | 8 / 6 / 5 |

**The panel's files (2026-12-24).** The build leaves a `.br` and a `.gz` beside each script and style, and files under `/assets/` are kept by the
browser for good (their names carry a hash). First load of Home: 2,437 KB before, 847 KB now; at 4 Mbit/s and 100 ms, 6.0 s before and 2.9 s now
(measured with the same settings before they were built in). On the same machine there is nothing to notice.

**Prices (2026-12-24).** Requests for one token's price share one read (`TokenCatalog.refreshPrice`). Three analytics ranges over three strategies and
ten stale tokens: about 90 DexScreener requests in 22.5 s before, about 10 in 2.3 s now; a buy's own price read, which waits in the same queue, waited 22.4 s.

**Database.**
* Migration 6 (applied automatically, 0.6 s and +9 MB on the 164 MB history): `executions_strategy`,
  `executions_unbatched`, `executions_kind`, `executions_acquired` (covering), `executions_cash`, `credits_batch`,
  `deposits_wallet`, `events_level`, `events_type`; `spentTodayUsd` uses a `created_at` range (same rows).
* **No `ANALYZE` / `PRAGMA optimize`, on purpose.** With statistics, the planner saw that nearly every trade has the same
  status and stopped using the status index for the engine's polling query: 0.06 ms -> 76 ms. Plans are tested without
  statistics (`test/db-performance.test.ts`).
* `synchronous = FULL` (was NORMAL): a signed transaction is stored before it is broadcast, and that record has to survive
  a power cut, otherwise a restart could sign the same buy again. The cost is small now that the cursor is not written on
  every poll. `journal_size_limit` 8 MB; on stop the WAL is folded into the main file.
* Event retention at start and hourly: `DIVERSIFY_EVENT_RETENTION_DAYS` (30) and `DIVERSIFY_EVENT_MAX_ROWS` (50,000);
  `*.audit` entries (sign-in wallets, data sources) are only trimmed by the row cap.
* One engine per data directory (`diversify.lock`, refreshed every 5 s, stale after 20 s): a second container on the same
  volume refuses to start instead of trading twice.

**Start-up and tokens.** Own chain definitions instead of `viem/chains` (test compares them with viem's). The downloaded
ranking is kept until the sync finishes, so an interrupted start resumes without the 4.5 MB download; a failed download
pauses CoinGecko for 6 hours; a stock sync that got data is not repeated for 7 days.

**Shutdown.** `SIGTERM`: loops stop first (they no longer re-arm), scans and trade steps in progress finish (up to
`DIVERSIFY_SHUTDOWN_GRACE_SEC`, 20 s), held scan positions are written, event streams are closed, the WAL is checkpointed.
A signed transaction is stored before it is sent, so a hard kill loses nothing either; it only costs a re-scan.

**Docker.** Production dependencies are installed in their own stage (no pnpm in the final image), without `*.d.ts` and
`*.map` files (105 MB -> 57 MB, checked by running the server from that layout); healthcheck probes every 2 s while
starting and once a minute afterwards; `stop_grace_period: 40s`. The image was not built here (no Docker builds
allowed), the layout was reproduced and run by hand.

## Running only when needed (laptop)

```sh
# start; returns as soon as the container is up (~1 s)
docker compose --profile on-demand up -d --wait
# caught up with the chains? 200 = yes (and no deposit made while it was off is missing), 503 = not yet
curl -fs http://127.0.0.1:8787/api/ready
# stop: finishes what is in progress, closes the database cleanly, loses nothing
docker compose --profile on-demand stop
```

One command that starts, works and stops by itself once nothing is left to do (caught up, no unfinished trade for 30 s):

```sh
docker compose --profile on-demand run --rm --service-ports -e DIVERSIFY_EXIT_WHEN_IDLE_SEC=30 diversify-on-demand
```

Never run `diversify` and `diversify-on-demand` together (same data volume): the second refuses to start. What
`DIVERSIFY_MODE=on_demand` changes: token lists and ranks are downloaded after the catch-up (ranks weekly, not daily);
nothing else - trading rules, limits and live-mode switches are identical. `/api/ready` is public and carries states
and block counts only. Due batches are created by the first scheduler pass after the catch-up; "idle" additionally means
no unfinished trade for 12 s, so a batch committed by the scheduler has started before the engine reports idle.

**Memory (Raspberry Pi and other small hosts).** Measured: 130-135 MB resident idle (150-230 MB with all three chains
running), 400 MB peak during the very first start while token lists are downloaded and parsed once, 370 MB with
`--max-old-space-size=160`. `mem_limit: 512m` is comfortable; the commented `NODE_OPTIONS=--max-old-space-size=192` in
`docker-compose.yml` keeps the heap small. Prefer your own RPC key (`DIVERSIFY_RPC_*`): public nodes rate-limit, and
Solana's per-token-account calls are what they dislike most.

## Left (ranked)

1. **Solana deposit scan**: `getTokenAccountsByOwner` x2 and one `getSignaturesForAddress` per token account on every
   poll. A cheap look now starts it sooner (see "Solana deposits"), but the timer's scans still cost the same.
2. **Wallet-level coin probe is EVM-only and needs a plain account.** A vault wallet (contract) and a deposit that
   *did* happen in a long gap still read blocks (300 per scan); a provider with archive state could bisect instead.
3. **Executions rows are ~4 KB** (quote + raw transaction kept forever). Shrinking them in place does not shrink the
   file (SQLite needs a `VACUUM`, or the payloads moved to a side table that is pruned). Not worth it below ~1 GB.
4. **Activity feed** (55-70 ms for 50-100 rows on 2026-12-24, about 7 queries a row; 166 ms before at 3 years of 30 trades a day): the "child of a batch" check reads the parent trade row;
   needs a stored flag or a per-branch top-N query. A page load, not the engine's hot path.
5. **Image**: `node:26-slim` is 359 MB of the ~470 MB; Alpine would save ~150 MB but changes the libc under `node:sqlite`
   and DNS; viem's `_cjs`/`_types` (15 MB) could be pruned as well. Neither was done without being able to build here.
6. Boot is now dominated by loading viem (0.27 s), fastify, zod and `@solana/kit`; lazy-loading a chain family that is not
   enabled would save up to ~0.1 s.
7. **`GET /api/portfolio` and `/api/analytics`** compute from every confirmed buy each time: ~290 ms with 43,840 executions, on the engine's event
   loop. The panel now asks at most once a second. A covering index was tried and the planner did not take it; the next step is keeping each
   strategy's sums as buys confirm, which has to stay equal to the books.
8. **Both languages are in the panel's first script** (56 and 73 KB of its 419 KB gzip). Loading one makes switching the language asynchronous;
   the opening animation covers more than the time it would save.
9. **A read slower than a second lands only when the news stops.** During a batch each round of the panel cancels a running read and starts it
   again (`features/live/refresh.ts`; before 2026-12-25 each piece of news did). Balances of an EVM wallet with a wide basket are read three
   assets at a time and can take longer. The fix is to let a running read end and ask once more after it.
