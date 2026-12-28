# Liquidity: what the engine checks today, and how the panel shows it

For the owner, in plain words. State of `main` on 2026-12-18 (after PR #58). The rules behind it are binding and live elsewhere:
`AGENTS.md` ("Asset placement"), `docs/ASSET_PLACEMENT.md`, ADR 0003 (liquidity is proven by a quote) and ADR 0004 (thin tokens
are bought in slices). Measurements: `docs/research/2026-12-17-liquidity.md`.

## In one paragraph

The engine never trusts pool size. To know whether a token can be bought, it asks the venues it can trade on for a real,
executable quote at the size of the buy, and then for the quote to sell exactly that amount straight back. Nothing is traded. What
comes back decides: the token fills at that size, fills at a cost, does not fill, or the answer says nothing (a venue down, a
closed stock market). This happens in three places: when you ask about a token (an opened asset and the basket editor queue a
measurement, a press on its availability checks it at once), in the background for the tokens of enabled strategies (on a budget, ADR 0007), and right before every real buy (the live
quote and its checks). A token that fails before a buy for a reason of its own is set aside and checked again later; the rest of
the basket goes on.

## The checks

| When | What it does | Code |
|---|---|---|
| You look at a token (at most 10 per look), hourly for enabled strategies' baskets, first for a batch due within 2 h | Quotes it at $10, $100, $1,000 and $10,000, both ways, stopping at the first size that doesn't fill; builds one profile: cost per size, "comfortable up to", a grade. Measured again after 24 h (deep), 12 h (ok) or 6 h (thinner); stocks at any hour, again in the session if last measured outside it. Budgeted per provider; answered sizes kept, missing ones retried (ADR 0007). | `engine/liquidity-watch.ts`, `engine/liquidity-budget.ts`, `packages/shared/src/liquidity.ts` |
| You press a token's availability, or "Measure all sizes" in its details | Quotes one usual buy and the way back in a few seconds, or the ladder size by size. Ahead of the background queue, never while a buy is due. Kept beside the measurement, which it never replaces. Lists themselves check nothing. | `engine/availability-checks.ts`, `engine/measurements.ts` |
| You choose where to buy an asset | Placement ranks every issuer's token on every enabled chain by the rules (verified, not halted, native, liquidity proven by a quote, cost within limits, money can reach the chain) and recommends the cheapest that passes. The panel shows them side by side, each with its cost and one reason (`docs/ASSET_PLACEMENT.md`, "The comparison"). | `packages/shared/src/placement.ts` |
| Right before a buy | The executor quotes the buy for real and checks price impact (`maxPriceImpactBps`, default 3%), the reference share price for stocks, and the fee. A buy larger than the last measured depth is cut to it (ADR 0004). A failure sets the token aside with a growing wait. | `engine/executor.ts`, `engine/asset-health.ts`, `engine/failure.ts` |

A measurement's numbers (2026-12-17, `liquidity.ts`): "comfortable" is at most 0.5% one way (about the size that moves the price
1%); "deep" is at most 0.3% at the buy and comfortable to ten times it; the placement limit is 1.5% one way. One way is the larger
of half the round trip and the buy's own impact, because a DCA only buys and thin markets are asymmetric.

## By kind of asset

**Crypto.** Quoted on Jupiter (Solana) and on the chain's pinned routers on Ethereum and BNB Chain (Uniswap; KyberSwap when the
owner switches it on, PR #58). Natives and the big wrappers are deep where they are at home (WETH, WBTC, cbBTC on Ethereum; BTCB,
WBNB on BNB; SOL, cbBTC on Solana). Small coins can be thin: they are bought in slices at their measured depth, 30 minutes apart,
and the weight never changes by itself (ADR 0004).

**Tokenized stocks and ETFs (xStocks, Ondo, bStocks, Backpack).** The same quotes, plus three things:
- *Session.* With a pricing policy that needs the share price, a stock waits for the US session (or extended hours, PR #45). With
  `ANY_TIME_DEX` (the default for new strategies, PR #46) it buys at the DEX price at any time, within the premium limits.
- *Reference price.* The buy is compared with the share price; a premium over the strategy's limit sets the token aside.
- *Market makers.* Ondo on Solana has no pools at all and is filled by JupiterZ market makers, who quote stocks only against USDC.
  A pot in USDT is converted to USDC first when that fills better (PR #52), and the panel says "+ market maker" next to a thin pool
  (PR #56). A quote from a market maker can still be declined at fill time (last look).
- *Where they trade (measured 2026-12-17).* Solana: xStocks and Ondo both deep to $10k. BNB Chain: bStocks deep for big names;
  Ondo and xStocks there are not. Ethereum: Ondo for some names only. xStocks on Ethereum and BNB Chain: no usable size **in pools**.
- *What market makers add (measured 2026-12-28, before the session).* Of 50 random xStocks at $100, pools filled 3 within 3% of the share. Market makers priced 20 on Solana (Jupiter's order venue; 15 as an order for a real
  wallet, from about $10 up) and CoW Protocol 24 on Ethereum and 42 on BNB Chain. The engine buys only the first kind, only with `venues.jupiterOrder` on, and doesn't yet count it as proof for xStocks
  ([why, and the proposal](design/liquidity-providers.md)). [The measurements](research/2026-12-28-stock-routes.md).
- *A price only.* CoW's price is shown beside the others on Ethereum and BNB Chain. Nothing can be bought there from here, so it never makes a token buyable, never changes a grade or a status, and an outage of CoW leaves no size
  "not measured". A price more than the impact limit under our own price, or with none of ours to compare, is no price: the line says why.
- *No market at all.* Some issuer tokens exist on a chain where nobody trades them. KYIVx (Kyivstar xStock) on Solana is one:
  Jupiter answers "No routes found" to every buy (production, 2026-12-18, `HANDOFF.md`). This is a fact about the market, not a bug.

**Stablecoins.** The `cash` share of a basket is not bought: it stays on the chain the deposit landed on (PR #58). Pots are in
USDT or USDC; moving money between chains uses only USDT or USDC between the strategy's own wallets (`docs/CHAIN_LANES.md`). The
one stablecoin swap the engine does on its own is USDT to USDC for a stock that a market maker fills (above). A stablecoin put in
a basket as a token is quoted and measured like any crypto token.

**Bridged and wrapped copies.** A copy of a token on a chain it was not issued on (Wormhole UNI on Solana, XAUt0 on BNB) carries
its bridge's risk. Placement skips it unless the owner allows bridged copies (`allowBridged`, off by default). Copies away from home
are usually thin (Wormhole UNI on Solana: 56.9% to buy $10k, 2026-12-17); when allowed, they go through the same quote checks.

## What changed recently

| PR | Date | What |
|---|---|---|
| #36 | 2026-12-14 | Tradability from quotes both ways, not from pool size; read-only venue quotes. |
| #45, #46 | 2026-12-17 | Stocks buy in extended hours; new strategies buy at the DEX price at any time (`ANY_TIME_DEX`). |
| #52 | 2026-12-17 | A stock bought through USDC when a market maker fills it better. |
| #53 | 2026-12-17 | Fallbacks from other issuers of the same share, one click away in the basket editor. |
| #54 | 2026-12-17 | A stock only the order venue fills is bought there; delivery says so. |
| #56 | 2026-12-17 | Tradability and readiness judge the best executable path; "+ market maker" in the token list. |
| #57 | 2026-12-17 | Placement by rules; liquidity as one profile per token (ADR 0003); thin tokens bought in slices (ADR 0004). |
| #58 | 2026-12-18 | Baskets across chains (lanes); KyberSwap as a second EVM venue; cash stays where it landed. |
| `feat/liquidity-providers` | 2026-12-28 | CoW Protocol's price on Ethereum and BNB Chain, a price only; a venue that is off and quotes far from our own price no longer reads as an alternative route. |
| #72 (#64) | 2026-12-18 | Every status explained with an action in the panel; KYIVx-like "no market" said at once. |

## The liquidity chip

- A measured token always shows its last profile. While it is measured again the dot pulses; once the profile is older than 6 h
  the chip says its age ("Deep · up to $10K · 8h"). Older than 24 h it reads "Outdated · 2d" and is not graded.
- "Measuring…" only for a token with no measurement at all, with its place in the queue ("#3 in queue").
- A wait that is more than a turn in the queue is named, with the time of the next try: the daily limit, a venue that didn't answer,
  buys that go first, a full queue. A buy nobody has started for ten minutes (the emergency stop, a stuck transaction) holds nothing.
- A stock measured outside the US session says so in the chip's table.
- No measurement: the pools' size is shown as context, "Not measured · pools $1.2M, not a quote"; never a grade (rule 4).
- The basket editor's advice keeps reading the last profile while a new one is measured.
- The first look at a list asks the server to measure; the panel then only reads, every 30 s while something waits, so an open
  dialog never queues a token again, except one that found the queue full. A catalog list asks for no measurement; it
  looks again every 30 s only while one of its rows waits for one somebody asked for.

## Statuses in the panel

The engine's statuses come from four places. Each maps to one owner's status (`packages/shared/src/liquidity-status.ts`,
`readinessStatusKey`, `tradabilityStatusKey`) with a label, one line of meaning and an action; the panel uses the same words
through its translations (`liquidity.status.*`). Tone: **ok** buys go on; **waiting** passes by itself; **attention** won't pass by
itself, the owner may act.

### Owner's statuses

| Key | Label | Meaning | What to do | Tone |
|---|---|---|---|---|
| `buyable` | Buyable | Quotes fill this size both ways. | Nothing. | ok |
| `buyable_limited` | Buyable, costly | It fills, but a buy and sale back cost more than usual. | Nothing. | ok |
| `accumulating` | Accumulating | Its share waits for a large enough buy. | Nothing. | waiting |
| `thin` | Thin market | One buy moves the price past the strategy's limit. | Tried again later, in slices once its depth is measured (ADR 0004); to go faster, lower its weight or pick another issuer. | attention |
| `no_market` | No market here | Nobody trades this token on {chain}: no venue quotes a buy. | Pick another issuer or chain, or remove it. | attention |
| `no_buy_quote` | No market here | No venue on {chain} quoted a buy at this size: no route, or the venue refused it. | If it stays so, pick another issuer or chain, or remove it. | attention |
| `venue_refused` | Venue refused | The venue refused this exact buy, often too small. | Tried again later; a larger buy may pass. | attention |
| `no_sell` | Can't sell back | A buy fills, but nothing quotes selling it back. | Pick another issuer or chain before buying more. | attention |
| `market_closed` | Market closed | The stock's market is shut now. | Buys resume when the session opens. | waiting |
| `no_reference` | No share price | No current share price to check the buy against. | Check price sources in Settings. | attention |
| `provider_down` | Service unavailable | A venue or node didn't answer; says nothing about the token. | Retried by itself; if it lasts, check Connections. | waiting |
| `halted` | Halted | The issuer halted trading of this token. | Its money is kept until trading resumes. | attention |
| `restricted` | Restricted | This token can't be traded from this wallet. | Pick another issuer. | attention |
| `needs_gas` | Needs fee coin | The wallet lacks the chain's coin for fees or the token's account. | Top up the wallet's fee coin. | attention |
| `deferred` | Set aside | Set aside for now; it is checked again. | Nothing. | waiting |
| `stale` | Outdated | Its last measurement is old. | Measured again when you look at it. | waiting |
| `unknown` | Not measured | No measurement says either way yet. | Nothing. | waiting |

### Where each engine status comes from and goes

**Tradability per size** (`TradabilityStatus`, `packages/shared/src/tradability.ts`; produced by `engine/tradability.ts`; seen in
MCP `get_tradability` and in the liquidity chip's table):

| Status | Produced when | Owner's status |
|---|---|---|
| TRADABLE | buy and sale back both quote within limits | buyable |
| TRADABLE_WITH_LIMITS | impact over 1% or round trip over 3%, or the sale back couldn't be quoted | buyable_limited |
| INSUFFICIENT_LIQUIDITY | the route returns nothing for the amount | thin |
| EXCESSIVE_PRICE_IMPACT | impact over the limit (default 3%), or selling straight back loses more than twice it | thin |
| NO_BUY_ROUTE | the buy quote failed for a reason of the token (failure class "asset", `engine/failure.ts`): no route (Jupiter `NO_ROUTES_FOUND`, `COULD_NOT_FIND_ANY_ROUTE`, EVM no route), a token Jupiter calls `TOKEN_NOT_TRADABLE`, any other 4xx refusal of the request (`quote_rejected`, e.g. an amount below the venue's minimum) or a token account it can't open. So it does not always mean "no market" | no_buy_quote (softer than no_market) |
| NO_SELL_ROUTE | the buy quotes, and the sale back failed for any reason other than a venue outage or a closed market | no_sell |
| MARKET_CLOSED | the venue or the reference says the market is closed. Quoted both ways, the size keeps its cost: profile, slice cap and comparison read it, and placement says "measured while the market is closed" | market_closed |
| REFERENCE_PRICE_UNAVAILABLE | quotes exist, but no current share price; their cost is kept as above | no_reference |
| PROVIDER_UNAVAILABLE | a venue failed (429, 5xx, timeout) or one that might route couldn't be reached | provider_down |
| HALTED | the catalog marks the issuer's halt | halted |
| UNKNOWN | a size below the stablecoin's unit, or an unclassified error | unknown |
| STALE_DATA, ACCESS_RESTRICTED, INSUFFICIENT_GAS | declared, not produced by the engine today | stale, restricted, needs_gas |

**Readiness per basket token** (`AssetReadinessState`, `engine/asset-readiness.ts`; the strategy's "Token readiness" block and
MCP `get_strategy_readiness`). A held token's state comes from its hold code (`engine/asset-health.ts`):

| State | From hold codes | Owner's status | First wait, longest wait |
|---|---|---|---|
| ready | none | buyable | |
| accumulating | none; or a buy below the smallest that passes | accumulating | |
| awaiting_session | `session_closed` | market_closed | 1 h, 24 h |
| low_liquidity | `low_liquidity`, `price_impact` | thin | 30 min / 15 min, 12 h / 6 h |
| needs_native | the wallet can't pay a token account | needs_gas | |
| no_reference_price | `no_reference_price`, `reference_diverged` | no_reference | 10 min, 2 h |
| no_route | `no_route`, `not_tradable` | no_market | 30 min / 1 h, 24 h |
| no_route | `quote_rejected` | venue_refused | 30 min, 12 h |
| deferred | `halted` | halted | 30 min, 6 h |
| deferred | `premium`, `last_close_premium`, `venue_only`, `simulation_failed`, others | deferred | 15 min to 1 h, up to 12 h |
| infrastructure_error | any infrastructure failure | provider_down | retried |

**Liquidity grade** (`LiquidityGrade`, the chip in the asset finder and basket editor): deep, ok (comfortable), thin (within the
placement limit), none (doesn't fill at the buy, or costs over the limit), closed, unknown, plus the panel's own measuring, stale
and "untested above". When the size covering the buy doesn't fill for a reason that says why (no buy quote, no sale back, a halt),
the chip takes that status's label ("No market here") and its table starts with the meaning and what to do. "Thin" (fills within
the placement limit) and a fill that costs over the limit get no advice line: their cost is in the table.

**Catalog availability** (`TradingStatus`, the token list): available now, available from $X, waiting for market, insufficient
liquidity, alternative route (only a venue that is off quotes it; a price-only venue, CoW Protocol, doesn't count), restricted, data unavailable, not checked. Unchanged here.

## Design: where the panel says it

1. **Strategy › Token readiness** (the KYIVx place). Tokens that wait are grouped, one line per reason with a count. Under a
   group whose tokens need the owner (tone attention), one muted line is shown at once, without opening anything: the meaning and
   what to do. When the action is to change the basket (`no_market`, `no_sell`, `restricted`, `thin`), an **Edit basket** link
   opens the basket that holds those tokens (`/strategies/baskets?edit=<id>`; with a rotation of baskets, the one holding them, and
   no link when they sit in different baskets). Normal waiting (session, accumulating, set aside) adds nothing.
2. **Basket editor and asset finder › liquidity chip.** A token with no buy quote at the buy's size reads "No market here", like
   the strategy's group; its table starts with the meaning and action. "Not buyable" stays for a fill that costs over the limit. The basket editor is where the owner acts: remove the row, add a fallback issuer (PR
   #53), or pick the asset again on another chain through placement.
3. **MCP and Telegram** can use `liquidityStatusAdvice()` for the same English words. The error-code catalog (#67) will give
   each venue error a code; this mapping stays separate and keyed by status.

What the owner sees for each status is in the table above; screenshots: `docs/media/liquidity-statuses/`.

### Worked example: KYIVx on Solana

Before: the token's buy failed with Jupiter 400 "No routes found", it was set aside (30 min, doubling to 24 h), and the strategy
showed only "No route available · 1" with a next-check time. Its share kept waiting; the cause was found only in the logs.

Now, on the strategy's overview, at once:

```
Token readiness   3 of 4   ▮▮▮▯
⚠ No market here                                        1
  Nobody trades this token on Solana: no venue quotes a buy.
  Pick another issuer or chain for it, or remove it from the basket. Edit basket
```

"Edit basket" opens the basket. There the KYIVx row's chip reads "No market here"; the owner removes it or, if another issuer or
chain has a market (placement decides, by the rules), picks that. Nothing changes the basket or moves money by itself: the engine
keeps checking the token with a growing wait, and its share follows the strategy's policy for money that can't be spent ("keep"
for the token, or "redistribute").

## Not in this change (owner's decisions)

- Whether a token that has had no market for a long time (e.g. 24 h of `no_route` holds) should have its share redistributed
  automatically, or be proposed for removal in a notification. Both touch money and the basket: they wait for the owner.
- Comparing real fills with measured quotes, and a median of several measurements before grading (ADR 0003, next steps).
