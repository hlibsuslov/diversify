# Agent platform: diversify run by independent AI agents

Status, 2026-12-24: the streams below are built, reviewed and merged. Written against the merge
of #128, #129, #131 and #132. The owner's order, 2026-12-24: the engine must be fully operable by an AI agent through MCP and the CLI
(strategies, baskets, buys, spending); we build the platform, not the agents.

It joins three designs that stay valid and are not repeated here: [agent-workbench.md](agent-workbench.md) (portfolio, checks, proposals),
[cli.md](cli.md) and [refactoring.md](refactoring.md). Where they differ, the newer decision below holds.

## Goal

Any agent, on any client, connects with a key the owner made for it, and inside the bounds of that key works alone: finds assets, makes and
checks baskets, makes and tunes strategies, funds and runs them, watches the buys, repairs what failed, reports. The owner sees per agent what
it did and spent, and stops one agent without stopping the others.

## What stays the owner's

The money rules of `AGENTS.md` do not change. No key of any scope turns on live trading, moves money between chains, adds a recipient, makes a
key, raises its own bounds or opens the vault. An agent spends inside a mode the owner already turned on. Everything below narrows a key or
makes an allowed action easier; nothing widens one.

## Where we started (before these streams)

| Need | State |
|---|---|
| Read everything, make baskets and strategies, fund, run, retry | built: MCP tools, each a CLI command |
| Spend by a key | built: `admin`, `full` (ADR 0009), with one daily limit for buying and one for sending, **shared by all keys** |
| Several agents apart from each other | missing: any `admin` key may edit every strategy and use up the shared limit |
| Connect a client that can't start a process | built 2026-12-24: MCP over HTTP ([mcp.md](mcp.md)) |
| A basket checked before it is saved | `check_basket` (agent-workbench, PR 8) |
| A setup as a file: review, repeat, copy | missing |
| Flexible timing | hour, day, week, one time of day in UTC; per deposit; by size |
| Fast buys | Solana measured and parallel (ADR 0015, a switch); Ethereum plans an approval per buy and has no headroom |

## Workstreams

Each has one agent, a git worktree and files of its own. A stream ends with tests, its docs and a review by somebody who did not write it.

### 1. Bounds of one key (server, ADR 0020)

A key may carry bounds, all optional, all checked on the server, all on top of the limits shared by keys (ADR 0009 keeps those as the ceiling):

- `strategies`: the only strategies it may change, fund or run; one it creates joins the list. A basket is writable only when every strategy
  that uses it is in the list. Settings and other global writes are refused.
- `dailyBuyUsd`, `dailySendUsd`: its own part of the shared daily limits.
- `expiresAt`: after it the key is refused like a revoked one.

A bounded key is default-deny: a write route nobody classified is refused, and a test sorts every route. Existing keys have no bounds and work
as before. `GET /api/whoami` tells the agent its bounds and what is left today, so it plans instead of running into refusals. Widening a bound
needs what creating the key needs; narrowing needs the session only.

### 2. MCP

- Streamable HTTP beside stdio, a mode of the same process, off unless started: loopback by default, every request carries its own
  `Authorization: Bearer` key, `Origin` and `Host` checked. It is a client of the HTTP API like stdio, so it holds no right of its own.
- Results that save a call: limits left, what to do next, the ids a following tool takes.
- How to connect each common client, tested against the real process.

### 3. CLI

- A setup as a file: `export-setup`, `plan <file>`, `apply <file>`. Baskets and strategies by name; the plan shows the difference; apply sends
  the same requests as the single commands, in order, and is safe to repeat. New strategies are created switched off unless the file and the
  key both allow it. Nothing is deleted by leaving it out of the file.
- `check` for cron (exit code), `--csv`, `--ids`, profiles (one per engine or agent), `docs/CLI.md` from the registry.

### 4. Buys: fewer refusals, less waiting

Option A of [evm-small-buys.md](evm-small-buys.md), which only makes a plan stricter: the approval counted once per batch, headroom for a fee
that rises between plan and buy. Then what the timings show: reads that wait for each other without a reason. No signing, resending, expiry or
limit rule changes; simulated numbers before and after.

### 5. Flexible schedules (ADR 0021)

`interval` learns: several weekdays, several times of day, every N days or weeks, days of a month, and a time zone (daylight saving included).
A saved schedule reads back and runs as before. Only *when* a pot is spent changes, never how much of it or at what price. Buying more when the
price is low is a money rule of its own: described in the ADR as a proposal, not built until the owner decides.

### 6. Routes in parts, and `check_basket`

Wave B of the refactoring, PR 8: `routes-strategies.ts` (one function of 1,092 lines) split without a change of behaviour. Then, in commits of
their own, `validateBasket` in a form that stores nothing, `POST /api/baskets/check` and the tool `check_basket`.

### 7. Known bugs and an audit

`preflight-strategy` finds no blocker for a wallet without coins for fees; that failure has only the general code DVF-GEN-000; `simulate-deposit`
answers `simulated: false`; `wait-records.test.ts` needs the network; two tests of `wallet-pool.test.ts` fail on Node 24, which `engines` allows.
Then the statements of the docs against the code. Each fix has a test that failed before it.

### 8. Checks

A failing server test is named in the CI log (the blob reporter hides it); the checks can be started by hand for a branch without a pull request.

## Order

1. The open pull requests, merged and tested as one tree.
2. Streams 1 to 8 at once. They meet in three files (`packages/shared/src/api.ts`, `db.ts`, the contract snapshots); snapshots are written once,
   after merging, never by a stream.
3. One integration: all tests, the panel's e2e, a scenario from an empty engine to a confirmed buy driven through MCP over HTTP and through the
   CLI, with a bounded key, on the simulator.
4. An independent review of streams 1, 2 and 4, which touch rights and money.

## Next, not in this round

Proposals (agent-workbench PR 9 to 12; ADR 0018 is reserved, not written), history of any asset and comparison (PR 6, 7), history check
(PR 13, 14; ADR 0019 is reserved, not written),
webhooks for agents that sleep between events, waves C to E of the refactoring, OAuth for hosted clients that can't send a key.

A version check on edits: `PUT /api/strategies/:id` and baskets take the last write, so `update_strategy` (read, merge, write back, `enabled`
included) can undo a change made in between. `diversify apply` only narrows that window. The version belongs to the proposals, which need it too.

An analysis of what is missing beyond this plan (2026-12-24, in Russian): [2026-12-24-ai-agents.ru.md](../research/2026-12-24-ai-agents.ru.md). It
asks for proposals, a ledger per key with events, and runs of a real agent before anything else on this list.

## Decisions for the owner

| # | Question | Until answered |
|---|---|---|
| 1 | Buy more when an asset is under its average price (a multiplier, from a reserve kept in the pot)? | not built |
| 2 | Wait for cheaper gas on Ethereum, at most how long? | answered: at most 12 h, off by default ([ADR 0025](../adr/0025-wait-for-cheap-ethereum-gas.md)) |
| 3 | Reach MCP over HTTP from outside the home network? | own machines connect over SSH ([connect.md](connect.md)); hosted apps have a public door of their own ([ADR 0023](../adr/0023-a-public-door-for-hosted-apps.md)) |
| 4 | Should a new `admin` or `full` key have bounds by default? | no: offered, not required |
| 5 | Must the server check the owner's approval before a bounded key enables a strategy or edits an enabled one? | no: a rule for the agent only |
| 6 | Do scheduled buys of a key's strategies count towards its daily limit? | no (ADR 0009, 0020) |
