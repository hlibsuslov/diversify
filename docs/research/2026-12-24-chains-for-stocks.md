# Which chain next, for tokenized stocks and ETFs (2026-12-24)

Question: on which chain, beyond Solana, BNB Smart Chain and Ethereum, can a self-custody wallet actually **buy** tokenized stocks
and ETFs through a DEX, an aggregator or a market maker, and what would that chain add.

**Status of the evidence.** Nothing here was measured by us. This container's network refuses the market hosts (DexScreener,
GeckoTerminal, DefiLlama, KyberSwap, xStocks, rwa.xyz: proxy 403 on 2026-12-24) and page fetches, so every outside figure is
DOCUMENTED from web search results read on 2026-12-24, mostly secondary press quoting Token Terminal, rwa.xyz, Birdeye, Dune and
DefiLlama. Each carries its date and source ([n] in "Sources"). Figures marked *memory* rest on the author's memory only. The ranking
is therefore a plan for what to measure first, not a placement rule: by ADR 0003 only an executable quote proves liquidity, and
"What to measure" at the end lists the quotes that would confirm or overturn it.

## Answer

| Rank | Chain | Verdict |
|---|---|---|
| 1 | **Base** | The only new chain with a native issuer, USDC-paired pools of millions and a keyless route. Add first. |
| 2 | **Robinhood Chain** (4663) | Real stock liquidity, but it is paired with USDG and WETH, there is no Circle USDC, and much volume is memecoin pairs. Needs an owner decision on Money rule 3 before any code. |
| 3 | **Arbitrum One** | Right money (native USDC), no proven stock market. Worth it only as a cheap chain for crypto; measure xStocks there before claiming anything. |
| – | Hyperliquid, Mantle, Ink, TON, Tron, Monad, Optimism, X Layer | xStocks are issued there natively; reported DEX liquidity is zero or unproven. Add nothing today. |
| – | Avalanche, Sui, Plume, Sei | Value is permissioned (Securitize, Dinari) or nothing was found. Not candidates. |

Before any chain: **Backpack Securities tokens on Solana (via Sunrise)** are a new issuer on a chain already supported, reported
at more than half of Solana's weekly stock volume [14]. That is a token provider, not a chain, and is the cheapest coverage gain.

Honest size of the gain from Base: for the megacaps the engine already buys, **close to nothing on cost** (Solana and BNB fill
$10 to $10k within 0.1% and cost cents in gas, `docs/research/2026-12-17-liquidity.md`). The gain is (a) tickers only Coinbase
issues (ANTc, 11 iShares ETF tokens; how many of the 260 are not at Ondo or xStocks is NOT FOUND), (b) a fourth independent
issuer for the same shares, (c) deposits that land on Base as USDC buy there without a bridge.

## Why the published shares disagree

Reports give Ethereum 22 to 49%, BNB Chain 22 to 50%, Solana 15 to 31%. They are answering four different questions.

| What is measured | Says | Does not say | Who reports it |
|---|---|---|---|
| **Issued value** (supply × price, by chain) | where tokens sit | whether they can be bought; includes tokens in exchange and custody wallets and permissioned shares | rwa.xyz, Token Terminal, DWF "value", Sentora |
| **DEX volume** | where swaps happen | depth; inflated by memecoin pairs, bots, market-maker addresses | Birdeye, Dune, DWF "spot DEX volume" |
| **Pool depth** (TVL) | a floor for trust | cost at a size (ADR 0003: off by 10 to 40× both ways) | DexScreener, DefiLlama |
| **Executable quotes** (pools, propAMM, RFQ) | what a buy costs at its size | nothing else needed | only a quote; nobody publishes it by chain |

Issued value, by source:

| Source, date | Total | Ethereum | BNB Chain | Solana | Others | Note |
|---|---|---|---|---|---|---|
| rwa.xyz via FRNT, early Oct 2026 [1] | $3.32B | 22.7% ($753M) | 39.2% ($1.3B) | 15.0% ($499M) | Avalanche $291M | counts Securitize's permissioned shares |
| DWF Labs, week of 2026-10-05 [2] | $3.8B | 22% (50% in Jan) | 32% (9% in Jan) | – | Avalanche 9% | 18 networks |
| Binance Research, mid-Sep 2026 [3] | – | – | ~34% (~$1B) | – | – | bStocks + Ondo on BNB |
| Token Terminal, undated [4] | – | behind | Solana + BNB ≈ 67% | | | **ETFs excluded** |
| Sentora, undated [4] | – | 49% | 22% | 23% | – | scope unknown |
| Crypto Briefing, undated [5] | $1.6B | 41.1% | 27.8% | 29.6% | – | half the total of the others: older or narrower |
| crypto.news, undated [4] | – | – | 42.6% | – | – | – |

Reasons, in order of size:

1. **Date.** bStocks started in June 2026 and reached $983M [6]; Ethereum's share halved in ten months [2]. A snapshot three
   months old describes another market.
2. **ETFs in or out.** ETFs are a large part of Ondo's value on Ethereum; excluding them flips the order [4].
3. **Permissioned and custodial value.** Avalanche's 9% is Securitize stock ($123M by 2026-12-16, down 41% in a month [7]) that
   an ordinary wallet cannot buy (*memory* for the whitelist). bStocks trade mostly on Binance's order book [8], so much of BNB
   Chain's value sits in exchange wallets.
4. **Total.** $1.6B to $3.9B depending on which issuers a tracker follows; shares of different totals don't compare.

DEX volume tells yet another story:

| Source, period | Solana | BNB Chain | Robinhood Chain | Base |
|---|---|---|---|---|
| DWF Labs, Oct 2026 [2] | 31% (99.8% in Jan) | 25% | 26% | 18% |
| Token Terminal / RWA Foundation, 90 days to 2026-10-04 [9] | 15.1% | 49.6% | 30.0% | – |
| Birdeye, 2026-01-01 to 12-05 ($89.8B) [10] | 22% (86% in 2025) | – | 23% of volume from 4% of supply | – |

Birdeye itself says this volume is not organic demand: memecoin launchpads use stock tokens as the quote asset, memecoin pairs were
about 46% of Robinhood Chain's weekly stock volume in late July, and the median holding time there was 18.3 minutes [10][11].
CoinGecko: 85% of trading is on venues where one issuer has more than 90% of the volume [12]. **Volume ranks chains by
speculation, value by custody; neither ranks them by what a $50 buy costs.** That is rule 4, restated for chains.

## Issuers and where their tokens are native

| Issuer | Chains (native) | Tickers | Ordinary wallet can hold and swap? | Supported today |
|---|---|---|---|---|
| Ondo Global Markets ("Ondo Stocks" since 2026-07-13) | Ethereum, BNB Chain, Solana; no fourth chain found [13] | 470+ (Jul 2026) [13] | yes; non-US | yes |
| xStocks (Backed / Payward) | Ethereum, Solana, Arbitrum, Optimism, BNB Chain, Mantle, Ink, HyperEVM, Monad, X Layer, TON, Tron [15]; Base is **not** on the issuer's list | 700+, 1,100+ announced for Monad [15] | yes; non-US | on 3 chains |
| bStocks (BTech / Binance) | BNB Chain only [8] | 35+ [8] | yes (plain BEP-20); issuer terms not read | yes |
| Backpack Securities (via Sunrise) | Solana [14] | SPCX, MU, SNDK, DRAM, +20 in Sep 2026 | withdrawn to any Solana wallet; DEX trading via Jupiter, Raydium [14] | **no** |
| Coinbase Tokenized Stocks | **Base** only [16] | 4 at launch (2026-08-24), 260 by 2026-12-09, +11 iShares ETFs on 12-16 [16][17] | no wallet whitelist; Reg S (non-US); issuer keeps a transfer blocklist and a redeem allowlist [18] | no |
| Robinhood Stock Tokens | **Robinhood Chain** only [19] | 190+ [20] | standard ERC-20, no allowlist found; not for US persons, limits for UK, Canada, Switzerland [19] | no |
| Dinari dShares | Ethereum, Arbitrum, Base, Avalanche; Solana, Sei planned [21] | 724 | eligible US investors after onboarding; ~$10M in total, own order book $6.5k/day [21] | no (not open) |
| Securitize | Avalanche, Solana [7] | few | no (*memory*: transfer-restricted) | no |

Every chain the engine has is the home of at least one issuer; the two issuers it cannot reach each live on exactly one chain it
lacks. That is the whole case for new chains.

## Candidates

### 1. Base (Coinbase Tokenized Stocks)

| | | Source |
|---|---|---|
| Issuance | native, Coinbase's own; "B20" standard (a precompile), 8 decimals; tokens end in `c` (NVDAc, AAPLc, ANTc) | [18][17] |
| Restrictions | secondary transfers need no whitelist; unverified holders cannot redeem or vote; a policy registry holds a transfer blocklist; Coinbase's own app blocks US users | [16][18] |
| Tickers | 260 securities (2026-12-09); 11 iShares ETFs (Treasuries, gold, international) since 12-16; ANTc (Anthropic) | [17][22] |
| Volume | cumulative DEX volume above $10B by 2026-12-09; $5.1B in 30 days, 97.5% on Aerodrome Slipstream (Token Terminal) | [22] |
| Depth | NVDAc/USDC pool about $4.28M with $40.9M traded in 24 h (about 2026-12-10); another check: $2.11M, the largest of ten core pools totalling $12.97M, and a **$100,000 quote 0.13% (sell) and 0.16% (buy) off** | [22][23] |
| Unknown | depth of the other ~250 tickers; press warns "liquidity tests reveal gaps" | [23] |
| Venue for a bot | Aerodrome pools directly; Coinbase names 0x, LiFi and KyberSwap as routes | [17] |
| Key | KyberSwap: keyless (as on Ethereum and BNB today, `kyber-venue.ts:11`); that its Base endpoint returns these tokens is NOT VERIFIED. 0x: key required | [24] |
| Stablecoin | native USDC, the quote asset of the pools; CCTP reaches it (*memory*) | [16] |
| Small buys | gas of a cent or less (*memory*; `chain-cost` measures) | – |

Adds: a fourth issuer; tickers only Coinbase has; buys with no bridge for USDC that lands on Base. For NVDA, AAPL, TSLA and the
like at $10 to $100: nothing measurable over Solana.
Risks: the issuer's blocklist is a new kind of halt (a blocked wallet cannot sell); B20 is a precompile, so "verify the contract's
code" in the guard has no bytecode to read; a token four months old.

### 2. Robinhood Chain (Robinhood Stock Tokens)

| | | Source |
|---|---|---|
| Chain | Arbitrum Orbit L2, chain id 4663 (third-party sources; the official page shows the testnet's 46630), ETH for gas, mainnet 2026-07-01 | [19][25] |
| Issuance | native, Robinhood Assets (Jersey); ERC-20 with 18 decimals and an ERC-8056 `uiMultiplier()`; only authorised participants mint | [20] |
| Restrictions | holdable and transferable by any wallet; not offered to US persons; limits for UK, Canada, Switzerland | [19] |
| Tickers | 190+ | [20] |
| Volume | $29.7M a day in late July (Dune, market maker excluded), cumulative above $3B after two months; 23% of the sector's 2026 DEX volume | [11][10] |
| Depth | stock-token value on chain: $11M, $12.8M and "above $170M" in three sources. Unresolved | [26] |
| Venues | Uniswap v3 pools against WETH and USDG; the propAMM Rialto; RFQ through 0x (190+ tokens); KyberSwap says its aggregator is live | [20][24][27] |
| Key | 0x: required. KyberSwap: keyless if the claim holds (NOT VERIFIED) | [24] |
| Stablecoin | **USDG (Paxos). No native Circle USDC**: one source reports $3.9M of USDC on the chain and says bridges convert USDC to USDG on arrival; another lists USDC as live without an address | [25][27] |

Adds: Robinhood's own tickers (overlap with Ondo and xStocks not counted) and a deep-looking venue for the popular names.
Blocks: Money rule 3 moves money between chains only as USDT or USDC. Buying here means holding USDG, or a USDC to USDG swap
before every buy, or accepting a bridge that converts on arrival. Each is an owner decision. Second, the volume is the least
organic of any chain [10][11]: placement must never read it.

### 3. Arbitrum One

xStocks are native (about 700 assets, $28M of value [28]); Dinari is there but closed; Robinhood's older EU tokens there don't
leave its app [19]. DEX depth for xStocks on Arbitrum: NOT FOUND. Given that xStocks pools on Ethereum and BNB were $0 to $5k on
2026-12-17, the prior is "none". Native USDC and USDT, the existing `EvmDriver`, keyless KyberSwap (*memory*). It adds no ticker
and no issuer. It is a candidate for cheap crypto buys and as a USDC hub, which is `chain-cost`'s question, not this one's.

### Not candidates today

| Chain | What is there | Why not |
|---|---|---|
| Hyperliquid (HyperCore spot, HyperEVM) | xStocks spot order books since 2026-08-10, 5 to 10 tickers [29] | all ten showed zero 24 h volume on 2026-08-12 [29]; an order book, not a swap: a driver family of its own |
| Mantle | xStocks, about $4.5M of value, TSLA about 250 holders [30] | "essentially zero DEX liquidity" by DexScreener, July 2026 [30]; trades on Bybit |
| TON | xStocks in TON wallets [31] | STON.fi says it runs no xStocks pools; swaps go through Omniston (RFQ, escrow) [31]; new driver family |
| Tron, Ink, Monad, Optimism, X Layer | xStocks listed as native [15] | no liquidity figure found for any |
| Avalanche | Securitize ($123M, falling), Dinari [7][21] | permissioned |
| Sui, Plume, Sei, Polygon | nothing found for stocks (Dinari plans Sei [21]) | – |

## Scoring anyone can redo

Gate first: a chain scores only if an ordinary wallet can hold and swap the token with no onboarding (AGENTS.md rules 1 to 3
decide the token; this gate decides the chain). Then six criteria, 0 to 3 each, weighted; maximum 30. "Not found" scores 0, never a guess.

| | Criterion | Weight | 0 | 1 | 2 | 3 |
|---|---|---|---|---|---|---|
| B | Proven depth of natively issued stock tokens | ×3 | none or not found | one source, under $100k pools | pools of millions or a market maker, some names | quotes at $10k within 0.5% for most names |
| A | A route a bot can use | ×2 | none | own API or order book | aggregator with a key, or pools only | keyless aggregator plus pools |
| D | Money fits rule 3 | ×2 | no USDC or USDT | bridged only | native, not the pools' quote asset | native and the quote asset |
| C | Tickers or issuers the three chains lack | ×1 | none | some overlap unknown | a new issuer with unique tickers | hundreds unique |
| E | A $10 buy within `maxFeePct` | ×1 | no | – | – | yes |
| F | Volume against stablecoins, not memecoins | ×1 | unknown | mostly memecoin or bot | mixed | stablecoin pairs dominate |

| Chain | B | A | D | C | E | F | Score | Weakest evidence |
|---|---|---|---|---|---|---|---|---|
| Base | 2 | 3 | 3 | 2 | 3 | 3 | **26** | A: KyberSwap on these tokens not verified (2 if false: 24); E from memory |
| Robinhood Chain | 2 | 2 | 0 | 1 | 3 | 1 | **15** | B: depth sources differ 15× |
| Arbitrum One | 0 | 3 | 3 | 0 | 3 | 0 | **15** | B not found, not measured |
| Mantle | 0 | 3 | 1 | 0 | 3 | 0 | 11 | A, D from memory |
| Hyperliquid | 0 | 1 | 2 | 0 | 3 | 0 | 9 | D from memory |
| TON | 0 | 1 | 1 | 0 | 3 | 0 | 7 | – |
| Solana (for scale) | 3 | 3 | 3 | – | 3 | 2 | 28+ | measured 2026-12-17 |

Robinhood Chain and Arbitrum tie; Robinhood ranks above because the question is where stocks can be bought (B decides ties),
but Arbitrum is the one that can be built without an owner decision.

## What would change the ranking

| Event | Effect |
|---|---|
| Circle issues USDC on Robinhood Chain, or stock pools there move to USDC | D 0 → 3: Robinhood Chain scores 21 and becomes a clear second |
| The owner accepts USDG as a third lane currency (a change to Money rule 3, a new ADR) | same |
| Quotes show Base's long tail (beyond ten core pools) does not fill $100 within 1.5% | C falls to 1; Base still first, but "260 tickers" becomes "about 10" |
| KyberSwap does not route Coinbase's tokens, or Coinbase's blocklist proves to stop ordinary wallets | A to 2 or the gate fails: Base needs an Aerodrome module, or drops out |
| Ondo or bStocks issue on Base, Arbitrum or another chain with market makers | that chain's B and C rise; Ondo brought JupiterZ-style depth to Solana with no pools at all |
| xStocks quotes on Arbitrum, Mantle, Ink or TON fill $1,000 within 1% (a market maker behind an aggregator) | B 0 → 2: Arbitrum to 21 |
| Hyperliquid's spot stock books gain real depth | a different integration (order book); re-score then |

## What to measure before building (needs the market hosts opened)

1. KyberSwap `GET /base/api/v1/routes`, USDC to NVDAc, AAPLc, TSLAc, ANTc, one iShares token and five tail tickers at $10, $100,
   $1,000, $10,000, and back. Confirms A, B and C for Base in about 100 requests.
2. The same on chain 4663 for five Robinhood tokens from USDG, plus the USDC to USDG leg. Confirms B and prices the extra hop.
3. xStocks NVDAx, TSLAx, SPYx on Arbitrum from USDC at the same sizes. One afternoon decides whether Arbitrum has any stock case.
4. Read Coinbase's prospectus and the B20 policy registry on chain: who can be blocked, and whether a blocked holder can still sell.
5. Count tickers on Base that neither Ondo nor xStocks has (by ISIN, `share-identity.ts`).

## Proposals

| # | Proposal | Gain | Risk to money | Size | Owner decision |
|---|---|---|---|---|---|
| 1 | Add Backpack Securities' Solana tokens as a provider | an issuer with over half of Solana's weekly stock volume [14]; no new chain | low: existing Solana path; issuer list and addresses must be verified (rule 1) | S | no |
| 2 | Run measurements 1 to 5 | turns this ranking from documented to measured | none (read-only) | S | no (network access) |
| 3 | Add Base: `EvmDriver` config, Coinbase's token list as a provider, KyberSwap as the venue, USDC lanes | up to 260 tickers, 11 ETFs, a fourth issuer; no cost gain for megacaps | medium: new issuer blocklist, precompile token, L1 data fee in the fee estimate | M (L if Aerodrome must be pinned) | no, if only USDC moves; enabling the chain stays the owner's switch |
| 4 | Robinhood Chain | 190+ tickers of a fifth issuer | high until the USDG question is settled | M | **yes** (Money rule 3) |
| 5 | Arbitrum for stocks | none expected | – | – | not proposed here |

## Sources (all read through web search on 2026-12-24; pages themselves could not be opened)

1. FRNT Financial, "Examining Tokenized Stocks", about 2026-10-14, citing rwa.xyz: frnt.substack.com/p/examining-tokenized-stocks
2. DWF Labs, "The Bright Side: Tokenized Equities", Oct 2026: dwf-labs.com/research/the-bright-side-tokenized-equities; coverage: thedefiant.io/news/tradfi-and-fintech/tokenized-equities-reached-3-8-billion-this-year-dwf-labs-says, cryptotimes.io/2026/10/16/tokenized-stocks-reach-3-8b-as-dex-trading-volume-rises-55x/
3. Binance Research, "Rewriting the On-Chain Economy", Sep 2026: binance.com/en/research/analysis/rewriting-the-on-chain-economy
4. cryptobriefing.com/solana-bnb-chain-tokenized-stock-market-cap (Token Terminal, ETFs excluded); Sentora and crypto.news (crypto.news/bnb-chain-claims-42-6-of-tokenized-stock-market/) as quoted in search results
5. cryptobriefing.com/ethereum-tokenized-stocks-market-share/
6. rwa.xyz stocks page snapshot (bStocks $982.8M, Ondo $914.1M, xStocks $595.1M, Robinhood $136.9M): app.rwa.xyz
7. Securitize on Avalanche, 2026-12-16: bsc.news/news/avalanche-tokenized-assets-drop-156-million
8. bStocks: blog.pancakeswap.finance/articles/bstocks-on-pancakeswap; blockchain.news/news/binance-launches-bstocks-bnb-chain; Birdeye "The Onchain Stock Race", Oct 2026: x.com/birdeye_data/status/2113269899581903222
9. RWA Foundation with Token Terminal, "Tokenized Stocks Report: Q3 2026": x.com/RWAFoundation_/article/2106777869049372881
10. Birdeye, "Tokenization Decoupled", 2026-12-17: birdeye.so/research/detail/tokenization-decoupled-real-world-assets-grew-in-the-year-crypto-shrank-2; cryptoslate.com/how-solana-lost-market-share-even-as-its-tokenized-stock-trading-grew-28-fold/
11. thedefiant.io/news/blockchains/robinhood-chain-tops-solana-in-tokenized-stock-volume-via-memecoin-pairs (2026-07-28)
12. CoinGecko, Tokenized Equities Market Report 2026 (2026-12-23): coingecko.com/research/publications/tokenized-equities-market-report-2026
13. ondo.finance/blog/introducing-ondo-global-listing; metamask.com/news/what-is-ondo-stocks
14. docs.sunrise.xyz/equities/backpack-securities; cryptobriefing.com/sunrise-tokenized-stocks-solana-backpack/; cryptobriefing.com/solana-tokenized-equity-market-465m-sunrise-healthcare/
15. docs.xstocks.fi/docs; coingape.com/xstocks-brings-1100-tokenized-equities-natively-to-monad-at-open-conference/
16. coindesk.com/business/2026/08/24/coinbase-debuts-tokenized-stocks-on-base-network-joining-race-to-bring-equities-on-blockchain; cryptotimes.io/2026/08/24/coinbase-launches-tokenized-shares-on-base-for-non-u-s-users/
17. x.com/coinbase/status/2133199581353828447 (11 iShares tokens; Aerodrome, 0x, LiFi, KyberSwap); cryptobriefing.com/coinbase-anthropic-tokenized-stock-base/
18. governance.aave.com/t/coinbase-b20-equities-on-base-assessments/25690
19. docs.robinhood.com/chain/stock-tokens/; theblock.co/news/business/2026-07-01-robinhood-chain-goes-live-mainnet-alongside-24-7-tokenized-stocks-lighter-perps-planned-crypto-agentic-trading-406918
20. docs.robinhood.com/chain/building-with-stock-tokens/; github.com/DefiLlama/yield-server/pull/3297
21. theblock.co/news/markets/2026-08-04-dinari-tokenized-sp-500-stocks-self-custody-wallets-using-usdc-410588; altstreet.investments/platforms/reviews/dinari
22. coinalertnews.com/news/2026/12/09/coinbase-tokenized-stocks-binance-expansion; tokenpost.com/news/investing/76112; bitbase.com/news/coinbase-tokenized-stocks-hit-10b-in-trading-volume-on-aero
23. kucoin.com/news/flash/coinbase-stock-tokens-hit-1-billion-in-trading-volume-but-liquidity-risks-remain
24. docs.0x.org/docs/introduction/supported-chains (Robinhood 4663; every request needs a key); blog.kyberswap.com/best-dex-aggregator-api-for-swapping-on-robinhood-chain/
25. docs.robinhood.com/chain/connecting; github.com/AvaProtocol/protocols/pull/44 (USDG 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168, "no Circle USDC"; unverified)
26. kucoin.com/news/flash/robinhood-s-on-chain-dex-trading-volume-approaches-50-billion-with-stock-token-tvl-exceeding-170-million; cryptobriefing.com/robinhood-chain-stock-tokens-defi-deposits/; defillama.com/chain/robinhood-chain (2026-12-24: TVL $994M, stablecoins $906M, DEX volume $245M in 24 h, whole chain)
27. frnt.substack.com/p/examining-robinhood-chain; intersticedigital.io/research/what-makes-robinhood-chain-unique; trustswap.com/robinhood/usdg
28. Arbitrum on xStocks (via eco.com/support/en/articles/15083158-kraken-xstocks-explained)
29. payward.com/press-release/xstocks-on-hyperliquid; hyperliquidguide.com/ecosystem/xstocks-tokenized-stocks-hyperliquid
30. castlelabs.io/research/rwas-a-blueprint-for-the-future-of; paragraph.com/@0xmaxyz/rwa_t1
31. ston.fi/xstocks; blog.ton.org/x-stocks-are-live-on-ton-real-world-stocks-now-on-chain
