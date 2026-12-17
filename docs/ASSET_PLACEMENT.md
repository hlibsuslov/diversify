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
| 2 | not halted; chain enabled | always | |
| 3 | native issuance; a bridged or wrapped copy only if allowed | `allowBridged: false` | a bridge is one more thing that can fail |
| 4 | liquidity: an executable quote at the buy's size (any venue); pools against stablecoins and majors ≥ `minLiquidityUsd`, or a market maker, as a trust floor | $50,000 | pool size predicts cost badly both ways (ADR 0003, `docs/research/2026-12-17-liquidity.md`); a quote at the size is the measurement |
| 5 | impact + venue fees one way ≤ `maxOneWayCostPct` | 1.5% | half the round trip at which the engine calls a market "with limits" (3%) |
| 6 | network fee ≤ the strategy's `maxFeePct` of one buy | the strategy's (2%) | a buy over it would never run (`docs/FEES.md`) |
| 7 | the money can reach the chain within the bridge fee limit | `crossChain.maxBridgeFeePct` | `docs/CHAIN_LANES.md` |

A rule with missing data reads *unknown*: the option is listed, marked, and not recommended until assessed. Among options
that pass every rule the lowest `costPct.total` wins; ties go to the deeper pool, then to native issuance.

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

## Examples (live pools, 2026-12-17)

| Asset | Options | Pools | Placement |
|---|---|---|---|
| NVDA | NVDAx (xStocks) Solana · NVDAx Ethereum · NVDAon (Ondo) Ethereum · NVDAon BNB | $3.9M · $4.8k · $2.5M · $2.2k | money on Solana: NVDAx on Solana; money on Ethereum: NVDAon there; the thin two never |
| TSLA | TSLAx Solana · TSLAx Ethereum | $2.4M · $221 | Solana |
| Gold | XAUt (Tether) Ethereum · PAXG (Paxos) Ethereum · XAUt0 (Tether's LayerZero copy) BNB · XAUt0 and PAXG Solana | $15.2M · $20.9M · $2.1M · $1.0M and $174k | Ethereum by default; the bridged copies (XAUt0 had the tightest quote on 2026-12-17) only when the owner allows bridged tokens |

xStocks issues natively on Ethereum, BNB Smart Chain and Solana alike (its docs list 11 networks), so "xStocks belong on Solana"
is not a rule about the issuer: it is what the liquidity says today, and the algorithm reads it from data. If a BNB market
deepens, BNB starts to qualify on its own.

## Liquidity profile (ADR 0003)

Every token gets one profile, from executable quotes only (`packages/shared/src/liquidity.ts`). Buys read it too: a buy larger
than the depth that passes the strategy's impact limit is cut to it and the rest is bought in slices 30 minutes apart (ADR 0004).
A size the venue didn't answer (rate limit, closed market, missing data) reads as not measured, never as no liquidity.

| Field | Meaning |
|---|---|
| cost at $10, $100, $1k, $10k | one way: the larger of half the round trip and the buy's impact |
| comfortable up to | the largest size within 0.5% (≈ ±1% depth), every smaller size within it too |
| tested up to | the largest size measured; nothing is claimed above it |
| grade at the buy size | deep (≤0.3% and comfortable to 10× the buy), ok (≤0.5%), thin (≤ the 1.5% limit), none, closed, unknown |
| pools, 24h volume | context only, never graded |

Measured live on 2026-12-17 (`docs/research/2026-12-17-liquidity.md`): xStocks and Ondo on Solana, bStocks on BNB, the natives and
big wrappers on their home chains are deep to $10k; Ondo on Ethereum only for some names; xStocks on Ethereum and BNB and most
copies away from home are not buyable at any useful size.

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

## Not done yet

- The picker itself (needs multi-chain baskets, `CHAIN_LANES.md` phase 2). Today the API, the MCP tool and the rules exist.
- Ondo's and xStocks' lists say which stablecoin each chain's primary market uses (xStocks: USDC on Solana and BNB, USDT and
  USDC on Ethereum); placement could read it to set a lane's coin.
- A verified source for crypto issuance (native or bridged): today crypto reads "not known" and passes rule 3, except a token
  whose name carries a bridge's mark (Binance-Peg, Wormhole, Portal, Bridged, Axelar, Multichain, Allbridge, Celer), which is a
  bridged copy (`bridgedByName`, 2026-12-18).
- More commodities (silver, oil) and their issuers' pinned addresses.

## Sources

Read on 2026-12-17.

- xStocks networks: https://docs.xstocks.fi/docs and https://docs.xstocks.fi/developers ; API `api.xstocks.fi/api/v2/public/assets`
  (deployments, stablecoins per network; `underlying.type` null for every asset)
- Ondo Global Markets on Ethereum, BNB Chain, Solana: https://www.theblock.co/post/369284 ; https://solana.com/news/ondo-global-markets-tokenized-stocks-etfs-solana
- XAUt native on Ethereum, XAUt0 as an OFT: https://defillama.com/rwa/asset/XAUT , https://defillama.com/rwa/asset/xaut0
- Market depth (±2%, ±1%): https://docs.coinmetrics.io/market-data/market-data-overview/liquidity/order-book-depth ;
  https://research.kaiko.com/insights/centralized-exchange-liquidity
- Pools: DexScreener search API, read-only, for XAUT, PAXG, NVDAx, NVDAon, TSLAx
