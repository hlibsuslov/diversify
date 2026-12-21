# Error codes (#67)

Status: design, 2026-12-18. Implementation follows in the same branch.

## Problem

A failed buy or transfer reaches the owner as raw text: `Jupiter quote failed (HTTP 400): No routes found`,
`Simulation failed: ... custom program error: 0x1772`, `HTTP error (429): Too Many Requests`. The text is accurate, but it does
not say what kind of failure it is, whether waiting helps, or what the owner can do. The same failure reads differently in the
panel, Telegram and MCP, and there is nothing short to search for or quote in a report.

### Where errors arise today

| Stage | Source | What is recorded |
|---|---|---|
| Quote | `chains/solana/jupiter.ts` (`JupiterError`: status + Jupiter code), `chains/evm/kyber-api.ts` (`KyberApiError`: status + Kyber code 4008–4011), `chains/evm/uniswap-api.ts`, `chains/evm/errors.ts` (`NoRouteError`), `chains/venue.ts` (`VenueUnavailableError`) | message text in `executions.error`; class in `engine/failure.ts` (`no_route`, `not_tradable`, `quote_rejected`, `rate_limited`, …) |
| Pre-trade checks | `engine/buy-checks.ts`, `engine/pricing-policy.ts`, `engine/stock-waits.ts` | `BuyCheck.code` (`price_impact`, `premium`, `halted`, `session_closed`, `low_liquidity`, `fee_limit`, …), asset-health `code` + `reason` |
| Simulation | `chains/solana/program-error.ts` (`SwapSimulationError`: Jupiter 6001 slippage, 6014/6025 token account, 6024 funds, venue errors), EVM `execution reverted: …` (`STF`, `Too little received`, `TRANSFER_FROM_FAILED`) | `PermanentError(..., "simulation_failed")` text, asset-health `swap_*` codes |
| Signing | `vault/vault.ts` (`VaultLockedError`), `chains/solana/swap-guard.ts`, `chains/evm/kyber-guard.ts`, `uniswap-guard.ts` (a provider's transaction that contradicts the request) | text; `Watch-only wallet`, `Live trading is not enabled` |
| Sending / confirming | `chains/solana/driver.ts` (blockhash expiry, re-broadcast), `chains/evm/driver.ts` (`nonce too low`, `replacement transaction underpriced`, on-chain revert) | text; `TX_NOT_FOUND` |
| Transfer / bridge | `engine/bridge.ts` (`BridgeError` codes), `chains/relay/client.ts` (`RelayError`: kind + Relay `errorCode` such as `AMOUNT_TOO_LOW`, `NO_ROUTES_FOUND`), `chains/relay/order.ts`, CCTP `iris.ts` | `bridge_ops.error`, `note` |
| RPC | `lib/errors.ts` `normalizeError` (`RPC_RATE_LIMITED`, `RPC_FORBIDDEN`, `RPC_UNAVAILABLE`, `RPC_TIMEOUT`, `TX_NOT_FOUND`) | `params.errorCode` + `errorDetail` of an execution, chain `lastError` |
| Provider HTTP | price and market sources (CoinGecko, DexScreener, Jupiter price), Relay, aggregators | logs, text |

So the engine already classifies failures for its own decisions (`engine/failure.ts`, `lib/errors.ts`). What is missing is one
public vocabulary on top of it.

## Decision

### Code scheme

`DVF-<AREA>-<NNN>`, three digits, never reused or renumbered. Areas:

| Area | Covers |
|---|---|
| `BUY` | a buy's quote, route, market checks and simulation: something about the token or the market |
| `FND` | funds and the strategy's own limits: balance, gas, fee limits |
| `TX` | signing and sending a transaction: keys, the vault, nonces, blockhashes, on-chain reverts |
| `BRG` | moving money between chains (Relay, CCTP, lane transfers) |
| `RPC` | the chain's RPC node |
| `PRV` | an outside service's HTTP API (aggregators, Relay API, price sources) |
| `GEN` | not recognised (`DVF-GEN-000`) |

### Catalog

`packages/shared/src/error-codes.ts` holds the catalog: a zod schema for an entry and a frozen list. Each entry:

- `code` (`DVF-BUY-001`), `kind` (`asset`, `market`, `funds`, `infrastructure`, `config`, `safety`, `unknown`),
  `stage` (`quote`, `check`, `simulation`, `signing`, `sending`, `transfer`, `network`), `retryable` (whether the engine tries
  again by itself), `title` (a few words), `meaning` (one sentence), `action` (one sentence: what the owner can do).

The text is English (API, MCP, Telegram, docs). The panel translates title and action through i18n (en, uk), keyed by code; a
test keeps the two in step.

Public API (kept small for MCP, #68):

- `ERROR_CODES`: every entry, in code order.
- `errorCodeInfo(code)`: one entry, or the `DVF-GEN-000` entry for an unknown code.
- `classifyError({ text, hint, area })`: a pure function from what was recorded (the error text, the engine's own code such as
  `no_route` or `RPC_RATE_LIMITED`, and whether it was a transfer) to `{ code, detail }`. `detail` is the text with secrets
  redacted and cut to 300 characters.
- `redactSecrets(text)`: moved here from `apps/server/src/lib/redact.ts` (which re-exports it) so the classifier and the server
  use one implementation.

### Finding an error, and fixing it

- **Aliases and notes.** An entry may carry `aliases` (what the original text says instead: `6001`, `0x1771`) and `notes` (what else is
  worth knowing). `searchErrorCodes(query)` finds an entry by code, alias, pasted text (read by the classifier) or words.
- **Link.** `errorCodePath(code)` (`/help/errors#DVF-…`) is the stable address of an entry.
- **Report.** `GET /api/errors?days=30&strategyId=` (`ErrorReport`): per code and strategy the count, chains, tokens, last time, whether it
  cleared since, the facts and one to three fixes. Read from executions, their attempts' events and transfers; an ongoing wait counts once
  per operation, however long it lasts. `count` has every attempt, `operations` the different buys: advice and the strategy's health go by
  `operations`. An answer is kept for 10 s.
- **Money in transit.** `transferErrorCode` reads a transfer's code from its state: `DVF-BRG-005` waits for its owner (never hidden by age
  or by another transfer's delivery, first in the strategy's health, one fix: open the transfer); a step failing after the money left is
  `DVF-BRG-010`, not `DVF-BRG-007` ("nothing was sent").
- **Facts.** `failureFactsOf` (`failure-facts.ts`) is the one place that reads what was measured against which limit: the engine's own
  numbers (`limitHit`) first, the recorded text for old rows and for what the numbers leave out.
- **Fixes.** `suggestFixes` (`error-fixes.ts`) is pure: it proposes and never applies. A higher premium limit comes last and states its
  cost; slippage is never suggested above 3%, impact above 5%, premium or fee above 10%. A setting link
  (`/strategies?edit=&set=&value=`) fills in the field, unsaved; a value no suggestion may name (`suggestionAllowed`) only opens it. A
  smaller buy is suggested only above twice the highest network fee the strategy's buys paid, over its fee limit: the cap holds for every token.
- **A custom code without its program** (6020 on 2026-12-21) is not explained: `DVF-TX-006` says the cause is not known. With the
  program (`swapFailure`, `executionErrorCode`) it reads as what it was: a venue's failure, slippage or a token account.
- **Refused swaps** are tried again another way within the strategy's `retryMinutes` (ADR 0008), so for `DVF-BUY-004` and `DVF-BUY-005` trying
  longer (up to 60 minutes) comes before a looser limit or another token; below 1% slippage a wider protection mode comes first.

### Classification

Rules are ordered, first match wins: provider- and program-specific texts first (`Jupiter ... 429` is the provider's limit,
even though the engine's RPC reading of the same error says `RPC_RATE_LIMITED`), then the engine's own code (taken from the
structured error: HTTP status, Jupiter or Kyber code, the failing program, a buy check), then generic texts, else `DVF-GEN-000`. Examples, all from real errors in the code and tests:

| Input | Code |
|---|---|
| `Jupiter quote failed (HTTP 400): No routes found`, `NO_ROUTES_FOUND`, `COULD_NOT_FIND_ANY_ROUTE`, Kyber 4008, `NoRouteError` | `DVF-BUY-001` no route |
| `TOKEN_NOT_TRADABLE`, Kyber 4011 | `DVF-BUY-002` not tradable |
| Jupiter `6001` / `0x1771` `SlippageToleranceExceeded`, `Too little received`, `INSUFFICIENT_OUTPUT_AMOUNT` | `DVF-BUY-004` slippage |
| `Jupiter rate limit reached (HTTP 429)`, `KyberSwap rate limit reached` | `DVF-PRV-001` |
| `HTTP error (429): Too Many Requests` (RPC), `RPC_RATE_LIMITED` | `DVF-RPC-001` |
| Relay `AMOUNT_TOO_LOW` | `DVF-BRG-002` |

### Where codes are attached

Derived, not stored: the code is computed from what is already recorded when a row is read. No migration, no new write in the
executor, and rows recorded before this change get a code too. The engine's decisions (`classifyFailure`, holds, retries) do
not read it.

- API: `Execution.dvfCode` and `BridgeOp.dvfCode` (null when there is no error), computed in `publicExecution` and
  `publicBridgeOp`. A transfer waiting in `RECOVERY_REQUIRED` reads `DVF-BRG-005` whatever its last error. A success or a
  cancel has no code. The panel and MCP classify a batch preview leg's error themselves with the same function.
- Panel (superseded by `docs/design/error-display.md`, #96: an icon and a plain title lead, the code is last in the details): the code is shown as a small monospace chip next to the error text, linking to `/help/errors#<code>`. The help page
  lists every code with its title, what it means and what to do (English from the catalog, Ukrainian from
  `apps/web/src/features/help/error-code-text.ts`).
- Telegram: failure lines read `DVF-BUY-001 · <reason>` (since #96: `<plain title> (DVF-BUY-001): <reason>`) (failed buys, failed or stuck transfers, a chain's error in the
  status). `DVF-GEN-000` is left out there: it would only make the line longer. Only the text changes; no flow, button or command.
- MCP: execution lines and batch preview legs carry the code; a failed tool call's error keeps its HTTP code and adds nothing
  new here.
  Tools to read the catalog are #68's.

## Risks

- **A wrong code is worse than none.** Rules match only patterns seen in real errors; anything else is `DVF-GEN-000`, and the
  raw text stays visible next to it. Unit tests cover each rule with a real string.
- **Secrets in error texts.** RPC URLs carry API keys (`?api-key=`, a key in the path, `wss://`). The classifier never returns
  the input text unredacted; `redactSecrets` cuts URLs to their host and masks key-like parameters and bearer tokens. Tests
  check it with keys in the query, the path and a WebSocket URL.
- **Codes are a public contract.** Once shown, a code keeps its meaning; a new case gets a new number.
- **Behaviour.** Nothing about retries, holds or money changes: the code is display only. A rule that would need the engine to
  act differently is a question for the owner, not part of this change.
- **Overlap with #64.** `liquidity-status.ts` (liquidity statuses for the panel) is #64's; liquidity refusals here
  (`low_liquidity`, `liquidity_unknown`) map to one `DVF-BUY` code and can later point to #64's status.
