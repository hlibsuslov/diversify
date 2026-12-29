# Data path: from the database to Home (audit and plan)

Status: steps 1 to 5 and 8 and the opening picture are built (2026-12-29, one PR); 6 and 7 wait for a number that asks for them. The baseline and the
findings describe main `0872de40`, before the change. Earlier work and what was rejected then: `docs/PERFORMANCE.md`.

In short: storage, indexes and the portfolio's model are sound. Home is the weak part. It asks the two heaviest reads of the server for figures that a
24 ms query gives, one of them can wait 7 s for prices it does not use, and its headline adds test buys and sales to real purchases.

## How it was measured

- PC: Ryzen 7 7800X3D, Node 26.15.1, Windows, panel built for production, Chromium at 1440x900. Another agent was testing on the PC, so timings that
  matter were taken twice. Server times are medians of 7 runs (3 on the large database) after a warm-up, one request at a time.
- **One year**: 15 strategies (2 removed), one batch a day each, 4 buys a batch, 27 tokens held, first 30 days paper: 21,556 confirmed buys, 29,167 executions,
  5,490 deposits, 180 MB. **Ten times**: 3 years, 13 buys a batch: 193,296 confirmed buys, 267,040 executions, 1.39 GB.
- The seed prints the true sums, so an answer can be checked and not only timed. The engine's loops do not run; DexScreener and DefiLlama are stubs that
  answer in 300 ms. Token icons fail there (no network), so icon traffic is not judged.

```
node scripts/data-speed/seed.mjs <dir>                          # one year; --days=1095 --legs=13 for the large one
node scripts/data-speed/serve.mjs <dir> [--prices=stale]        # API and panel on 127.0.0.1:8941 (build the panel first)
node scripts/data-speed/measure.mjs                             # time and size of what Home asks
node scripts/data-speed/home.mjs [--cpu=4 --net=4]              # Home in a browser, cold and warm
```

**On the Pi.** Not measured: its database is readable by root only, and no benchmark was run on it. A Raspberry Pi 5 core should be about 3 to 4 times slower than
this PC's (an estimate), so multiply server times by that. Row counts, sizes and query plans carry over unchanged. Step 4 brings real numbers.

## Result

Same PC, same databases, `measure.mjs` and `home.mjs`. Before: main `0872de40`. After: everything built here.

| | One year, before | After | Ten times, before | After |
|---|---|---|---|---|
| Home's figures, server | 309 ms, 362 KB (analytics and deposits) | **21 ms**, 42 KB (`/api/analytics/daily`) | 3,297 ms | **186 ms** |
| `/api/analytics?range=all`, prices older than 5 min | 7,360 ms, 54 price requests | **270 ms**, none | not measured | |
| `/api/overview` | 3.5 ms | 0.6 ms | 34 ms | 0.9 ms |
| `/api/portfolio` | 93 ms | 88 ms | 1,438 ms | 1,051 ms (the same code: noise of the PC) |
| Home's total against the portfolio's live purchases | $139,718.49 / $128,457.62 | **$128,457.62 / $128,457.62** | | $1,319,140.77 both |
| The same after a $1,000 sale by hand | $1,000 more | unchanged | | |

| Home, ms | Every block filled, before | After | Opening picture leaves, before | After | Layout shift, before | After |
|---|---|---|---|---|---|---|
| Cold | 1,155 | 677 | 2,013 | 2,084 | 0.09 | 0.05 |
| Warm | 1,072 | 544 | 2,024 | 2,019 | 0.09 | 0.04 |
| Cold, prices older than 5 min | 7,872 | 949 | 2,005 | 2,025 | 0.09 | 0.05 |
| Cold, 4x slower processor, 4 Mbit/s | 5,230 | 4,756 | 2,025, page empty | 5,006, page filled | 0.07 | 0.05 |
| Warm, the same | 2,342 | 1,945 | 2,024 | 2,117 | 0.52 | **0.37** |

The last figure is above the 0.1 that step 5 expected. What is left of it: the overview itself comes after the first blocks, and only it says that a line or
its place is needed. It happens under the opening picture, which now stays until the data are there.

Migration 35 (step 8): 0.7 s on the year, 6.4 s at ten times, nearly all of it the copy of the file made before every update; the statements alone take 0.12
and 1.2 s. The file does not grow. Reads by the new day are as fast as by the old one, with old rows and with a time in every row.

## Baseline

Server, `measure.mjs`:

| Request | One year, ms | Ten times, ms | JSON, KB | Sent, KB | Asked by Home |
|---|---|---|---|---|---|
| `/api/analytics?range=all` | 231 | 3,075 | 53 | 11.5 | always |
| the same, prices older than 5 min | **7,100-7,400** | not measured | | | always |
| `/api/analytics?range=90d` | 137 | 1,707 | 28 | 6.4 | fee block, optional |
| `/api/analytics?range=30d` | 119 | 1,623 | 23 | 5.2 | buys chart, optional |
| `/api/portfolio` | 93 | 1,438 | 79 | 17.5 | always |
| `/api/deposits?limit=500` | 78 | 222 | 309 | 80 | always, for one sum |
| `/api/strategies` | 5.5 | 17 | 17 | 2.0 | always |
| `/api/overview` | 3.5 | 34 | 2.4 | 2.4 | always, every 30 s |
| `/api/executions?limit=30` | 3.1 | 26 | 33 | 5.4 | always |
| `/api/activity/feed?limit=30` | 52 | 623 | 30 | 4.3 | no |

`node:sqlite` is synchronous, so these times add up and the engine stands still meanwhile: one Home load holds the event loop for about **0.42 s** (one year) or
**4.8 s** (ten times) on the PC.

Home in the browser, one year, `home.mjs`, ms from the navigation (medians):

| | First paint | Page shell | First figures | Every block filled | Opening picture leaves | Layout shift |
|---|---|---|---|---|---|---|
| Cold | 40 | 448 | 594 | 1,069 | **2,019** | 0.09 |
| Warm | 36 | 386 | 570 | 1,058 | **2,017** | 0.09 |
| Cold, prices older than 5 min | 60 | 474 | 657 | **7,872** | 2,005 | 0.09 |
| Cold, 4x slower processor, 4 Mbit/s | 528 | 3,627 | 3,919 | 5,267 | 2,025 | 0.07-0.60 |
| Warm, the same | 320 | 1,074 | 1,313 | 2,317 | 2,017 | 0.60 |

A cold load makes 50 API requests: 14 are `/api/tokens/<chain>/<address>` one by one (under 1 ms each on the server) and about 17 are icons.
Scripts on Home, gzip: first script 458 KB, charts 109 KB, Home 27 KB, styles 40 KB.

Size: `executions` is 110 of 180 MB (73% at ten times), about 3.8 KB a row, of which the quote is 1.8 KB and the transactions 1.5 KB. Its indexes add about 1 KB a row.

## Findings, by impact

### 1. Home's headline is wrong once there were test buys, or a sale by hand

- Seed: $128,457.62 bought live, $11,260.87 in paper. Home shows **$139,718** as "Total purchases". The portfolio page says $128,457.62, and its value agrees with
  the seed to the cent. `docs/PORTFOLIO.md`: "Real and test trades are never summed".
- Cause: `boughtByDay` (`api/routes-analytics.ts:31`) has no mode in its groups, and Home asks with `includePaper=true` (`home-status.tsx:75`,
  `buys-chart.tsx:15`, `fee-spend.tsx:35`). Bars, success rate, average fee and the fee block are mixed in the same way.
- A sale by hand (a `manual_buy` into a stablecoin) counts as a purchase: one $1,000 sale added to the seed raised the live sum by $1,000 and by one buy;
  the portfolio's stayed.
- `periodDeposits` (`home-stats-model.ts:121`) adds simulated deposits too.

### 2. Home's headline can wait 7 s for prices it does not show

- `breakdown` (`routes-analytics.ts:119`) awaits `app.prices.priceUsd` for every token, then values it with `storedPrice` anyway. A price older than 5 min is
  asked of DexScreener one token at a time, 250 ms apart: 27 tokens, 27 requests, 7.1-7.4 s in three runs.
- When: the market service renews held tokens **at** 5 min and looks every 30 s (`market/service.ts`, `DUE_MS.held`, `MARKET_TICK_MS`), and `PriceService` calls a
  price old at the same 5 min. So up to 30 s of each cycle is open to it, and every load after the engine was down or DexScreener failed.
  From the code: how often it happens in production is not measured.
- These requests share the queue that a buy's price waits in (`tokens/catalog.ts`, `refreshPrice`).

### 3. Home asks for far more than it shows

- The status block reads only `daily` from analytics. The rest (each strategy's holdings, the portfolio's replay for the totals) is most of the 231 ms: the
  daily query takes 24 ms of it. The purchases are read three times in one answer.
- 500 deposits with their full split (309 KB, 78 ms) are fetched for one sum. Past 500 deposits the figure turns into a floor ("500+"): 33 days in the seed.
- `live/refresh.ts` makes all of it stale after each step of a buy, at most once a second. `docs/PERFORMANCE.md` item 9: a read slower than a second is cancelled and
  restarted during a batch. By the estimate above analytics is near that on the Pi after a year, so the headline would not move until the batch ends.

### 4. Portfolio and analytics grow with every buy ever made

- Ten times the buys: 15 times the time. Of the portfolio's time there, about 0.9 s is turning 188,005 rows into objects (the index already covers the query), 0.19 s
  counting buys by strategy, 0.5 s the replay. A stored `cash` flag instead of JSON saves 5% (867 to 823 ms): the JSON is not the problem.

### 5. Smaller ones

- **Layout shift**: `AttentionNotice` asks for the failed buys only after the overview has come, and then pushes the page down by 74 px. On the slowed browser
  that one shift was 0.12 of 0.15 in two of four traces.
- **`/api/overview`**: 22 of 24 ms at ten times is `failed24h`, which reads every failed row by `executions_status` and then its date. Over `executions_created`: under 0.1 ms.
- Its `volume24hUsd` and `fees24hUsd` mix modes too (only the MCP server prints them, `apps/mcp/src/format.ts:153`).
- **`fee_usd` can stay empty for good**: `recordFeeUsd` (`engine/executor.ts:2716`) gives up when the coin has no price at that moment; nothing tries again, and the fee
  counts as $0. How many rows: not measured.
- **The day of a buy** is the day it was planned (`created_at`). When it went through is kept only in the event log, which is pruned. A stock buy planned
  while the market is closed can fall on another day. Documented as intended; the real time can't be recovered later.
- **The opening picture** stays 2 s (`main.tsx`, `SPLASH_MIN_MS`), about 1 s longer than Home needs on the PC. On a slow line it leaves before the page is there.
- **Recent buys** filters 30 executions in the browser (`recent-buys.tsx`): forwards and gas top-ups can crowd the buys out. Not reproduced.

Checked and sound: portfolio cost and value against the seed; removed strategies stay in the history; UTC days on both sides; amounts summed as base units and only
then turned into dollars; WAL and pragmas; the covering index `executions_bought`; the 30-second `inUse` query (7 ms, 84 ms at ten times); `activeStrategies`
(archiving always switches a strategy off).

## Plan

All in one PR, a commit per step, because each merge restarts the live server. None of them touches a money path or needs a dependency.

### Step 1. Analytics stops waiting for prices (built)

- **Change**: in `breakdown` delete `await app.prices.priceUsd(chain, token).catch(() => null);` and the comment above it. `storedPrice` below already gives the value,
  as in `/api/portfolio`. With no `await` left inside, `holdings` becomes a plain `map` and `breakdown` and its caller lose `Promise.all`. Correct the comment
  "Read after the prices above were asked for" in `analytics`.
- **Migration**: none. **Contract**: unchanged. A value may rest on a price up to about 30 s older; the portfolio page already does.
- **Expected**: 7,100-7,400 to about 230 ms with old prices. Proof: `serve.mjs --prices=stale`, then the first call to `/api/analytics?range=all`; the log prints no
  `outgoing` line.
- **Tests**: in `portfolio.test.ts`, age a held token's `market.updatedAt` by 10 min, make `fetch` throw and count: analytics answers with the stored value and 0 requests.
  Run `prices/tslab.test.ts`, `basket-edits.test.ts` and `lanes/lane-surfaces.test.ts`: they read analytics.
- **As built**: `tslab.test.ts` relied on analytics asking for prices; it now asks for them itself, as its neighbours do.
- **Risk**: low. Tokens in baskets are renewed by the market service as held ones are. One in neither list shows its last price, marked `last` after a day.

### Step 2. One small answer for Home's figures (built; fixes the wrong numbers)

- **Change, contract** (`packages/shared/src/api.ts`, additive): `AnalyticsDaily = { mode: "live" | "paper", days: [{ day, buys, volumeUsd, feesUsd, failed, deposits, depositsUsd }] }`.
- **Change, server** (`routes-analytics.ts`): `GET /api/analytics/daily`, beside `/api/analytics`. It covers all time; the panel cuts the periods, as now.
  - Purchases: the query of `boughtByDay`, grouped by day **and** mode, without `since`. This shape gave the seed's exact sums:

    ```sql
    SELECT day, mode, SUM(bought) buys, COALESCE(SUM(CASE WHEN bought THEN usd_value END), 0) volumeUsd,
           COALESCE(SUM(fee_usd), 0) feesUsd, SUM(failed) failed
    FROM (
      SELECT substr(created_at, 1, 10) day, mode, usd_value, fee_usd, <NOT_CONVERSION> AND NOT <SALE> AS bought, 0 AS failed FROM <CONFIRMED_BUYS>
      UNION ALL
      SELECT substr(created_at, 1, 10), mode, usd_value, fee_usd, 0, status = 'failed' FROM executions INDEXED BY executions_status
      WHERE status IN (<NOT_CONFIRMED>) AND kind IN ('auto_buy','manual_buy')
    ) GROUP BY day, mode ORDER BY day
    ```

    `<SALE>`: `kind = 'manual_buy' AND chain || ':' || asset_out IN (SELECT value FROM json_each(?))`, the parameter being `STABLECOINS` (`chains/coins.ts`) as
    `chain:address`. That is the portfolio's own rule (`readTrades`, `sale`). A sale's fee still counts. Run with `<SALE>` too: the seed's sums, without the added $1,000 sale.
  - Deposits, by the rules of `periodDeposits` plus the mode:

    ```sql
    SELECT substr(detected_at, 1, 10) day, simulated OR chain = 'mock' AS test, COUNT(*) deposits, COALESCE(SUM(usd_value), 0) depositsUsd
    FROM deposits WHERE status != 'ignored' AND (note IS NULL OR note NOT LIKE 'lane:%') GROUP BY day, test
    ```
  - `mode`: `live` when a live row has a purchase, else `portfolioModes(app.store).usual`. Rows of the other mode are dropped; a day with only deposits stays, with zeros.
- **Change, panel**: `useAnalyticsDaily()` in `hooks/use-analytics.ts`, key `["analytics", "daily"]` (already covered by `qk.analyticsAll`). `HomeStatus`, `BuysChart` and
  `FeeSpend` use it, the last two cutting their 30 and 90 days with `periodDays`. `DepositsFigure` sums the same days. Delete `periodDeposits` and the
  text `home.stats.depositsMore`. Add `qk.analyticsAll` to `AFTER_DEPOSIT` in `live/refresh.ts`. Add the route to `src/dev/mock.ts` and `test/api-contract.ts`.
- **Unchanged**: `/api/analytics` with `includePaper=true` keeps its mixed days: a test and the MCP text state it. Strategy pages keep using it.
- **Migration**: none. **Contract**: one new route: `pnpm contracts:update`, and say so in the PR. An API key must see exactly what it sees at `/api/analytics`.
- **Expected**, prototype against now: 24 ms instead of 309 (analytics and deposits), 238 ms instead of 3,297 at ten times. A Home load holds the engine for about 0.13 s
  instead of 0.42 s. With the optional blocks on, two more analytics reads (256 ms) disappear. Proof: `measure.mjs` with the route added to `PATHS`, and the
  sum of `volumeUsd` equal to the seed's `truth.live.usd`.
- **Tests**: `portfolio.test.ts`: live and paper on one day give only live; only paper gives `mode: "paper"`; a sale by hand adds a fee but no buy; a conversion the same; the
  days' sum equals the portfolio's `boughtUsd`. Deposits: simulated, ignored and `lane:` ones are out, and 501 are all counted. `home-stats.test.ts`: sums by period.
- **Risk**: the owner sees a smaller total where there were paper buys or sales. That is the fix; name it in the PR.
- **Two differences stay**: money a strategy keeps in stablecoins is in the portfolio as cash but is not a purchase here; and a buy without a recorded cost,
  which the portfolio takes at the price of its day, counts here as a buy of $0.
- **As built, unlike the text above**: the sale rule is `SOLD_BY_HAND` in `db/store.ts`, and a sale that failed is not a failed buy either. A deposit refreshes only
  the daily answer: it changes nothing in the rest of analytics. `periodDeposits` stayed as a short sum over the days. `FeeSpend` needs no cut, it goes by month.
  The text `home.stats.notLoaded` went too. When the answer fails, the deposits figure shows a dash with the others.

### Step 3. The overview reads one day, not all failures (built)

- **Change**: in `/api/overview` (`routes-admin.ts:239`) `failed24h` reads `FROM executions INDEXED BY executions_created WHERE status = 'failed' AND created_at >= ?`.
  Add `AND mode = ?` with `s.tradingMode` to `volume24hUsd` and `fees24hUsd`: they are printed beside that mode.
- **Migration**: none. **Contract**: same shape; the two sums now count one mode, which changes the MCP overview's text.
- **Expected**: `/api/overview` 34 to about 12 ms at ten times, no visible change at one year. Proof: `measure.mjs`.
- **Tests**: the query's plan in `db-performance.test.ts`, beside the others; paper and live fees on one day in the overview.
- **Risk**: low. The index is a migration's own, so `INDEXED BY` can't miss it.

### Step 4. Slow reads are written down (built: `noteSlowReads`, event `api.slow`)

- **Problem**: nobody knows what these reads take on the Pi, and the next decision rests on it.
- **Change**: a second `onResponse` hook in `api/http.ts`: a `GET` under `/api/` that took over 500 ms (`reply.elapsedTime`) is logged with `bus.logThrottled`, key
  `slow:<route pattern>`, once an hour, level `info`, with the route's pattern and the milliseconds. Never the query or the parameters. Leave `/api/stream` out.
- **Migration**: none. **Expected**: at most one row an hour for each slow route. The log keeps its cap of 50,000 rows.
- **Tests**: a slow route logs once for two calls; a fast one and the stream log nothing.
- **Risk**: low. The time includes waiting for the event loop, which is what the owner feels.

### Step 5. The failed-buys line stops pushing Home down (built)

- **Change** (`attention-notice.tsx`): while `failed.isPending`, `failed24h > 0` and nothing was marked seen in the last day (`Date.now() - seenAt > 86_400_000`), render a
  `Skeleton` as high as the one-line notice instead of `null`.
- **Migration, contract**: none. **Expected**: the 74 px shift goes. Proof: `home.mjs --cpu=4 --net=4`, layout shift under 0.1; look at 1440 and 360 px.
- **Tests**: a component test for pending, seen today and no failures.
- **As built**: the place is as high as the line is, 52 px, and 128 px on a phone, where the buttons are under the text.
- **Risk**: when all failures turn out to be seen, the space closes again. The one-day condition makes that rare.
- One of the four slowed traces also had a 0.47 shift from the setup list coming late (44 px). An owner who finished setup has no list; measure again before touching it.

### Step 8. A buy counts on the day it went through (built)

- **Decided 2026-12-29**: the owner left the choice to the engineers. The day it went through: that is when the money was spent and the asset was held.
- **Change**: migration 35 adds `executions.confirmed_at`, written once by `Store.patchExecution` when the status becomes `confirmed`. Rows from before stay empty and count
  on the day they were planned, so no total by day that was shown before moves. `BOUGHT_AT` (`db/store.ts`) is the one rule, and `executions_bought` goes by it.
- **Who reads it**: Home's days, analytics (days, ranges, strategies), the portfolio's history and the order of its replay, the first day prices are asked for, the bars of the bot's
  picture. The bot's daily summary already went by the time a buy ended. Failed buys keep the planned day; so do the daily limits, which are a rule about spending.
- The time is when the server saw the confirmation: after an outage it is later than the block's.
- **Not by this day**: the overview's figures of the last 24 hours and the order of Activity, which goes by when an operation began.

### The opening picture waits for the data (built)

- **Decided 2026-12-29** by the owner: it stays, and the data are to be ready when it leaves.
- Two seconds at least, about six at most (`lib/opening.ts`). In between it waits while a query on screen has no first answer yet or a page's file is on its way. It leaves at the first
  request that fails, and the sign-in screen has nothing to wait for. With reduced motion it is a still picture, as before, and goes without a fade.
- A page that reads the chains' nodes (Wallets) may keep it up to the limit.

### Only when a number asks for it

- **6. Keep the purchases in memory between reads.** When step 4 shows `/api/portfolio` over 1 s on the Pi. `readTrades`, `countBuys` and `keptCash` would keep their rows per mode
  until the store writes a confirmed buy, a batch's plan or a token's decimals (a counter in `Store`, raised in those methods). At ten times that
  takes away about 1.1 of 1.4 s. The risk is a write that forgets the counter and leaves a wrong number on screen, so not before it is needed. A summary table has the same risk and a
  migration on top.
- **7. Empty dollar fees.** Count first: `SELECT COUNT(*) FROM executions WHERE fee_usd IS NULL AND CAST(fee_native AS REAL) > 0`. If it is more than a handful, fill them from
  the coin's close of that day in `price_days`, marked as estimated.

### Not worth doing

- **Splitting the quote and transactions off `executions`**: the hot reads use covering indexes and never open them. `docs/PERFORMANCE.md` sets the line at about 1 GB: years away at this rate.
- **Activity feed** (52 ms): not on Home, and an index alone was tried. Look again if step 4 names it.
- **One request for the 14 tokens**: under 1 ms each on the server; they waited behind analytics, which step 2 removes.
- **One language in the first script**: about 60 of 458 KB, and the opening picture hides it (`docs/PERFORMANCE.md`, item 8).
- **ETag, response cache, larger page cache, ANALYZE**: rejected before with measurements; nothing here speaks against that.
