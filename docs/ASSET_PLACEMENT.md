# Asset placement: what the owner picks, where the engine buys it

The owner's request (2026-12-17): when an asset goes into a basket, the engine should help choose the network it is bought on.
Tether's gold lives on Ethereum, so buying it means having stablecoins on Ethereum. Liquidity is also trust: xStocks are at
home on Solana, and buying them on BNB Smart Chain, where they barely trade, makes no sense. This should be a rule with an
algorithm, built on algorithms that already exist, with fees measured, not guessed. The owner chooses by kind, then by ticker,
then (if they care) by issuer; the chain should be the engine's worry.

Binding rules: `AGENTS.md`, "Asset placement". Decision: `docs/adr/0002-asset-first-placement.md`. Code:
`packages/shared/src/placement.ts` (rules, ranking), `apps/server/src/engine/placement.ts` (inputs), `POST /api/assets/placement`,
MCP `recommend_asset_placement`.

## The order of choices

| Step | Who | What | Example |
|---|---|---|---|
| 1. Kind | owner | crypto, stock, ETF, commodity | Commodity |
| 2. Asset | owner | the underlying: a ticker, a coin | Gold (XAU) |
| 3. Issuer | owner, optional | who issues the token; the engine preselects the best | Tether (XAUt) or Paxos (PAXG) |
| 4. Chain | engine | where that issuer's token is bought, with the reason | Ethereum: the issuer's token, $15M in pools |

Issuers are different instruments (other custody, rights, redemption, liquidity): the engine compares them and recommends, it
never swaps one for another on its own. The chain is a property of the issuer's token, so once the issuer is chosen the chain
is a narrow, data-driven choice.

## Algorithms this builds on

Nothing here is invented; it is the standard practice of execution desks and aggregators, applied to one buy at a time.

- **Transaction cost analysis (implementation shortfall).** The cost of a trade is everything between the decision and the
  fill: fees, spread, impact, and the cost of getting the money to the venue. Desks rank venues by this total, not by one part.
  Here: impact and venue fees + network fees + moving the money (`costPct.total`).
- **Smart order routing.** A router sends an order where its *executable* price is best at its *size*, from live quotes, not from
  advertised depth. Jupiter, 1inch, Uniswap's router and RFQ systems do this within a chain; this engine already does it
  (`get_tradability`: buy at a size, sell back what it got). Placement does it across issuers and chains.
- **Market depth as a liquidity measure.** Data providers report depth within ±1% or ±2% of the price (CoinGecko uses 2%; Kaiko
  found 1% harder to game). An AMM pool's size is a rough stand-in for depth; an executable quote at the buy's size is the
  measurement itself. So the rules read quotes first and pools second, and a market maker's quote (RFQ, e.g. JupiterZ for Ondo
  on Solana, which has no pools) counts as liquidity.
- **Canonical versus bridged tokens.** Analytics (DefiLlama, rwa.xyz) separate an issuer's native deployment from bridged
  copies: a copy adds its bridge's risk (XAUt0 is XAUt locked on Ethereum behind LayerZero). Native first is the default.
- **Liquidity as trust.** Thin markets are where prices get pushed and look-alikes live (on 2026-12-17 Base listed three different
  "XAUT" tokens, none of them Tether's). A verified address plus real depth is the trust test; volume or a symbol is not.

## The rules (in order)

| # | Rule | Default | Why |
|---|---|---|---|
| 1 | verified address: the issuer's list, a pinned address, or a CoinGecko-matched contract | always | look-alikes carry any symbol |
| 2 | not halted (a token the issuer only takes back counts as halted); its share listed in the US; chain enabled | always | the engine knows US market hours only (ADR 0012) |
| 3 | native issuance; a bridged or wrapped copy only if allowed | `allowBridged: false` | a bridge is one more thing that can fail |
| 4 | liquidity: an executable quote at the buy's size (any venue); pools against stablecoins and majors ≥ `minLiquidityUsd`, or a market maker, or a quote within 3% of the share's current price (ADR 0034), as a trust floor | $50,000 | pool size predicts cost badly both ways (ADR 0003, `docs/research/2026-12-17-liquidity.md`); a quote at the size is the measurement |
| 5 | impact + venue fees one way ≤ `maxOneWayCostPct`, plus small change: at most $0.01 and at most half of the limit (`softLimitPct`, ADR 0034) | 1.5% (1.7% on $5, 2.25% on $1) | half the round trip at which the engine calls a market "with limits" (3%) |
| 5a | the buy reaches the smallest order of the venue that fills it, where no pool route does (Ondo on Solana: $1) | `minBuyOf` | with a wallet named, Jupiter refuses smaller Ondo orders (ADR 0012) |
| 6 | network fee ≤ the strategy's `maxFeePct` of one buy | the strategy's (2%) | a buy over it would never run (`docs/FEES.md`) |
| 7 | the money can reach the chain within the bridge fee limit | `crossChain.maxBridgeFeePct` | `docs/CHAIN_LANES.md` |

The quote read for a buy is the smallest measured size that covers it. When that size is larger than the buy and fails, it proves
nothing about the buy ($1,000 of SPYon on BNB Chain lost 65% where $150 fitted, 2026-12-21): the option reads *unknown* and is
measured at the buy's own size, unless a smaller size fails too.

A bridged copy is told by its name or, for Binance's pegs and Wormhole's tokens whose names don't say, by address (`isBridgedCopy`).

A rule with missing data reads *unknown*: the option is listed, marked, and not recommended until assessed. Among options
that pass every rule the lowest `costPct.total` wins; ties go to the deeper pool, then to native issuance.

**An issuer the owner picks (ADR 0027).** Backpack Securities' tokens on Solana are listed and checked by the same rules, and are
never the engine's choice, however cheap: a placement ranks them behind the passing options it may choose and marks them
(`ownerPicked`), the basket editor doesn't offer them as one-click fallbacks, and they are outside the trusted universe. The
owner adds one by hand. Why: the issuer's own terms were not read, and one key can freeze, pause, move or burn every token. A
Backpack mint counts as verified (rule 1) only when CoinGecko lists it under the issuer's id **and** the mint, read on chain, is
under the issuer's pinned key and calls itself by the same ticker; Jupiter's tag alone lists nothing. A paused mint is halted
(rule 2), read at the sync and again before every buy.

The defaults are the engine's; an owner (or a strategy) may tighten them per request (`rules`), and loosening rules 1 to 3 is
not offered.

## Fees, measured

Every number the ranking uses is measured or read live, never assumed:

| Part | Source | Freshness |
|---|---|---|
| impact and venue fees | the last `get_tradability` at the size nearest above one buy: half the quoted round trip | refused after `maxQuoteAgeHours` (24 h) |
| network fee | the chain driver's estimate now (swap + approval), priced in USD | live |
| moving the money | the lane model (60 Relay quotes, CCTP) at the larger of one buy and the route's minimum transfer | dated (`MEASURED_AT`), re-quoted before any move |

Calibration (2026-12-17): Ethereum swaps cost about $0.10 to $0.30 of gas, so one buy there should be at least $5 to $15 to fit a
2% limit; Solana and BNB Smart Chain fit from cents. Moving money costs 0.02 to 0.2% at $1,000 and settles at the bridge limit
for small amounts. The price between USDT and USDC (7 to 22 bps that day) is a cost of its own: a chain whose venues want USDC
costs that much more to fund from USDT.

## The comparison

One endpoint, `POST /api/assets/placement` (`PlacementRequest` in, `Placement` out, `packages/shared/src/placement.ts`), answers for the
panel and for MCP. Its options are in rank order, and each says why it is where it is. `placement-compare.ts` adds this to the ranking and
never changes it.

| Field | Meaning |
|---|---|
| `state` | `best` (the engine's choice), `fine`, `fails`, `unmeasured` |
| `why` | for the last two, the one deciding reason: a `code`, with `usd` or `pct` where it has a figure, and an English `text` |
| `costPct.total` | impact + network fee + moving the money (counted only when `deposit` says where it lands). It and `impact` are null unless a quote proves this buy's own cost: another size's figure appears only in `checks` and `why` |
| `comfortableUsd`, `comfortableAtMax` | the largest size at 0.5% or less; `AtMax`: also the largest measured, so it may go further |
| `premiumPct` | stocks: the buy against the share price. Context, not in the cost. Null for Ondo and for a bStock with a multiplier, where dividends can't be told from a premium |
| `minBuy` | the smallest order of a venue the option needs, with its source and date; null once a pool route was measured to fill it |
| `betterVenue` | a venue that is off here and pays at least 0.5% more, or is the only one that quotes |
| `session` | stocks: whether the US session was open when measured; on the answer itself, whether it is open now |
| `queued`, `position` | waiting for a measurement, and its place in the queue |

The panel shows it as one component (`chain-comparison.tsx`), a line per token, in "Find an asset", under the token picker's list, and
behind each basket row's reason. Above the rows, one line says which chains the basket's money goes to and which token limits the batch.
Checked against live quotes: `docs/research/2026-12-21-placement-check.md`.

## The catalog

`GET /api/assets/catalog?kind&theme&buyUsd` (MCP `browse_assets`) lists assets by kind and theme, each row with the option the rules above
rank first and its cost, or the reason there is none. It ranks nothing itself, reads stored measurements only and asks for none: an asset is
measured when it is opened (ADR 0007). What an asset follows, what stands behind it (the metal, futures, miners) and its unit: `asset-rows.ts`, `funds.ts`.
Without `kind` it is every kind in one list. `q` searches tickers, names, token symbols and a company's other names (the exact ticker first); `chains` and `issuers`
take tokens away before the ranking, so each row's best is the best of what is left; `buyable`, `maxCostPct` and `sort` (`name`, `cost`) are about the whole list, not
the page (`asset-find.ts`). A filter never makes anything buyable: the rules above judge what is left. A row's cost is one buy's price impact, venue fees and network
fee together. The panel's "Find an asset" is this list, with a placement of the same buy over it when an asset is opened.
Funds are told from companies by the Nasdaq Trader directory, read daily, with a snapshot in the code. Decision: ADR 0012.

## Examples (live pools, 2026-12-17)

| Asset | Options | Pools | Placement |
|---|---|---|---|
| NVDA | NVDAx (xStocks) Solana · NVDAx Ethereum · NVDAon (Ondo) Ethereum · NVDAon BNB | $3.9M · $4.8k · $2.5M · $2.2k | money on Solana: NVDAx on Solana; money on Ethereum: NVDAon there; the thin two never |
| TSLA | TSLAx Solana · TSLAx Ethereum | $2.4M · $221 | Solana |
| Gold | XAUt (Tether) Ethereum · PAXG (Paxos) Ethereum and Solana, both issued by Paxos · XAUm (Matrixdock) on all three · XAUt0 (Tether's LayerZero copy) BNB and Solana | XAUt $15.2M · PAXG $20.9M and $174k · XAUt0 $2.1M and $1.0M | Ethereum on 2026-12-17; since PAXG on Solana and XAUm count as native, small buys fit there too; the bridged copies (XAUt0 had the tightest quote on 2026-12-17) only when the owner allows bridged tokens |

xStocks issues natively on Ethereum, BNB Smart Chain and Solana alike (its docs list 11 networks), so "xStocks belong on Solana"
is not a rule about the issuer: it is what the liquidity says today, and the algorithm reads it from data. If a BNB market
deepens, BNB starts to qualify on its own.

## Liquidity profile (ADR 0003)

Every token gets one profile, from executable quotes only (`packages/shared/src/liquidity.ts`). Buys read it too: a buy larger
than the depth that passes the strategy's impact limit is cut to it and the rest is bought in slices 30 minutes apart (ADR 0004).
A size the venue didn't answer (rate limit, closed market, missing data) reads as not measured, never as no liquidity.
When and how often a token is measured (priorities, a budget per provider, refresh by class, partial profiles, the ladder stopping
at the first size that doesn't fill, stocks at any hour) is ADR 0007; placement measures two options that break no rule at a
time, the best ranked first.

| Field | Meaning |
|---|---|
| cost at $10, $100, $1k, $10k | one way: the larger of half the round trip and the buy's impact |
| comfortable up to | the largest size within 0.5% (≈ ±1% depth), every smaller size within it too |
| tested up to | the largest size measured; nothing is claimed above it (the ladder stops at the first size that doesn't fill) |
| session | stocks: whether the US session was open when measured |
| grade at the buy size | deep (≤0.3% and comfortable to 10× the buy), ok (≤0.5%), thin (≤ the 1.5% limit, with the buy's small change), none, closed, unknown |
| pools, 24h volume | context only, never graded |

Measured live on 2026-12-17 (`docs/research/2026-12-17-liquidity.md`): xStocks and Ondo on Solana, bStocks on BNB, the natives and
big wrappers on their home chains are deep to $10k; Ondo on Ethereum only for some names; xStocks on Ethereum and BNB and most
copies away from home are not buyable at any useful size.

## KyberSwap as a second venue (Ethereum, BNB Chain; 2026-12-18)

Rule 4 asks for an executable quote from any venue; on Ethereum and BNB Chain the pinned routes see only the pools. KyberSwap's
aggregator also reaches market makers, and its price is read beside the pools' for every token whatever the setting says
(`venues.kyberswap`, off by default, owner only: a buy goes through it only when it is on and it pays `minAdvantageBps` more than the
pinned route). With the venue off a Kyber price is an alternative in tradability (not executable); with it on, the buy is the better
of the two, and that quote is what the profile reads. A Kyber outage (429, timeout) is "not measured", never "no liquidity".

Live on 2026-12-18 (~13:00 UTC, `GET /{chain}/api/v1/routes`, no key; fixtures in `apps/server/test/fixtures/kyber`):

| Swap | Kyber output | Through |
|---|---|---|
| $10,000 USDT to TSLAon, BNB Chain (pools hold ~$3.9k) | 26.68 TSLAon, $9,962 by Kyber's price (0.2% under) | `lunarbase`, `pmm-1` (RFQ) |
| $10,000 USDC to TSLAon, Ethereum (pools ~$6.4M) | 26.34 TSLAon, $9,840 by Kyber's price (1.6% under) | `wilbrr-prop`, `community-v3` |

What is pinned, and how it was verified (all 2026-12-18): the router `0x6131B5fae19EA4f9D964eAc0408E4408b66337b5`, the same on both chains,
is the `routerAddress` of every live `/routes` and `/route/build` answer on both; `eth_getCode` on publicnode's Ethereum and BSC RPCs
returns code; its source (MetaAggregationRouterV2, solc 0.8.9) is a full match on Sourcify (`sourcify.dev/server/v2/contract/{1,56}/0x6131…37b5`),
from which the `swap` entry point and its checks were read. The executor it calls, `0x8F10B468b06c6FD214B65F87778827F7D113f996`
(also on both), is the one in every live build; it has code on both chains but **no published source**, and the router's `isWhitelist` is
false for it (`swap`, unlike `swapGeneric`, does not read that list), so that pin rests on the API's answers alone. A new executor is refused
until added in `kyber-guard.ts`.

The guard (`chains/evm/kyber-guard.ts`), before the quote is offered and again before building: `to` is the pinned router, value is the
amount for the native coin and 0 otherwise; the calldata is exactly `swap` in canonical encoding (any other selector, and bytes the decoder
does not read, are refused); the executor is pinned and `approveTarget` empty; `srcToken`, `dstToken` and `amount` are what was asked; the input
goes to the executor alone; no fee receivers or amounts; `dstReceiver` is the wallet; no permit; flags are 0 or the 512 every live build carries;
`minReturnAmount` is at least our own floor (the route's output less the strategy's slippage) less one unit of Kyber's rounding. The router itself
checks the wallet's balance of the output token rises by that floor. Kyber builds nothing for a route that would not win, and no fee or referral
parameter is ever sent. Limits: 3 requests a second keyless (docs.kyberswap.com, "Rate Limits & Authentication"), spaced 350 ms here, with a
cool-down after a 429; a key goes as `X-Api-Key` to `https://api.kyberswap.com/swap` (the path was checked: a keyless call there answers 401).

Sources: docs.kyberswap.com/kyberswap-solutions/kyberswap-aggregator/aggregator-api-specification/evm-swaps; docs.kyberswap.com/developer-guide/start-here/rate-limits-and-client-id;
Sourcify v2 contract lookups above; live probes of 2026-12-18. Bought assets stay on the chain they were bought on (Money rule 3): nothing here moves money between chains.

## The panel (design, phase 2 of `CHAIN_LANES.md`)

Asset-first picker in the basket editor; the network picker goes away for multi-chain baskets.

1. **Kind**: a segmented control (Crypto · Stocks · ETFs · Commodities).
2. **Asset**: search by ticker or name; one row per asset (not per token): name, ticker, how many issuers.
3. **Issuer**: cards for each issuer of the asset, the recommended one preselected and marked; each card shows the cost per buy
   and the deciding fact in one line ("$3.9M in pools", "market maker quotes $100").
4. **Chain**: a small chip on the chosen card ("Solana") with a one-line reason on hover or tap. Changing it is under "Other
   networks", listing every option with the rule it fails.
5. The basket row shows asset, issuer chip, chain chip, weight; a row whose placement changed since it was added (a market
   thinned) shows a quiet warning with the better option.

Readiness: before saving, every row is checked at the basket's batch size; a row that no option can buy within the rules says
so and suggests the size from which it can.

## When a source is down (2026-12-22)

- Each list (CoinGecko, xStocks, Ondo, bStocks, Backpack, the fund directory) keeps its last whole copy; a short or empty answer is a failed read.
  Backpack's needs both CoinGecko's coin list and the chain: without either nothing new is listed and nothing known is dropped.
  An issuer's list that lacks over a tenth of the known tokens is believed after three reads a day apart that lack the same ones.
  `GET /api/diagnostics/providers` (kind `catalog`), the Tokens page and the finder show its age, and one warning is written when it is
  older than twice its interval.
- A symbol that is a coin and a share answers 409 `ambiguous` with both; `kind` decides.
- A token that isn't measured says why and when it is tried next (`wait`, `docs/LIQUIDITY.md`).
- Costs are for the row's share of the strategy's batch ($5 without one), with the fees of the strategy named in `strategyId`, by the
  executor's own rule (`engine/fees.ts`).
- One known asset of every kind is searched, placed and quoted by itself (`engine/self-check.ts`); one warning when one stops answering.

## Not done yet

- The picker itself (needs multi-chain baskets, `CHAIN_LANES.md` phase 2). Today the API, the MCP tool and the rules exist.
- Ondo's and xStocks' lists say which stablecoin each chain's primary market uses (xStocks: USDC on Solana and BNB, USDT and
  USDC on Ethereum); placement could read it to set a lane's coin.
- A verified source for crypto issuance (native or bridged): today crypto reads "not known" and passes rule 3, except a token
  whose name carries a bridge's mark (Binance-Peg, Wormhole, Portal, Bridged, Axelar, Multichain, Allbridge, Celer), which is a
  bridged copy (`bridgedByName`, 2026-12-18).
- Direct tokens of metals other than gold: none passed (ADR 0012); silver, copper, oil and the rest are bought as fund shares.
- Hours of exchanges outside the US: their shares are held back until then.

## Sources

Read on 2026-12-17.

- xStocks networks: https://docs.xstocks.fi/docs and https://docs.xstocks.fi/developers ; API `api.xstocks.fi/api/v2/public/assets`
  (deployments, stablecoins per network; `underlying.type` null for every asset)
- Ondo Global Markets on Ethereum, BNB Chain, Solana: https://www.theblock.co/post/369284 ; https://solana.com/news/ondo-global-markets-tokenized-stocks-etfs-solana
- XAUt native on Ethereum, XAUt0 as an OFT: https://defillama.com/rwa/asset/XAUT , https://defillama.com/rwa/asset/xaut0
- Market depth (±2%, ±1%): https://docs.coinmetrics.io/market-data/market-data-overview/liquidity/order-book-depth ;
  https://research.kaiko.com/insights/centralized-exchange-liquidity
- Pools: DexScreener search API, read-only, for XAUT, PAXG, NVDAx, NVDAon, TSLAx
