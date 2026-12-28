# Liquidity across issuers and chains: measurements of 2026-12-17

Read-only measurements by four research agents, each checked by a second agent that re-ran a sample of the requests and re-read
the sources (41 of 46 claims confirmed, 5 uncertain, none refuted). Time: 21:00 to 21:50 UTC, US after-hours (xStocks reported
the "extended" session). Nothing was signed. These numbers are a snapshot: quotes moved 0.04 to 0.25 points between two runs
minutes apart, and one EVM venue (OpenOcean's "Ondo" source) disappeared within 17 minutes. They set thresholds and defaults; the
engine itself always measures again (`docs/ASSET_PLACEMENT.md`, "Liquidity profile").

*Later: [2026-12-28](2026-12-28-stock-routes.md) asked market makers and solvers too; "usable size: none" for xStocks on Ethereum and BNB Chain below is true of pools and aggregators over pools.*

Method: DexScreener token-pairs for pools and 24h volume; executable quotes at $10, $100, $1,000 and $10,000 from Jupiter (Metis
and Ultra, which includes JupiterZ market makers) on Solana and from KyberSwap and OpenOcean on Ethereum and BNB Smart Chain.

## Tokenized stocks and ETFs

19 underlyings, 127 issuer tokens. "Impact" is the quote's price against the token's own $10 price (which already contains spread
and fees, so it understates cost); "max <1%" is the largest tested size within 1%. x = xStocks, on = Ondo, B = bStocks (Binance);
J-Z = JupiterZ market makers, PMM = private market maker.

| token | chain | pools $ | 24h vol $ | impact % @10/100/1k/10k | max <1% | source @10k |
|---|---|---|---|---|---|---|
| NVDAx | SOL | 4.5M | 8.1M | 0/0/0/0 | $10k | Metis AMM |
| NVDAon | SOL | 0 | 0 | 0/0/0/-0.1 | $10k | Ultra J-Z |
| NVDAon | ETH | 2.7M | 384k | 0/0.1/0.2/0.6 | $10k | Kyber prop/v3 |
| NVDAon | BSC | 161k (98% meme-paired) | 7k | 0/0.1/3.5/251 | $100 | Kyber |
| NVDAB | BSC | 4.8M | 3.6M | 0/-0.1/-0.1/0 | $10k | Kyber PMM |
| TSLAx | SOL | 2.6M | 1.0M | 0/0/0/0.1 | $10k | Metis |
| TSLAon | SOL | 0 | 0 | 0/0/-0.1/0 | $10k | Ultra J-Z |
| TSLAon | ETH | 8.4M | 859k | 0/0.4/0.6/0.7 | $10k | Kyber |
| TSLAon | BSC | 3k | 55 | 0/0/0/0 | $10k | Kyber pmm-1 |
| TSLAB | BSC | 2.6M | 1.4M | 0/0/0.1/0.1 | $10k | Kyber |
| AAPLx | SOL | 597k | 116k | 0/0.1/0.1/0.1 | $10k | Ultra J-Z |
| AAPLon | SOL | 0 | 0 | 0/0/0/0 | $10k | Ultra J-Z |
| AAPLon | ETH | 11k | 3k | 0/0.4/-1.4/-1.4 | $10k | OpenOcean "Ondo" |
| AAPLon | BSC | 11k | 250 | 0/1.4/31/534 | $10 | - |
| AAPLB | BSC | 1.0M (43% major-paired) | 403k | 0/0.1/0.1/0.1 | $10k | Kyber |
| MSFTx | SOL | 633k | 228k | 0/0/0.1/0.1 | $10k | Ultra J-Z |
| MSFTon | SOL | 0 | 0 | 0/0/0/0 | $10k | Ultra J-Z |
| MSFTon | ETH | 0 | 0 | 0/1.8/5.3/13 | $10 | - |
| MSFTon | BSC | 110 | 0 | 0/10/245/1142 | none | - |
| MSFTB | BSC | 164k | 10k | 0/0.1/0.2/0.3 | $10k | Kyber PMM |
| GOOGLx | SOL | 2.2M | 1.2M | 0/0/0/0.1 | $10k | Ultra J-Z |
| GOOGLon | SOL | 0 | 0 | 0/0/0/0 | $10k | Ultra J-Z |
| GOOGLon | ETH | 27k | 3k | 0/0.6/0.2/0.2 | $10k | OpenOcean "Ondo" |
| GOOGLon | BSC | 4k | 284 | 0/0.5/5.3/222 | $100 | - |
| GOOGLB | BSC | 1.1M | 427k | 0/0/0.1/0.1 | $10k | Kyber |
| AMZNx | SOL | 576k | 157k | 0/0/0.1/0.1 | $10k | Ultra J-Z |
| AMZNon | SOL | 0 | 0 | 0/0/-0.1/0 | $10k | Ultra J-Z |
| AMZNon | ETH | 5k | 136 | 0/0.4/0.1/0.1 | $10k | OpenOcean "Ondo" |
| AMZNon | BSC | 5k | 195 | 0/3.5/38/343 | $10 | - |
| AMZNB | BSC | 94k | 21k | 0/0/0.1/0.9 | $10k (edge) | Kyber |
| METAx | SOL | 1.1M | 936k | 0/0/0.1/0.1 | $10k | Metis |
| METAon | SOL | 0 | 0 | 0/0/0/0 | $10k | Ultra J-Z |
| METAon | ETH | 1.1M | 295k | 0/0.7/0.7/1.3 | $1k | Kyber |
| METAon | BSC | 289 | 5 | 0/24/160/689 | none | - |
| METAB | BSC | 301k | 73k | 0/0/0/0 | $10k | Kyber |
| COINx | SOL | 1.0M | 136k | 0/0/0.1/0.1 | $10k | Ultra J-Z |
| COINon | SOL | 0 | 0 | 0/0.1/0.1/0.1 | $10k | Ultra J-Z |
| COINon | ETH | 2k | 193 | 0/0.2/0/0 | $10k | OpenOcean "Ondo" |
| COINon | BSC | 3k | 142 | 0/0.8/8.8/419 | $100 | - |
| COINB | BSC | 6k | 230 | 0/0.8/7.7/69 | $100 | - |
| MSTRx | SOL | 1.3M | 585k | 0/0/0.1/0.1 | $10k | Ultra J-Z |
| MSTRon | SOL | 0 | 0 | 0/0/-0.1/-0.1 | $10k | Ultra J-Z |
| MSTRon | ETH | 3k | 214 | 0/0.2/0.6/4.2 | $1k | Kyber prop |
| MSTRon | BSC | 244 | 12 | 0/-0.2/-0.2/455 | $1k | Kyber pmm-1 |
| MSTRB | BSC | 205k | 80k | 0/-0.1/-0.1/0.1 | $10k | Kyber PMM |
| SPYx | SOL | 2.9M | 2.2M | 0/0/0/0 | $10k | Metis |
| SPYon | SOL | 0 | 0 | 0/0/0/0 | $10k | Ultra J-Z |
| SPYon | ETH | 61k | 6k | 0/0/0.2/2.2 | $1k | Kyber |
| SPYon | BSC | 806 | 236 | 0/0.8/63/754 | $100 | - |
| SPYB | BSC | 1.1M (31% major-paired) | 248k | 0/0/0/0 | $10k | Kyber |
| QQQx | SOL | 2.6M | 311k | 0/0/0/0 | $10k | Metis |
| QQQon | SOL | 0 | 0 | 0/0/0/-0.1 | $10k | Ultra J-Z |
| QQQon | ETH | 42k | 6k | 0/0.6/0.9/3.1 | $1k | Kyber |
| QQQon | BSC | 2k | 373 | 0/0.4/6.1/462 | $100 | - |
| QQQB | BSC | 3.6M | 4.3M | 0/0/0/0 | $10k | Kyber |
| GLDx | SOL | 1.9M (55% major-paired) | 1.5M | 0/0/0/0.1 | $10k | Metis |
| GLDon | SOL | 0 | 0 | 0/-0.1/-0.1/-0.1 | $10k | Ultra J-Z |
| GLDon | ETH | 0 | 0 | 0/24/237/1308 | none | - |
| GLDon | BSC | 4k | 70 | 0/0.4/4.3/154 | $100 | - |
| HOODx / HOODon | SOL | 966k / 0 | 114k / 0 | ≤0.2 | $10k | Metis, J-Z |
| HOODB | BSC | 181k | 19k | ≤0 | $10k | Kyber |
| CRCLx / CRCLon | SOL | 3.8M / 0 | 1.8M / 0 | ≤0.1 | $10k | |
| CRCLon | ETH | 2.3M | 332k | ≤0.2 | $10k | |
| CRCLB | BSC | 693k | 172k | ≤0.1 | $10k | |
| PLTRx / PLTRon | SOL | 201k / 0 | 74k / 0 | ≤0.1 | $10k | |
| PLTRon | ETH | 1.3M | 387k | 0 at 1k and 10k | $10k | |
| PLTRB | BSC | 236 | 21 | 0/13/61/440 | none | |

All xStocks tokens on Ethereum and BNB Smart Chain (12 assets × 2 chains): pools are $0 to $5k. Quotes are +22% to +1,400% at $1,000. The $10 price is often 200 to 900% above the reference (junk pools). Usable size: none.

All xStocks tokens on Ethereum and BNB Smart Chain (12 assets × 2 chains): pools $0 to $5k, quotes +22% to +1,400% at $1,000,
the $10 price often far above the reference. Usable size: none.

What it says:
- **Solana**: xStocks (pools plus market makers) and Ondo (market makers only, no pools at all) are both deep to $10k for every
  name sampled. Ondo on Solana needs the order route (JupiterZ); through pools alone it looks unbuyable.
- **BNB Smart Chain**: bStocks are deep for the big names; Ondo and xStocks there are not, and NVDAon's $161k of pools is 98%
  against one meme coin.
- **Ethereum**: Ondo only for some names (TSLAon, NVDAon, CRCLon, PLTRon to $10k; METAon, SPYon, QQQon, MSTRon to about $1k).
- Prices of one share differ by issuer by 0.1 to 1%, mostly the tokens' share multipliers (Solana Token-2022 ScaledUiAmount:
  SPYx 1.00747, SPYon 1.00947, TQQQx 2.0117): compare per share, never per token.
- Most xStocks volume is bot-driven (Jupiter's organic-volume fields): volume is never a liquidity signal.

## Crypto and gold

RT = buy with a stablecoin, sell straight back, %; one way is about half, though thin markets are asymmetric (Wormhole UNI at $10k:
buy 56.9%, half the round trip 30.8%). Pools are summed over up to 30 pairs.

| Asset | Chain | Token | Status | RT % | Pools / vol 24h | Gas per swap |
|---|---|---|---|---|---|---|
| BTC | ETH | WBTC | – | 0.28 / 0.04 / 0.02 / 0.03 | $215M / $111M | $0.11 |
| BTC | ETH | cbBTC | – | 0.14 / ~0 / ~0 / 0.02 | $104M / $31M | $0.14 |
| BTC | BSC | BTCB | Binance | 0.02 / ~0 / ~0 / 0.05 | $38M / $64M | $0.03 |
| BTC | BSC | WBTC 0x0555 | BitGo, CG-listed | 0.05 / 0.05 / 0.07 / 0.16 | $1.9M (top pool has $0 volume) | – |
| BTC | SOL | cbBTC | – | 0.03 / ~0 / 0.03 / 0.02 | $10M / $16M | – |
| BTC | SOL | WBTC Wormhole 3NZ9 | – | 0.03 / 0.03 / 0.04 / 0.05 | $4.2M / $15M | – |
| BTC | SOL | WBTC BitGo 5XZw | – | 0.13 / 0.12 / 0.16 / 0.43 | $89k | – |
| ETH | ETH | WETH | – | 0.07 / 0.03 / 0.01 / 0.03 | $283M | $0.17 |
| ETH | BSC | Binance-Peg ETH | – | 0.03 / 0.01 / 0.02 / 0.07 | $30M | $0.01 |
| ETH | SOL | WETH Wormhole | – | 0.03 / 0.02 / 0.03 / 0.11 | $4.0M | – |
| SOL | SOL | native | – | 0.01 / 0.01 / 0.02 / 0.03 | $48M | – |
| SOL | BSC | Binance-Peg SOL | – | 0.06 / 0.10 / 0.16 / 0.62 | $2.0M | – |
| SOL | ETH | Wormhole SOL | – | 0.53 / 0.54 / 0.66 / 0.98 | $1.7M | – |
| BNB | BSC | WBNB | – | 0.05 / 0.01 / 0.02 / 0.04 | $30M | – |
| BNB | ETH | legacy ERC20 BNB | – | 0.80 / 1.99 / 2.27 / 5.31 | $169k | – |
| BNB | SOL | Wormhole BNB | – | 0.32 / 0.40 / 1.26 / 5.31 | $159k | – |
| LINK | ETH | LINK | – | 0.24 / 0.03 / 0.07 / 0.08 | $20M | – |
| LINK | BSC | Binance-Peg 0xF8A0 | – | 0.23 / 0.49 / 0.60 / 1.11 | $1.9M | – |
| LINK | BSC | Chainlink's own 0x4044 | – | – | 0 pools | – |
| LINK | SOL | CCIP Linkh | – | 0.62 / 0.63 / 0.99 / 10.06 | $98k | – |
| UNI | ETH | UNI | – | ~0 / 0 / 0.02 / 0.08 | $22M | – |
| UNI | BSC | Binance-Peg 0xbf51 | – | 0.10 / 0.43 / 0.63 / 1.14 | $1.6M | – |
| UNI | SOL | uniHfu | provenance unknown | 0.43 / 0.43 / 0.45 / 2.54 | – | – |
| UNI | SOL | Wormhole UNI | – | 0.93 / 4.65 / 16.8 / 61.5 | – | – |
| Gold | ETH | XAUt | – | 0.21 / 0.07 / 0.17 / 0.23 | $15.2M / $3.9M | $0.10 |
| Gold | ETH | PAXG | – | 0.10 / 0.10 / 0.10 / 0.23 | $20.9M / $3.7M | $0.12 |
| Gold | BSC | XAUt0 | – | 0.05 / 0.02 / 0.02 / 0.08 | $2.1M / $0.73M | $0.01 |
| Gold | SOL | XAUt0 | – | 0.07 / 0.05 / 0.16 / 0.63 | $1.0M | – |
| Gold | SOL | PAXG | Paxos-listed | 0.13 / 0.11 / 0.13 / 0.42 | $174k | – |
| Gold | BSC | Binance-Peg PAXG 0x7950 | – | Kyber answered 400 | 0 pools | – |

What it says:
- Natives and the big wrappers are deep everywhere they are native: WETH, WBTC, cbBTC on Ethereum; BTCB, WBNB, Binance-Peg ETH on
  BNB; SOL, cbBTC, Wormhole WBTC and WETH on Solana.
- Copies away from home are thin: Wormhole SOL on Ethereum, ERC-20 BNB, Wormhole BNB, LINK and UNI off Ethereum.
- Gold: XAUt and PAXG on Ethereum are deep; Tether's XAUt0 on BNB had the tightest gold quote of all, through a proprietary AMM;
  XAUt0 and PAXG on Solana are fine to $1k. XAUt0 and Solana PAXG are the issuers' own LayerZero copies (bridged).
- A fake "BNB" on Ethereum showed $339.7M of "liquidity" with zero volume: pool figures of unverified addresses mean nothing.

## Methodology (what serious players do)

- CoinMarketCap's liquidity score simulates buys and sells from $100 to $200k on both sides; Kaiko scores depth at 0.1% and 2%
  (and found 2% more gamed than 1%), spread and venue concentration, by percentile; Coin Metrics reports depth bands 0.1% to 10%.
- In a constant-product pool +1% depth is about 0.25% of TVL; in a concentrated range it is up to 200 times more. So TVL
  overstates depth (liquidity out of range, one-sided, priced by its own thin pool) as often as it understates it (concentrated
  liquidity, proprietary AMMs, market makers). Measured on Solana at $10k to $50k, TVL predicted costs 10 to 40 times too high.
- Average cost is about half the marginal move: "largest buy within 0.5% one way" ≈ ±1% depth, "within 1%" ≈ ±2% depth.

## Open

- Weekend and closed-session behaviour of xStocks and Ondo quotes; quotes at regular US hours.
- Real fills against quotes (market makers have last look and minimum sizes): a quote is not a fill.
- A second keyless EVM aggregator to cross-check KyberSwap; UniswapX, 1inch Fusion and 0x need keys.
- Issuer lists for WBTC, cbBTC and BTCB (addresses rest on CoinGecko plus Uniswap's list or Jupiter's verified flag).

Compact data: `docs/research/data/2026-12-17/` (stocks and ETFs, crypto and gold, TVL against executable cost). The thresholds
derived from them are in `packages/shared/src/liquidity.ts` and `packages/shared/src/placement.ts`, each with its reason.
