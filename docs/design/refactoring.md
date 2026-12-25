# Refactoring without a change of behaviour

Started 2026-12-23 on `main` `0925479`. The owner's brief: the code gets easier to change, the program works exactly as before. **If behaviour
changed, it was not a refactoring.** A bug found on the way is written down under [Found](#found) with a way to see it, and fixed in a pull
request of its own.

Behaviour is everything seen from outside a function that others rely on: HTTP routes, their schemas and error codes; MCP tools, resources and
prompts; tables, columns, settings keys and the keys inside `params`; texts; the order and number of requests to chains and providers; which
transactions are signed, and when.

## Where it is heavy

Measured on `0925479` with Biome 2.6.11 (`noExcessiveCognitiveComplexity`, `noExcessiveLinesPerFunction`, `noImportCycles`), sources only.

| What | Number |
|---|---|
| Functions of complexity over 25 / 50 / 100 | 188 / 46 / 10 |
| Functions longer than 120 lines, as Biome counts them | 58 |
| `noImportCycles` warnings, server | 84, in one knot of 28 files |
| `noImportCycles` warnings, panel | 8, between components: nothing is read while the modules load |
| Imports from `tokens` and `market` up into `engine` | 7 files (4 besides the ones of types only) |
| SQL outside `db/` (`.prepare(`) | 159 places in 50 files |
| Panel components nobody uses | 6 |

| Function | Complexity | Lines |
|---|---|---|
| `scheduler.ts` `planFree` | 174 | 301 |
| `convert-preview.ts` `planConvert` | 174 | 299 |
| `executor.ts` `prepareBuy` | 155 | 399 |
| `strategy-dialog.tsx` `Editor` | 152 | 499 |
| `order-guard.ts` `assertSafeOrderTransaction` | 131 | a guard: not touched |
| `buy-checks.ts` `checkQuote` | 122 | |
| `scheduler.ts` `commitBatch`, the function inside | 121 | |
| `stuck.ts` `stuckOperations` | 112 | |
| `executor.ts` `track` | 86 | |
| `routes-strategies.ts` `registerStrategyRoutes` | | 1092 (200 after PR 8) |
| `tools.ts` `readTools` (MCP) | | 543 |
| `basket-dialog.tsx` `Editor` | 63 | 541 |

There is little to win elsewhere: 0.17% of the lines are repeated, and the tests cover 93.5% of the server's lines.

## Not touched

The guards (`order-guard.ts`, `swap-guard.ts`, `uniswap-guard.ts`, `kyber-guard.ts`, `relay/checks.ts`), `vault/`, `hd.ts`, `webauthn.ts`,
migrations, generated and data files (`vault-abi.ts`, `funds-snapshot.ts`, `error-codes.ts`, `en.ts`, `uk.ts`, fixtures), the `ACCRUE_*` names
(until 0.4.0), and the money rules of `AGENTS.md`. A comment that says why moves with its code.

## The safety net

| What | How | Catches |
|---|---|---|
| Contracts | `apps/server/test/contracts`, `apps/mcp/test/contracts`, part of `pnpm test` | a route, schema, error shape, scope of a key; a tool, resource, prompt; a table, index, settings key, key of `params` |
| Behaviour | `pnpm behavior origin/main HEAD` | a different step, order, row, answer or number of requests |
| Speed | `pnpm speed origin/main HEAD` | more than 5% slower, beyond the spread of the runs |

**Contracts** are written by `pnpm contracts:update` and nothing else (vitest's `-u` leaves them alone). A refactoring never runs it.

**Behaviour** (`scripts/behavior/`) runs 15 scenarios on two versions, each in a git worktree, and compares all tables, every database write and
chain call in order, the event log, the API's answers and the number of requests. The scenarios use only `createApp`, `buildServer`, the HTTP
API and the simulator chain, so code can move under them. The clock is simulated, random numbers are seeded, there is no network. Chains
answer at once, evenly, or unevenly: each scenario runs with all three, because a race shows only in one of them. Random ids and hashes may be
numbered by their first appearance; nothing else is left out, and a run that is the same only after numbering is marked `same*` and needs a reason.

| Scenario | What happens |
|---|---|
| `deposit` | deposit, batch, buys, confirmation, a share kept in cash |
| `savings` | a pot under its minimum, then enough |
| `caps` | the daily caps of everything, a strategy and API keys; two buys at once; the next day |
| `stops` | emergency stop before and after the quote, the signature and the send |
| `vault` | locked between a quote and its signature |
| `fates` | a transaction lands, reverts, expires, is refused, is silent for an hour and then lands |
| `restart` | the process dies after each of the 118 writes of a batch with forwards, one run each; every step is done once |
| `edits` | basket and strategy edited while they are planned with |
| `gas` | too little coin for fees, bought first; none at all |
| `setAside` | a token set aside, its alternative, a share that waits |
| `delivery` | forwards, direct delivery, a sweep, a recipient removed from the address book |
| `runs` | a one-time run, each step repeated |
| `moves` | convert, send and withdraw, each request repeated |
| `closing` | strategies closed with money, without, and during a buy |
| `lanes` | a basket on two chains, a transfer approved, a restart while it is under way, a refund |

`scripts/behavior/` takes one function that is not HTTP: Relay's order hash (`chains/relay/order.ts`), to forge an answer the guards accept.

### The net was tested with bugs put in on purpose

| Bug | Caught by |
|---|---|
| `sizeTrade` awaited, or an `await` between it and its reservation | `caps`: $225 spent of a $150 cap |
| `SkipError` handled before `DeferError` | `caps`, `delivery`, `gas`, `setAside` |
| The old row kept instead of the one `save()` returns (after an approval) | every scenario |
| The same after a signature | nothing: `broadcast` reads the rows again, so it changes nothing |
| The emergency stop not checked at the last look, before the first send, or when a step starts | `stops`, each of the three |

### Speed on `0925479`

Median of three runs on a 4-core cloud machine, 2026-12-23. The spread is what two runs of the same code differ by.

| What | Median | Spread |
|---|---|---|
| A batch of 20 buys on the simulator | 2,264 ms | 3% |
| Its processor time | 309 ms | 23% |
| `GET /api/portfolio`, 10,000 operations | 78 ms | 6% |
| `GET /api/overview`, 10,000 operations | 0.8 ms | 50% (0.4 ms) |
| Start of the process | 934 ms | 25% |
| Memory after the start / after the reads | 187 MB / 310 MB | 3% / 1% |

## Wave A: before and after

| What | Before | After |
|---|---|---|
| `noImportCycles` warnings, server / panel | 84 / 8 | 0 / 0, an error from now on (types don't count: `import type` of `App` still points up from `engine`) |
| Files of the lower layers that import `engine` | 7 | 0 |
| Panel components and exports nobody uses | 6 and 32 | 0 |
| Unused dependencies | `next-themes` | none |

What moved, so that the arrows point down:

- `api/request.ts`: what a route needs of a request (`requireOwner`, `requireAdmin`, the session cookies). `api/http.ts` puts the routes
  together and decides which key may call which.
- `lib/http-error.ts`: `HttpError`. The engine's free balance refuses with it, as before, so it is below both.
- `engine/residuals.ts`, `engine/wallet-balances.ts`: what is free on a wallet. `api/fee-reserve.ts`, `api/trade-quote.ts` and
  `api/vault-status.ts`: what several routes share.
- `chains/coins.ts`: stablecoins and wrapped coins. `db/events.ts`: the event log. `tokens/pricing-check.ts`: the names of a stock buy's checks.
- Panel: `features/activity/route-name.tsx`, `features/strategies/strategy-sections.ts`.

Kept although nothing calls them: `scripts/build-bot-glyphs.mjs`, `apps/web/scripts/capture-screens.mjs` and
`apps/server/test/fixtures/v0.2.0/generate.ts`, run by hand; the parts of `components/ui` that come with their component; the messages
in `en.ts` and `uk.ts` that only removed components showed. An `export` only its own file needs goes when that file is changed anyway.

Checked on `e12beb4`: 43 runs of the behaviour comparison without a difference, contracts untouched, 341 of the panel's e2e scenarios passed,
coverage above every threshold. Speed is within the spread, except one number: the process holds about 10 MB more after its start (188 MB
before, 197 MB after, 14 runs each, the ranges don't overlap), since `http.ts` was split. After a garbage
collection the live memory is the same (48.8 and 48.9 MB), and after the reads both hold 308 MB: modules load in another order, so the heap
grows at another moment.

## Rules that keep it so

`biome.jsonc` makes `noImportCycles` and `noFloatingPromises` errors. `apps/server/test/code-rules` checks the rest, with every exception in
its `exceptions.json`:

| Rule | Exceptions today |
|---|---|
| `lib`, `chains`, `db`, `tokens`, `market`, `vault` import neither `engine`, `api`, `notify` nor `app.ts`; `engine` imports neither `api` nor `notify` | none |
| `sign` and `broadcast` are called in `executor.ts` (two and one) and `bridge.ts` (one and one); a key is opened there and for the bot's token; the chain drivers alone sign and send bytes | a count per file |
| A function's complexity is at most 25 | 221, each with its number, which may only go down |
| A function is at most 120 lines, a panel component 250 | 51, each with its number: it may not grow |
| No `biome-ignore` for these rules | none |
| No line compares a chain with `"ethereum"` or `"bsc"`, or lists two of the mainnets: a chain's facts are rows (`docs/design/new-chains.md`, Phase 0) | 6 lines in 5 files, a count per file |

The list was written again once, on 2026-12-24: #128 and #132 were made beside these rules and merged after them (33 more hard functions and 5
more long ones, nearly all of the CLI).

The test also fails when an exception is no longer needed or its complexity is lower now: then the line goes or gets the new number. Nothing is
added to the list for new code.

## Rules of a pull request

One action: a move, a split, a rename or a simplification. A move is a commit of its own (`git diff --color-moved` shows it), and its hash goes
into `.git-blame-ignore-revs`. Up to 400 changed lines of logic. Tests keep their expectations, only import paths change. Never weaken a test,
lower a coverage threshold, add an exception to the linter or update a contract. Before review: `pnpm ci:lint`, `pnpm -r typecheck`,
`pnpm -r test`, `pnpm behavior origin/main HEAD`, and the panel's e2e when it or a contract is touched. A reviewer who did not write it gets the
diff and the traps below.

### Traps

- **Blocks without `await`** hold a limit or an "all or nothing": `sizeTrade` in `prepareBuy`; `key-buys.ts`; `routes-trading.ts` (orders by
  keys, groups); `routes-baskets.ts` and `routes-strategies.ts` (basket, strategy, wallet lease); `routes-token-accounts.ts`;
  `wallet-pool.ts`; `vault.ts`; `settlement.ts`; `stuck.ts`. They move whole and stay synchronous.
- **Decisions by the text of a message**: `/daily cap/`, `/US market closed/`, `/retry storm/`, `/closed|session/`. Until they get codes, a
  changed word is a changed decision.
- **Order**: `DeferError` extends `SkipError` and is handled first; the first failing check names the reason.
- **`save()` returns the new row.** The old one in hand is stale.
- **File paths are data** in `apps/web/test/server-text.test.ts`, `biome.jsonc` and the coverage thresholds of `apps/server/vitest.config.ts`.
- `.catch(() => null)` that looks careless is usually a decision: the reason is in the comment.

## Plan

| Wave | Pull requests | State |
|---|---|---|
| Net | 1 contracts, 2 behaviour, 3 speed | done |
| A, mechanical | 4 split `http.ts`; 5 the other cycles and upward imports; 6 dead code; 7 rules in CI | done |
| B, routes | 8 `routes-strategies.ts`; 9 actions apart from HTTP; 10 `routes-trading.ts`, `routes-admin.ts` | 8 done |
| C | 11 codes instead of words in decisions | |
| D, engine | 12 `checkQuote`, `stuckOperations`, `planConvert`; 13 `planFree`; 14 `commitBatch`; 15 `handleError`; 16 `track`; 17 `prepareBuy`; 18 `Executor`; 19 `RpcPool` | each with the owner's yes |
| E, panel, MCP, contracts | 20 to 23 | |

A wave starts when the one before it is merged. It ends when the next step would improve only a number.

## Found

Nothing here was changed.

1. **A test needs the network.** `apps/server/test/lanes/wait-records.test.ts`, "reads the same after a restart", fails on `0925479` in a
   sandbox without access to the price services (`expected undefined to be 'locked'`, three runs of three) and passes in CI. The restarted app
   in it is not stubbed. See it: run the file with the network off.
