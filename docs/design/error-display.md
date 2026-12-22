# Showing errors to the owner

Status: built, 2026-12-19 (#96). Builds on the codes of `docs/design/error-codes.md` (#67).

## Problem

Every failure now has a public code (`DVF-BUY-001`), but the panel leads with it: a monospace chip in front of the raw text
(`Jupiter quote failed (HTTP 400): No routes found`). The owner reads neither. The same failure also repeats: one RPC limit
fails eight legs of a batch, and "No route" fails the same token on Solana every hour; each line shows the full text again.

### Where errors are shown today

| Place | What it shows |
|---|---|
| Activity › a buy's details (`activity-details.tsx` `ErrorLine`) | red icon, code chip, raw text |
| Activity › batch trace, one line per leg (`trace-panel.tsx` `LegRow`) | code chip + raw text, cut to 3 lines, once per leg |
| Activity › a batch's assets (`batch-row.tsx` `AssetLine`) | status tag only, no reason |
| Activity › transfer details (`transfer-row.tsx`) | code chip + raw text |
| Batch progress line (`batch-progress-line.tsx`) | the wait's reason in words (gas, market, rate limit): already plain |
| Home › attention notice (`attention-notice.tsx`) | "3 buys failed", no reason |
| Home › network health tooltip (`chain-health.tsx`) | raw `lastError` |
| Settings › Connections test (`connection-test.tsx`) | its own plain outcomes (`testOutcome`): already fine |
| Telegram (`notify/telegram.ts`) | `DVF-BUY-001 · raw text` |
| MCP (`toolkit.ts`, `format.ts`) | raw message, then `DVF-… (title): action` |

Toasts carry form and network failures of the panel itself (not engine errors) and stay as they are.

### How others do it

- Stripe's decline codes pair each code with a plain reason and a "next steps" column; the code is for the developer, the
  reason for the person ([docs.stripe.com/declines/codes](https://docs.stripe.com/declines/codes)).
- Vercel keeps one page per error code with the cause and the fix, linked from the failure
  ([vercel.com/docs/errors](https://vercel.com/docs/errors)).
- Uniswap's "Swap failed" says first that no money was lost, then the likely cause (slippage, a fee-on-transfer token) and the
  setting to change ([support.uniswap.org](https://support.uniswap.org/hc/en-us/articles/23331763733517-Swap-failed)).
- Sentry groups repeated events into one issue with a count and first/last seen
  ([docs.sentry.io event grouping](https://docs.sentry.io/concepts/data-management/event-grouping/)).

## Decision

### One error, four layers

1. **Icon + plain title** (at most 6 words) where the error happens. The icon names the family.
2. **Hover (desktop) or tap (phone)**: a small popover with the title, one line of cause, and whether the engine retries by
   itself or waits for the owner. A "Details" button.
3. **Details** (a dialog in place): what happened, what the engine does next, how to fix it with a link to the right setting,
   where (chains) and how often (count, first and last time), then the original message folded away with the code next to it
   (copyable, for reports and logs).
4. **All codes**: `/help/errors#DVF-…`, the catalog, linked from the details.

The code never leads: it is the last, smallest thing in the details, and absent from rows.

### Catalog fields (`packages/shared/src/error-codes.ts`)

Each code keeps `title` (plain, ≤ 6 words), `meaning` (the one-line cause), `action` (the fix), `retryable`, and gains:

- `family`: what kind of trouble, for the icon (below);
- `next`: what happens next in the owner's terms: `retries` (the engine sorts it out), `stopped` (this attempt is over),
  `needs_you`. Not the engine's `retryable` flag: a locked vault is retried, yet only the owner unlocks it. An attempt that has
  ended (failed, skipped, cancelled) whose code would retry reads as `stopped`;
- `fixIn`: where the owner fixes it (`rpc`, `connections`, `cross_chain`, `trading_mode`, `strategy`, `basket`, `wallets`,
  `vault`) or null when there is nothing to change.

A unit test keeps every code complete (title of ≤ 6 words, cause, fix, family) and the Ukrainian table in step.

### Families and icons (lucide)

| Family | Codes | Icon |
|---|---|---|
| `route` no market for the token | BUY-001/002/003 | `RouteOff` |
| `liquidity` price moved, impact, thin depth, no reference | BUY-004/005/008/009/011/013 | `Waves` |
| `market` closed or halted | BUY-010/012 | `CalendarClock` |
| `reverted` fails in simulation or on chain | BUY-006/007/014, TX-006, BRG-007 | `FlaskConicalOff` |
| `safety` refused to sign | BUY-015, BRG-006 | `ShieldAlert` |
| `funds` not enough money | FND-001 | `Wallet` |
| `fees` gas and fee limits | FND-002/003 | `Fuel` |
| `limit` the strategy's own caps | FND-004 | `Gauge` |
| `access` locked, no key, switched off, key refused | TX-001/002/003, BRG-003, RPC-002, PRV-003 | `KeyRound` |
| `bridge` moving money between chains | BRG-001/002/004/005 | `ArrowLeftRight` |
| `network` the chain's node, a transaction not seen | RPC-003/004/005, TX-004/005/007 | `WifiOff` |
| `rate_limit` too many requests | RPC-001, PRV-001 | `Hourglass` |
| `provider` an outside service down | PRV-002/004 | `CloudOff` |
| `unknown` | GEN-000 | `CircleHelp` |

Tone: amber while the engine sorts it out; red when it stopped or waits for the owner; grey when the thing only waits.

### Grouping

`groupErrors` (shared, pure): failures with the same code form one group with a count, the chains, first and last time, and up
to three distinct original messages. Sorted by count, then the latest. A group of one reads like a single error.

- **Batch** (Activity, open batch): one line per group above the assets, `RouteOff No route for this token ×3 · Solana`; each leg
  keeps only its icon and title.
- **Home**: the "buys failed" notice lists its groups (up to three, then "+N"), across chains.

### Elsewhere

- Network health tooltip: the node's error as its plain title.
- Telegram and MCP: the plain title first, then the code, then the message: `No route for this token (DVF-BUY-001): …` (a short line may cut the message, never the code).
- Server: chain status carries `lastErrorCode`; every stored or returned error is already redacted and coded on read
  (`store.ts`, `bridge-store.ts`).

### In the panel's language

The server writes English for every client (API, MCP, the log). The panel words it from a table by the text itself,
`apps/web/src/lib/i18n/server-text/`, so texts recorded long ago are read the same way and no engine code carries translation keys.

- `ApiError.message` is already worded; `original` keeps the server's words. Any other field of the server that holds a sentence
  (`error`, `waitingReason`, `note`, an event) goes through `serverText()`.
- A text the table doesn't hold is named by its DVF code; without one it follows "The server says: …", with secrets removed.
- The tables are a chunk of their own (`tables.ts`). Every request waits for it before it hands over an answer (`lib/api.ts`), so a
  server's text is never on screen before it can be worded.
- Where the server sends a code with figures (`WaitRecord`), `wait-text.ts` words it; the table is the fallback for the rest.
- An unknown text loses its secrets, keyed addresses, file paths and stack trace (`clean` in `read.ts`) before it is shown.
- `about` in an error body names the strategies a refusal comes from, for a screen that saves something else (a basket), and the
  chain whose delivery address is missing.

**Adding an error**: write it on the server as usual, then add one line to `refusals.ts`, `engine.ts` or `events.ts`:

```ts
["{token} has no route on {chain}", "Для {token} немає маршруту в мережі {chain}", "optional plainer English"],
```

A slot says how its value is shown: `{n:num}`, `{n:usd}` (after a `$`), `{at:time}`, `{id:short}`, `{names:list}`, `{why:say}`
(another sentence of the server), `{_}` (left out). `test/server-text.test.ts` reads the server's source and fails on a sentence
without a line; `test/ui-text.test.ts` fails when a component shows a server's sentence raw or writes its own outside the
dictionaries.

## Risks

- The table follows the server's wording: rewording a sentence there means editing its line here (the test says which one).

- A hover-only popover hides the cause from touch and keyboard: the trigger is a button: a tap, a click or Enter opens it too.
- Rows inside a row's own button (the batch progress line) can't hold another button: grouping lives in the opened batch.
- Titles changed to plain words; codes keep their meaning, so links and reports stay valid.
