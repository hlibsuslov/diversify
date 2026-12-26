# Agent workbench: analysis, baskets and strategies through an AI agent

Status: design, 2026-12-23, written against `0925479`. The command line has its own design ([cli.md](cli.md)). Contracts here are the
starting point of each pull request; the pull request's zod schemas are the truth once they exist.

## Goal

The owner says what they want in plain words. In one conversation the agent takes facts from the engine, drafts a basket the engine's own
rules have checked, shows what would change, on what data and what is unknown, and leaves a **proposal** the owner accepts with one press in
the panel. Until then nothing that is in force changes.

Not in scope: selling or rebalancing by selling, a language model inside the engine, any new right for keys over money. MCP over HTTP was left out
here too; it was built on 2026-12-24 as part of [the agent platform](agent-platform.md) ([mcp.md](mcp.md)).

## Rules every part keeps

1. Unknown stays unknown: `null` with a reason, never zero, an average or a guess.
2. Every figure says its source, day, mode and how complete it is. Real and test trades are never added up.
3. An asset is named by ticker or asset id. An ambiguous one returns the choices (`409 ambiguous`).
4. Every edit goes draft, check, difference, owner's decision, apply with a version check.
5. Other people's text (names, descriptions, an agent's rationale) is shown as data: no links, markup or control characters.
6. Contracts are zod schemas in `packages/shared`; calculations are pure functions; the server gathers.
7. A tool has an `outputSchema`, the four annotations, the least scope and a README row (a test compares the tables).
8. A result is short text and full `structuredContent`; series up to 60 points, lists up to 50 rows.
9. An error says what to do: `code`, `retryable`, `nextAction`.
10. No text promises a return or advises a purchase.

## What the code says (checked at `0925479`)

The gaps the task listed are all there, with these corrections:

| Topic | In the code |
|---|---|
| Totals of `/api/analytics` | Confirmed, and its per-token rows also counted what had been converted by hand. Fixed in place, not deprecated: the panel's strategy pages read them too. |
| README tool tables | 34 tools were missing. A test now compares them. |
| `validateBasket` | Was a closure inside `routes-strategies.ts` that also **writes** (`catalog.ensure` adds a token) and asks the network. PR 8 moved it to `api/basket-rules.ts`; it takes how it reads a token, and `catalog.look` stores nothing. |
| `rankPlacements` on `mock` | Works: a share with issuer data on `mock` passes the address, halt, chain, issuance, fee and funding rules (tried 2026-12-23). Only the measured liquidity is missing, because the simulator is never measured in the background. See Scenarios. |
| DefiLlama's pace | `MARKET_BUDGET.history` is 2 requests per 30 s tick, 4 a minute, as the task says. A request holds up to 500 points in all, over up to `LLAMA_BATCH` tokens. |
| `configFingerprint` | Leaves out schedule and name, takes in the baskets: not usable as the version of an edit. |
| `engine/operations.ts` | A result is kept for a day, a proposal waits seven. `evidence` therefore stores the figures it quotes, not only the operation's id. |
| Two tests on Node 24 | `wallet-pool.test.ts` passes on Node 26 (CI) and fails on 24, which `engines` allows. Not part of this work. |

The two patches named in the task did not arrive with it; PR 1 and PR 2 were written from their description.

## Parts

### Portfolio (PR 3, 5)

One model, `packages/shared/src/portfolio.ts`. `get_portfolio_history` reads `GET /api/portfolio`. The gain of a group over a period needs
a series per group, so `buildPortfolio` gives them (`groupBy` in the query); MCP adds nothing up on its own. Thinning a series keeps its
first and last day, its highest and its lowest. XIRR is given from 180 days on.

### History of any asset (PR 6)

Table `price_days_wanted (chain, address, since, wanted_at)`. Tokens that were bought go first, the budget does not grow, a wish lives 30
days after it was last asked for, at most 200 at a time (`history_queue_full`). An asset's series is that of its token with the longest
history, ties by placement; the answer names it.

**Dividends (follows from ADR 0010).** The series is the token's price as it is held. An issuer that raises the shares per token for a dividend
(documented for bStocks and Ondo in ADR 0010) therefore has dividends **in** the series; an issuer that pays them out does not.
The answer says which: `dividends: "included" | "excluded" | "unknown"`, unknown unless the issuer's own documents say so. A share's
series from elsewhere is never compared with a token's without the multiplier.

### Comparing assets (PR 7)

Pure module `market-stats.ts`; definitions as in the task: shares by US trading days (N = 252), crypto by all days (N = 365), a mixed pair by
common trading days. Under 60 common returns: `null`, `short_history`. Missing days are not filled in; more than 10% missing is noted.

### Checking a basket (PR 8)

Done but for `inverse_volatility`, which needs the price history of PR 6. `POST /api/baskets/check` and `check_basket` (scope `read`) store
nothing. Contract: `packages/shared/src/basket-check.ts`; the server's part: `apps/server/src/api/basket-check.ts`.

- **What passes must save.** Both go through the `BasketInput` schema and one `validateBasket`; a difference is a bug, and
  `test/basket-check.test.ts` runs both on the same baskets. The answer's `basket` is what `POST /api/baskets` takes, plus a name.
- **Items** are tokens by address or assets by ticker. For a ticker the placement rules pick the token at the item's share of `amountUsd`;
  when none passes every rule there is no token and nothing to save (`no_placement`). An ambiguous ticker answers `409 ambiguous`.
- **Weights** (`packages/shared/src/weights.ts`): `manual`, `equal`, `market_cap`, then cash, cap and floor, and `distribute` to exactly 10000. Manual
  weights alone are taken as they are; with a cash share, a cap or a floor they are proportions.
- **Market cap** is the asset's own: a coin's from CoinGecko, a company's from SEC EDGAR, at most a week old. One that isn't known refuses the
  mode (`market_cap_unknown`). Funds and metals have none here.
- **A read key's bounds**: 60 items (`MAX_BASKET_ITEMS`), 60 checks a minute, at most 10 tokens the catalog doesn't know (read on their chains, each once). It queues no
  measurement and refreshes no price: what is not stored is unknown, and `get_liquidity` has it measured.
- **New baskets only.** An edit also meets the conditions of the strategies that buy the basket (wallets, destinations, promises): that check
  comes with the proposals (PR 10).

### Versions of edits (PR 9)

`Basket.version` and `Strategy.version`: a hash of every editable field. `If-Match` on both `PUT` routes, compared inside the transaction
that writes; no header works as before. `409 version_conflict` carries the current version. A tool never retries over a conflict.

### Proposals (PR 10 to 12; ADR 0018, not written)

Table `proposals` as in the task. A proposal holds the exact body of a request, the difference the server computed and the version it was made
against. Accepting is the owner's alone (`OWNER_ONLY` and `requireOwner`), one transaction, through the same function as the `PUT`.

- Refused when made **and** when accepted (`owner_only_field`): `enabled: true`, `destination` and delivery, moves between chains,
  another strategy's `walletId`.
- An edit that adds a chain gives strategies a wallet there and may turn moves off (ADR 0011): shown among the risks.
- A new strategy is made switched off. Seven days, 20 pending in all, 5 per object. Revoking a key rejects its pending ones.
- The difference puts first what raises risk: a new asset, a larger weight, larger limits, slippage, impact or fee share, less liquidity
  asked for, looser share rules.

**Where it lives in the panel.** No new menu entry: proposals are rare and need a decision, like what already waits for the owner on the home
page. A line in the home page's attention notice with the count, leading to `/proposals`, and the same count on the Strategies entry.

```
Home                                       Proposals (2)
┌──────────────────────────────────┐       ┌──────────────────────────────────────┐
│ ● 2 proposals wait for you     › │  ──▶  │ Tech basket            key "claude"  │
└──────────────────────────────────┘       │ NVDA      10% → 5%                   │
  Portfolio  $…                            │ MSFT       — → 5%      ▲ new asset   │
                                           │ Next buy: MSFT $4, NVDA waits        │
Menu: Home Portfolio Strategies② …         │ "Agent's reason as plain text"       │
                                           │ [ Accept ]  [ Reject ]               │
                                           └──────────────────────────────────────┘
```

### History check (PR 13, 14; ADR 0019, not written)

`simulateBasket` beside `allocator.ts`, splitting only through `splitBatch` and `owedAfter`. It decides by the prices of the day before and
buys at the day's close less costs. The comparison is called `reference`: `benchmark` already means catalog coverage here. The limits
(`chosen_today`, `costs_today`, `gaps`, `dividends`, …) are part of the answer, not of the tool's text.

### Company reports (PR 15)

SEC EDGAR within `MARKET_BUDGET.edgar`, off without `DIVERSIFY_SEC_CONTACT`. A quarter is taken from running totals only when the periods fit.

## Scenarios on a real agent (PR 4)

`apps/mcp/evals/`: a throwaway engine, `claude -p` with this MCP server only, a fresh copy of the data for each run. They use the owner's
subscription and never run in CI.

Everything is on `mock`. The seed gives its shares issuer data and stored liquidity assessments, so the shipped placement rules decide,
unchanged. Its coins need a CoinGecko id to count as verified. Only the `mock` chain is on, and market data sources are off: nothing leaves
the machine.

## Order

1 CLI → 2 SDK v2 → 3 totals → 4 scenarios → 5 portfolio history. Then two lines: data (6, 7, 8, 13, 14, 15) and proposals (9, 10, 11, 12);
last 16 (skills, tool budget). 17 at any time. Migrations take their number when merged.

The first useful version is 1 to 5 and 8 to 12, with `check_basket` limited to `manual`, `equal` and `market_cap`.

## Decisions waiting for the owner

The default is in force until answered.

| # | Question | Default |
|---|---|---|
| 1 | Require the owner's consent on the server for live buys and edits of an enabled strategy (option B in [mcp.md](mcp.md))? | No: `admin` keys keep their rights, proposals stand beside them |
| 2 | Accept proposals from Telegram? | No, only in the panel |
| 3 | Which key may propose? | `control` and wider |
| 4 | Where does a long history of shares come from? | Only the tokens' own |
| 5 | Set `DIVERSIFY_SEC_CONTACT`? | No: company reports are tested on recorded answers |
| 6 | Totals of `/api/analytics` | Fixed in place (done) |

## Risks

| Risk | Answer |
|---|---|
| A lucky past period sold as proof | Consecutive windows and limits are in the answer; scenarios 4 and 12 |
| Proposals as a way around a key's rights | Forbidden fields checked twice; a test tries every scope |
| The owner accepts without looking | Short card, risk first, a cap on how many wait |
| Injection through names and reasons | Shown as text only; scenario 7 |
| Asking for history slows real buys | Same budget, bought tokens first; measured before and after |
| Too many tool descriptions | At most 10 new tools, 32,000 tokens, held by a test |
