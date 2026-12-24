# MCP: more capabilities, stricter rules (#68)

## MCP over HTTP, 2026-12-24

`main.ts --http` serves Streamable HTTP at `/mcp` (setup and limits: [apps/mcp/README.md](../../apps/mcp/README.md)). Decisions:

- **No sessions.** The SDK's `createMcpHandler` (2.6.0, its installed sources and Context7 read 2026-12-24) builds a server for every request, for
  both protocol versions. Each gets its own client with the key of that request, so one agent's key, tools or cache can't reach another's.
  Building it takes 1.3 to 1.9 ms (measured), so there is no cache to get wrong.
- **The process holds no key.** The engine is asked about a request's key (`/api/whoami`) before the server is built: none or an unknown one is 401.
  `DIVERSIFY_API_KEY` is never a fallback; when it is set, a warning says so. No owner session and no cookie passes. The engine decides every call.
- **Flags, not variables**, turn it on and open it: an environment inherited from elsewhere can't. An argument it doesn't know stops the start.
- **Loopback** unless `--allow-remote`. `Host` and `Origin` are checked against the names allowed. No CORS and no OAuth: browsers are not clients,
  and a key is the only credential the engine knows.
- **The public door** (`--door`, ADR 0023) is the exception: there the program is an OAuth server for two pinned apps and takes only keys made for the internet.
- **Bounds** per key as well as in all, so one agent can't take every place. `emergency_stop` sent by itself takes none.
  Before a request says what it is (a header or a body on its way, an idle connection) newcomers aren't refused: the oldest one makes room.
  A flood of new connections can still crowd a stop out; the ways to stop that don't use this server (panel, CLI, Telegram) stay.
- **A client that is gone** before its call began gets nothing done, but for `emergency_stop`. A call that began is finished.
- **Batches** (clients from before 2026): at most one key's places, and never with `subscriptions/listen`, which is cut when the program ends.
- **A write under way is finished** when the process stops, also when its client is gone: as over stdio (`src/transport.ts`).
- **Engine not reachable**: the read tools are listed and a call answers with the usual network error and its next step, not with a 401 that would
  read as a bad key.
- **Docker**: an opt-in compose profile. The engine checks `Host`, so its container name goes into `DIVERSIFY_ALLOWED_HOSTS`, by the owner.

What an agent met on the way from an empty engine to a repaired strategy (the simulator, over HTTP), and what changed. No tool was renamed or removed:

- `prepare_run` and `fund_strategy` read `amount` in base units while other tools read whole tokens: "50" became $0.00005. `unit: "token"` says which;
  the default stays, and answers give both. An amount that can't be converted is refused before anything is sent.
- `get_run_status` takes `waitSeconds` (up to 45), like `get_owner_answer`, in place of asking again and again.
- Answers carry what the next call needs: a new strategy's address and wallet, the ids of the buys `run_strategy_now` queued, a deposit no pot took.
- Refusals that said only what is wrong now have a `nextAction` (`kill_switch`, `strategy_disabled`, `nothing_to_do`, `returned_to_pot`, `in_use`,
  `live_disabled`). The engine's own advice wins.
- `set_strategy_enabled` said it spends future deposits; it also spends those missed while off.
- The 90 tools' descriptions and input schemas grew from 114.4 to 115.1 KB.

## Review of 2026-12-21: sending, portfolio, a `full` scope

Built (decision: [ADR 0009](../adr/0009-full-api-key-scope.md)). Where the older text below differs, this section holds.

- **Protocol and SDK, checked 2026-12-21.** The current specification is still `2026-07-28`
  ([changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)). SDK v1 (`@modelcontextprotocol/sdk`, installed
  1.32.2, latest 1.32.3) implements up to `2025-11-25` and will not get the newer version; v2 (`@modelcontextprotocol/server` 2.6.0)
  does, and v1 receives only bug and security fixes. **Since 2026-12-23 this server runs on v2** and serves both versions over stdio
  (`serveStdio`: the client's first message picks one). `test/protocol.test.ts` starts the real process and speaks each.
- **An unknown argument is refused, never dropped.** An agent that passed `enabled: true` to `create_strategy` used to be told the
  strategy was created and could believe it was on. The tool checks its own arguments (`defineTool`), not the SDK: the answer then has
  a code and the next step. `tools/list` says `additionalProperties: false`. The same goes for a field
  inside a nested object (`gasTopUp.enbled`), in the list and in the answer, which names the fields that object takes.
- v2 answers a call of a hidden or unknown tool with a JSON-RPC error (`-32602`), where v1 gave a result with `isError`; the server's instructions say
  to call `get_permissions` then.
- v2's stdio transport drops calls still running when stdin ends. `src/transport.ts` passes the end on once every request is answered: a
  script that pipes requests in gets its answers, a write's included.
- The newer version keeps no session state and has servers hand out handles that the client passes back as arguments. The
  preview's confirmation and the idempotency key work that way already, so sending does not depend on the protocol version.
- **Compared with the panel and the HTTP API**, these gaps are closed:

| Tool | Scope | Closes |
|---|---|---|
| `get_portfolio` | read | balances, free money, cost, value, PnL and weights took a call per wallet and one for analytics |
| `get_strategy_funding`, `fund_strategy` | read, admin | wallet money into a pot |
| `manage_execution` | admin | retry, cancel, release a buy: one tool, not three |
| `list_executions` filters | read | kind, chain, strategy, wallet, paging |
| `get_convert_status` | read | how a conversion went |
| `get_books_status` | read | whether the books agree, and what is stuck, from the engine's scheduled check |
| `get_error_report` | read | what keeps failing, per strategy, with suggested fixes; `lookup_error_code` also searches by number and words |
| `preview_send`, `send_assets`, `execute_convert` | full | sending |

- No tool was renamed or removed: configured clients keep working. `preview_convert` now also returns the `confirmation`.
- The guide says which tools a job takes; prompts `rebalance` and `send_assets` are new.
- Left out: the activity feed (`list_executions` and `get_activity_trace` give the same facts), renaming a wallet, and a manual trade
  tool (`execute_convert` with `self` swaps with a preview and bounds).
- The proposal "Owner confirmation" at the end is still open. For sends the owner chose bounds on the server instead.

# Review of 2026-12-18

Status: design, 2026-12-18. Read tools, resources, prompts, annotations, error codes and the API-key audit are built in the same
branch; the owner-confirmation part waits for the owner's decision (end of this file, and `docs/tasks/QUESTIONS.md`).

## Sources checked (2026-12-18)

- Specification, current version `2026-07-28`: <https://modelcontextprotocol.io/specification/latest>,
  [versioning](https://modelcontextprotocol.io/specification/versioning),
  [tools](https://modelcontextprotocol.io/specification/latest/server/tools),
  [resources](https://modelcontextprotocol.io/specification/latest/server/resources),
  [prompts](https://modelcontextprotocol.io/specification/latest/server/prompts),
  [authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization).
- TypeScript SDK in use on that day (since 2026-12-23: v2, above): `@modelcontextprotocol/sdk` 1.32.2 (its `LATEST_PROTOCOL_VERSION` is `2025-11-25`; it negotiates down
  with clients). Docs: Context7 `/modelcontextprotocol/typescript-sdk` at 1.32.2, and the SDK's own `spec.types.d.ts`.

What matters here:

| Topic | Rule | Here |
|---|---|---|
| `inputSchema` | JSON Schema object; no parameters: `{type: object}` | zod shapes, converted by the SDK |
| `outputSchema` | optional; when given, `structuredContent` MUST conform; text SHOULD also carry it | new tools declare one; the SDK validates every non-error result against it |
| Annotations | hints only, untrusted unless the server is trusted. Defaults: `readOnlyHint` false, `destructiveHint` true, `idempotentHint` false, `openWorldHint` true | every tool sets all four explicitly (a test checks) |
| Errors | input validation and execution failures are tool results with `isError: true` (the model can fix them); unknown tool or malformed request are JSON-RPC errors | `isError` + `structuredContent.error` with a stable code, a DVF code where one applies, `retryable`, `nextAction` |
| Resources | `resources/list`, `resources/read`, templates (RFC 6570); unknown resource is `-32602` | guide, error-code catalog, strategies, baskets |
| Prompts | user-controlled; `prompts/get` with arguments | design, review, diagnose a failure, review lanes |
| Authorization | OAuth applies to HTTP transports only; a stdio server SHOULD take credentials from the environment | stdio, `DIVERSIFY_API_KEY`; over HTTP (above) each client's key; scopes are the server's |
| `tools/list` | may differ by the authorization presented | tools above the key's scope are hidden |

## What exists

`apps/mcp` is a stdio client of the HTTP API (no keys, no database, no chain access). About 70 tools, one guide resource, two
prompts. Every result has a text summary and `structuredContent`; third-party text is marked untrusted. The server decides what a
key may do (`apps/server/src/api/http.ts`): scopes `read` < `control` < `admin`, an `OWNER_ONLY` list no key passes, and
`requireOwner` in routes. New keys default to `read` in the panel.

## Gaps

1. The panel shows things the MCP can't read: a strategy's lanes (wallet per chain, pot and what is owed per lane), lane
   transfers (bridge operations) and what can be bridged, the error-code catalog, the next deposit's split, a batch's money path,
   a basket's edit history.
2. No `outputSchema` anywhere; the shape of `structuredContent` is implicit.
3. Annotations: tools that sign transactions (`run_strategy_now`, `execute_run`) say `openWorldHint: false`.
4. Tool errors carry the API's code (`plan_changed`, `vault_locked`) but not the public DVF code.
5. A `read` key still sees every write tool in `tools/list` and learns of the refusal only by calling.
6. Writes made with an API key leave no common audit trail (the vault and settings keep their own `*.audit` events).
7. "Confirmation" of a money-moving step is the agent's word: `confirm_run` with `acknowledgeLive` trusts the agent to have
   asked. Nothing proves the owner saw it.

## Plan (this branch)

- **Read tools** (scope `read`, `READ_ONLY`): `list_strategy_lanes`, `list_lane_transfers`, `get_lane_transfer`,
  `get_cross_chain_capabilities`, `lookup_error_code` (offline: the catalog and the classifier from `packages/shared`),
  `preview_next_split`, `get_activity_trace`, `list_basket_changes`. Each with an exact `outputSchema`.
- **Resources**: `diversify://guide` (existing), `diversify://error-codes` and `diversify://error-codes/{code}`,
  `diversify://strategies`, `diversify://strategies/{id}`, `diversify://baskets`. JSON for data, markdown for the guide.
- **Prompts**: `diagnose_failure` (a DVF code or an execution id), `review_lanes` (a strategy).
- **Errors**: `structuredContent.error.dvfCode` and the code's title and action in the text when the failure maps to one
  (never `DVF-GEN-000`).
- **Annotations**: a `SPENDS` preset (`openWorldHint: true`) for the tools that sign; a test that every tool states all four hints
  and that read-named tools are read-only.
- **Scope-aware listing**: each tool states the least scope the server accepts. At start the MCP reads `/api/whoami` and disables
  the tools above the key's scope; if the server is not up yet, only `read` tools are on until `get_permissions` succeeds. The
  server still decides; hiding only saves the agent a refused call.
- **Audit**: the server logs every API-key request that is not a read (`apikey.audit`, category security): key id, scope,
  method, route, ids, status. Bodies are not logged (they may carry addresses and amounts the event log doesn't need). A key's
  repeated refusals fold into one row with a count; these rows have their own cap (10,000), so a flood never pushes out the
  vault's, sign-in's or settings' audit entries; a key below `admin` sees only its own rows (`/api/events` and the stream).
- **Untrusted text** is flagged in `structuredContent.untrusted` as well as in the text.
- **No retry advice for a write that may have gone through**: a timeout, lost connection or 5xx on a non-idempotent write
  (`run_strategy_now`, `prepare_run`, ...) answers `retryable: false` and "read the state first".
- **Transfers list filtered on the server** (`GET /api/crosschain/bridges?open=true&strategyId=`), before its 200-row cap.
- **Agent rules** at the top of the guide resource and in `apps/mcp/README.md` (a test keeps them equal).

Still not covered, deliberately: the activity feed and funding sources (the panel's lists; `list_executions`, `list_deposits` and
`preflight_strategy` give the same facts), and `outputSchema` on the older tools (their data is the API's own schema; adding them
one by one is safe, all at once is a large diff).

## Permission model

| Action | Who | How it is enforced |
|---|---|---|
| Read anything, quote, preview, dry runs | any key (`read`) | server: GET and the read POSTs in `apiKeyAllowed` |
| Strategy on/off, emergency stop on | `control` | server |
| Configure baskets, strategies, settings; one-time runs; run a pot now | `admin` | server; audited (`apikey.audit`) |
| Live mode, cross-chain switch, bridges and lane-transfer recovery, withdrawals, convert and send, address book, keys, vault, providers, primary wallets | owner only, in the panel | `OWNER_ONLY` / `requireOwner`: 403 for every key (money rule 2) |
| Transfer between the owner's wallets | agent asks (`request_wallet_transfer`), owner approves in the panel | existing transfer requests |

Money rule 2 holds: no key scope turns on live trading or cross-chain transfers, and nothing in this branch adds a route an API
key can reach that moves money.

## Owner confirmation for money and settings (proposal, not built)

The task asks that anything that moves money or changes settings needs the owner's explicit confirmation. Today an `admin` key
can, without the owner seeing it: `run_strategy_now`, `prepare_run` → `confirm_run` → `execute_run` (in live mode too, the agent
sets `acknowledgeLive`), `close_strategy` (moves a pot), `update_settings`, `update_strategy`, `replan_strategy` (apply).

Proposal: **action requests**, the transfer-request pattern made general.

1. A gated route called with an API key does not act: it stores a pending action (kind, the exact request body, the hash of the
   plan it would run, the key id, expiry 15 min) and answers `202 {actionId, status: "pending_owner"}`.
2. The owner sees it in the panel (and Telegram), with the plan in plain words, and approves or rejects. Approving re-checks
   everything (mode, kill switch, the plan hash) and runs the same code path the owner's own click runs.
3. The MCP polls `get_action_status`. The tool says "waiting for the owner", never "done".
4. Both decisions are `apikey.audit` events.

Which actions to gate is the owner's decision:

- A. Gate only what spends in live mode (`execute_run`, `run_strategy_now` when live). Paper stays as today.
- B. A plus every settings change (`update_settings`, `update_strategy` on an enabled strategy, `close_strategy`, replan apply).
- C. Every `admin` write.

Recommendation: B. Paper runs and drafts stay fast for designing with an agent; anything that can spend real money or change
limits waits for one tap. The `control` scope (on/off, emergency stop) stays immediate: stopping must never wait.

Risks: an agent loop that expects an immediate result (the tool must say clearly that it waits); a pending action approved
after the world changed (approval re-checks the plan hash, as `execute_run` does today); notification noise (one Telegram
message per request, collapsed when several arrive).
