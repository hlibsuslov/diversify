# Which chain next, for tokenized stocks and ETFs (2026-12-24)

Question: on which chain, beyond Solana, BNB Smart Chain and Ethereum, can a self-custody wallet actually **buy** tokenized stocks
and ETFs through a DEX, an aggregator or a market maker, and what would that chain add.

**Status of the evidence.** Sections marked MEASURED were read live on 2026-12-24 23:40 to 2026-12-25 00:10 UTC (US session
closed, the night before a market holiday): CoinGecko for the token lists, DexScreener for pools, `mainnet.base.org` (`eth_call`)
for Base, Jupiter's lite API for Solana. Nothing was signed. The rest is DOCUMENTED from web search of 2026-12-24 ([n] in
"Sources"); *memory* marks what rests on the author's memory. On 2026-12-25 (07:00 to 08:30 UTC) KyberSwap's API and
docs.sunrise.xyz were added. Robinhood Chain's RPC was not reachable: no executable quote exists for it. Closed-session numbers are a floor for trust,
not a forecast: the engine measures again (ADR 0003, 0007).

## Answer

| Rank | Chain | Verdict |
|---|---|---|
| 1 | **Base** | 38 Coinbase tokens with a USDC pool of $100k or more; 27 of 28 sampled fill $1,000 within 0.45% through KyberSwap's keyless API (median 0.03%), so no new pool module. Add first. **It adds no liquid ticker the engine lacks**; its gain is about 0.1% per buy and a fourth issuer. |
| 2 | **Robinhood Chain** (4663) | As much depth as Base (37 tokens at $100k or more, 12 at $1M), every stable pool against **USDG**. Needs an owner decision on Money rule 3 before any code. |
| 3 | **Arbitrum One** | Measured: no xStocks pool at all; four tokens of other issuers at $150k to $205k. No stock case; a crypto question only. |
| – | Ink, Mantle, HyperEVM, Hyperliquid, TON, Monad, Optimism, X Layer, Tron, Avalanche | Measured: 0 to 2 tokens with a $100k pool, or none listed with a pool. Not candidates. |

Before any chain: **Backpack Securities tokens on Solana** (69 mints on CoinGecko, 98 on Jupiter's verified list, 21 with a
pool of $100k or more, $17.5M against stablecoins) are missing from the catalog. Native issuance, one issuer key on every
mint; a provider on a chain already supported, specified below. It adds one liquid new ticker (DKNG).

## Measured: stock and ETF tokens with a pool, by chain

Method. Tokens: CoinGecko's categories `tokenized-stock` (1,819 coins), `xstocks-ecosystem`, `ondo-tokenized-assets`,
`bstocks-ecosystem`, `backpack-securities-ecosystem`, `robinhood-chain-stocks-ecosystem`, `remora-markets-tokenized-rstocks`,
`prestocks-ecosystem`, with each coin's contract per chain from `/coins/list?include_platform=true`. So every address is
CoinGecko-matched (placement rule 1), none is found by symbol; Coinbase's are also told by their `0xb2…` B20 prefix. Pools:
DexScreener `tokens/v1` to find tokens with any pair, then `token-pairs/v1` per token. "Stable" = the other side is USDC, USDT,
USDG, USD1, USDe, FDUSD, DAI, PYUSD or their bridged forms (by symbol: the one place a symbol is trusted). Liquidity is
DexScreener's `liquidity.usd` (both sides), summed per token.

| Chain | Tokens listed | With a pool | Stable-paired pools | 24h volume (stable pairs) | Tokens ≥ $100k | ≥ $1M | Who |
|---|---|---|---|---|---|---|---|
| Solana | 686 | 135 | $42.9M | $28.4M ($15.2M) | 48 | 12 | xStocks $23.8M (21 / 7), Backpack $17.5M (21 / 5), PreStocks $1.6M (6 / 0); Ondo 481 tokens, no pools (market makers) |
| Robinhood Chain | 312 | 141 | $33.9M, all USDG | $54.4M ($30.3M) | 37 | 12 | Robinhood; also $7.5M against WETH, $16.5M against other tokens (SPY and NVDA tokens as quote assets, memecoins) |
| BNB Chain | 789 | 180 | $22.4M | $24.3M ($15.4M) | 29 | 6 | bStocks $18.1M (26 / 5); Ondo $1.3M (1 / 0); xStocks $19k |
| **Base** | 351 | 68 | $21.7M, USDC | **$153.0M ($136.7M)** | 29 (38 on chain) | 7 | Coinbase only; 276 tokens of other issuers (Dinari, others): $110k in all |
| Ethereum | 861 | 61 | $10.7M | $0.7M ($0.4M) | 9 | 4 | Ondo; xStocks $71k |
| Ink | 22 | 4 | $1.1M | $1.2M ($0.6M) | 2 | 0 | xStocks: wrapped SPYx and QQQx only |
| Arbitrum One | 1,101 | 4 | $0.7M | $37k | 4 | 0 | Remora rStocks and two others; **xStocks: 86 tokens, no pool** |
| Mantle | 45 | 5 | $0.4M | $4k | 2 | 0 | xStocks (wrapped TSLAx, GOOGLx) |
| HyperEVM | 68 | 12 | $0.2M | $26k | 0 | 0 | xStocks and others |
| Hyperliquid spot | 16 | 16 | order book | $99k | – | – | xStocks $71k a day |
| TON | 49 | 1 | $0 | $0 | 0 | 0 | xStocks |
| Avalanche, Monad, Optimism, X Layer, Tron, Morph, Polygon, Gnosis | 179, 92, 16, 40, 2, 618, 9, 9 | 0 | – | – | 0 | 0 | – |

Holes in the method:

- **CoinGecko's list is not the issuer's.** It has 75 Coinbase tokens where the press counts 260 [22], and 214 Robinhood tokens.
  Tokens it lacks are not counted. Ondo's 15 tokens on Robinhood Chain and 35 on HyperEVM are in its data, though Ondo names
  three chains [13]: not checked.
- **DexScreener's liquidity is wrong for some pools, both ways.** On Base it showed $160 to $12k for at least six Coinbase pools that
  hold about $105k of USDC and as much stock on chain, and fill $1,000 within 0.35% (below). Counted on chain, Base has 38 tokens
  at $100k or more, not 29. The other chains were not re-counted on chain, so their counts may be low in the same way.
- **Market makers are invisible here.** Ondo on Solana shows no pools and quotes $1,000 at 0.2% (below). Robinhood's propAMM
  and 0x RFQ, and KyberSwap's private makers on BNB and Ethereum, are not in these numbers.
- Pools against WETH, SOL or BNB are left out of "stable-paired" ($1.3M to $9.8M per chain); pools against memecoins too.
- One snapshot, session closed. 24h volume is not depth and is not ranked (Base's $153M turns its $22M seven times a day).

## Measured: Base, 27 Coinbase tokens

Per token: the largest Aerodrome ("aero") USDC pool by DexScreener; on chain `token0`/`token1` are exactly Base's USDC
(`0x8335…2913`) and the token; `fee()`, `tickSpacing()`, `liquidity()`, `slot0()`, `ticks()` and both `balanceOf` read by
`eth_call`. Cost = the price of an exact-input buy, fee included, against the pool's own mid price, computed with the
concentrated-liquidity swap formulas from that state, crossing ticks as needed. **It is the pool's arithmetic, not a quoter
call and not a simulated swap** (KyberSwap's quotes, next section, agree with it to 0.001 points): the quoter of this factory (`0x9cb220581b91b0c83223012fe69688b92ad07a76`, not the Slipstream
factory `0x5e7B…809A` the known quoter serves) was not identified, and whether the pool lets any caller swap was not tested.

| Token | Pool | Fee | USDC in pool | Stock in pool | 24h volume | Cost % at $10 / $100 / $1,000 |
|---|---|---|---|---|---|---|
| NVDAc | `0xF668…C8EC` | 0.0225% | $1.35M | $3.19M | $23.8M | 0.02 / 0.02 / 0.02 ($100k: 0.04) |
| GOOGLc | `0x16c7…47C3` | 0.0225% | $0.92M | $1.04M | $8.4M | 0.02 / 0.02 / 0.02 |
| AMZNc | `0x532e…DDf6` | 0.01% | $1.28M | $0.38M | $7.6M | 0.01 / 0.01 / 0.01 |
| METAc | `0xd072…DC96` | 0.01% | $1.01M | $0.22M | $10.0M | 0.01 / 0.01 / 0.01 |
| SPCXc | `0x880d…3cFE` | 0.023% | $0.79M | $0.69M | $8.7M | 0.02 / 0.02 / 0.02 |
| ANTc | `0x599C…ED15` | 0.035% | $0.80M | $0.43M | $19.0M | 0.04 / 0.04 / 0.04 |
| TSLAc | `0x7A33…F920` | 0.02% | $0.28M | $0.23M | $4.8M | 0.02 / 0.02 / 0.02 |
| AAPLc | `0xF5FC…6BA6` | 0.01% | $0.20M | $0.10M | $2.5M | 0.01 / 0.01 / 0.01 |
| MSFTc | `0x2740…1ee7` | 0.01% | $0.14M | $0.07M | $2.4M | 0.01 / 0.01 / 0.01 |
| MUc, AMDc, MSTRc, ORCLc, HOODc, PLTRc, NFLXc | – | 0.02 to 0.04% | $0.12M to $0.22M | $0.03M to $0.35M | $0.9M to $6.0M | 0.02 to 0.04 at every size |
| CRCLc, INTCc, AVGOc | – | 0.05% | $0.13M to $0.17M | $0.11M to $0.14M | $0.3M to $0.8M | 0.05 / 0.05 / 0.06 to 0.07 |
| LLYc, SKHYc, MCDc | – | 0.05% | $0.03M to $0.13M | $0.06M to $0.11M | $16k to $173k | 0.05 / 0.05 to 0.06 / 0.08 to 0.16 |
| GMEc, NOWc, CRWVc | – | 0.05% | $0.105M | $0.105M | $125 to $9k | 0.05 / 0.05 to 0.06 / 0.09 to 0.11 |
| KOc | `0x59C7…5fb3` | 0.05% | $0.107M | $0.109M | $321 | 0.07 / 0.23 / 0.33 |
| UBERc | `0x1065…117A` | 0.05% | $0.105M | $0.105M | $6 | 0.31 / 0.31 / 0.34 (price sits in an empty range) |
| RDDTc | `0x66D6…189D` | 0.05% | $6 | $1.8k | $104 | **24.6 / 27.4 / 27.7** |

- 26 of 27 fill $1,000 within 0.35%; median 0.037% at $10 and $100, 0.041% at $1,000. Fees are per pool, 0.01% to 0.05%.
- About a dozen pools hold almost exactly $105k a side with next to no volume: seeded by one party, not grown by trading. Depth is
  there today and can be withdrawn in one transaction.
- Counted on chain over all 75 listed tokens: 38 with $100k or more in Aerodrome USDC pools, 7 with $1M or more, $21.9M in
  all; 26 have no pool, 10 have under $2k, one has $91k. The press's "260 securities" [22] is mostly tokens without a market.
- **The token is not an ordinary contract.** `eth_getCode` returns `0xef` for every one (a precompile marker, no bytecode);
  `decimals()` 8, `symbol()`, `name()`, `totalSupply()` and `balanceOf` answer; a `transfer` of one unit from the pool to an
  address never seen answers `true` in `eth_call`. So plain transfers to unknown wallets are not blocked today; the blocklist
  [18] could not be read. A guard cannot verify this token's code: it can only pin the address and the `0xb2` prefix rule.
- DexScreener also lists an "NVDAC" at `0xB90D…E8e8` with "$42M" of liquidity and $219 of volume: a look-alike. Rule 1 holds.
- `api.relay.link/quote` answers `UNSUPPORTED_CURRENCY` for a same-chain USDC to NVDAc swap (2026-12-24): the lane provider
  can bring USDC to Base but cannot be the venue.
- Gas price 0.006 gwei at the time; the L1 data fee is `chain-cost`'s measurement.

## Measured: KyberSwap routes Coinbase's tokens on Base (2026-12-25, 07:00 to 08:30 UTC)

`GET aggregator-api.kyberswap.com/base/api/v1/routes`, no key, USDC to the token, 28 tokens at $10, $100 and $1,000: **84 of 84
answered with a route.** Each quote was compared with the pool arithmetic above, recomputed from the pool's state at that moment.

| | Result |
|---|---|
| Router | `0x6131B5fae19EA4f9D964eAc0408E4408b66337b5` in all 84: the address `kyber-guard.ts` pins for Ethereum and BNB Chain |
| Where the routes go | `aero-cl` (Aerodrome's concentrated pools) in 76; a market maker in front of it (`metric-propamm/aero-cl`) in 6; `uniswap-v4-fee` 3, `forte-amm` 2, `metric-propamm/pancake-v3` 1. 82 of 84 name the very pool measured above |
| Kyber against the arithmetic | median difference 0.001 points; 0.005 worse at most; up to 0.30 better where a market maker or another pool beat the Aerodrome pool (CRWVc, SPCXc, HOODc, MSTRc) |
| Cost against the pool's mid | median 0.03% at $10, $100 and $1,000; worst liquid token GMEc 0.35 to 0.44%; RDDTc 28 to 33% (no market) |
| Network fee in the answer | $0.0055 median, $0.014 at most, of which the L1 data fee is $0.00001 |
| `POST /route/build` (one call, TSLAc, $100, a dead sender) | `to` the same router, selector `0xe21fd0e9` (`swap`), executor `0x8F10B468b06c6FD214B65F87778827F7D113f996` (the one pinned for chains 1 and 56), value 0 |
| On chain | the executor's code on Base is byte-for-byte Ethereum's; **the router's is not** (18,312 bytes against 18,652): it needs its own source check for chain 8453 before it is pinned |
| Rate limit | `x-ratelimit-limit: 20, 10`; frequent 429s from this address, which other agents shared |

So the arithmetic holds as a price, and Base needs **no Aerodrome module**: the existing KyberSwap venue (`kyber-venue.ts`,
`kyber-guard.ts`) covers it with a chain entry and a verified router. That makes Base size M. Left open: one build was read, not
decoded by the guard; no swap was simulated from a funded address; Kyber is the only route, so its outage stops buys on Base
(on Ethereum and BNB it is the second venue beside pinned pools).

## Measured: the same tickers on Solana, so Base's gain is a number

Jupiter lite API, USDC in, then the output sold straight back; cost = half the round trip. xStocks and Backpack through pools
(`/swap/v1/quote`), Ondo through the order venue without a wallet (`/ultra/v1/order`, ADR 0012). Session closed: seven Ondo
tokens answered "Trading is not available" at $10 and five xStocks pools were visibly thin; open hours should be better
(2026-12-17, after-hours: 0 to 0.1% to $10k for the big names).

| Ticker | Base (Coinbase) | Solana xStocks | Solana Ondo | Solana Backpack |
|---|---|---|---|---|
| NVDA | 0.02 / 0.02 / 0.02 | 0.00 / 0.01 / 0.01 | 0.21 / 0.21 / 0.20 | 0.00 / 0.01 / 0.01 |
| TSLA | 0.02 / 0.02 / 0.02 | 0.00 / 0.00 / 0.01 | 0.21 / 0.21 / 0.21 | 0.00 / 0.01 / 0.02 |
| SPCX | 0.02 / 0.02 / 0.02 | 0.01 / 0.01 / 0.03 | 0.21 / 0.21 / 0.20 | 0.00 / 0.01 / 0.02 |
| GOOGL | 0.02 / 0.02 / 0.02 | 0.04 / 0.03 / 0.12 | 0.21 / 0.21 / 0.20 | 0.04 / 0.04 / 0.14 |
| AAPL | 0.01 / 0.01 / 0.01 | 0.02 / 0.03 / 0.11 | 0.21 / 0.21 / 0.21 | 0.06 / 0.07 / 0.19 |
| AMZN | 0.01 / 0.01 / 0.01 | 0.06 / 0.17 / 0.26 | 0.21 / 0.21 / 0.21 | 0.17 / 0.19 / 0.25 |
| META | 0.01 / 0.01 / 0.01 | 0.11 / 0.15 / 0.20 | 0.21 / 0.21 / 0.21 | 0.14 / 0.16 / 0.18 |
| MSFT | 0.01 / 0.01 / 0.01 | 0.10 / 0.10 / 0.16 | 0.21 / 0.21 / 0.21 | – |
| MSTR | 0.03 / 0.03 / 0.04 | 0.21 / 0.26 / 0.31 | 0.21 / 0.21 / 0.20 | 0.21 / 0.26 / 0.36 |
| AMD | 0.04 / 0.04 / 0.04 | 0.48 / 0.50 / 1.01 | 0.21 / 0.21 / 0.21 | 0.15 / 0.17 / 0.17 |
| MU | 0.04 / 0.04 / 0.04 | 1.71 / 9.76 / 18.4 | 0.21 / 0.21 / 0.20 | 0.17 / 0.19 / 0.29 |
| ORCL | 0.03 / 0.03 / 0.03 | 1.02 / 1.22 / 3.68 | 0.21 / 0.21 / 0.20 | – |
| NFLX | 0.03 / 0.03 / 0.03 | 1.01 / 1.15 / 2.53 | – / 0.19 / 0.19 | – |
| UBER | 0.31 / 0.31 / 0.34 | 2.62 / 15.9 / 37.7 | – / 0.19 / 0.19 | – |
| KO | 0.07 / 0.23 / 0.33 | 0.08 / 0.11 / 0.20 | 0.18 / 0.18 / 0.18 | – |
| RDDT | 24.6 / 27.4 / 27.7 | – | 0.23 / 0.23 / 0.23 | 0.26 / 0.32 / 0.78 |

(Eleven more tickers were measured and lie between these rows: HOOD, CRCL, PLTR, INTC, AVGO, LLY, MCD, NOW, GME, CRWV, SKHY.)

- Against the best of xStocks and Ondo on Solana, Base is cheaper for 20 of 25 tickers at $10, 21 of 27 at $100, 22 of 27 at
  $1,000. **Median gain: 0.10% of the buy at $10, 0.14% at $100, 0.13% at $1,000**: one cent on a $10 buy, 14 cents on $100.
- Where Solana wins it wins by hundredths (NVDA, TSLA, SPCX) or by everything (RDDT). Where Base wins big (MU, ORCL, NFLX,
  UBER) Ondo's market makers already fill at about 0.2%.
- Not comparable to the cent: Base is one-way pool arithmetic against the pool's mid; Solana is half a quoted round trip. Both
  leave out the token's premium to the share and network fees. TSLA's price agreed across the two chains to 0.03% ($392.81 on
  Base, $392.68 Jupiter).
- Moving USDC to Base and back costs more than 0.1% for small amounts (`docs/CHAIN_LANES.md`), so the gain exists only for
  money that is already on Base.
- New tickers: of Coinbase's 75 listed tokens, 12 have no token at Ondo, xStocks or bStocks (BUD, CAKE, DUOL, INFY, NVAX, PTON,
  SAN, SE, SONY, UL, VALE, WRD), and **none of the 12 has a pool of $100k**. ANT, SPCX and SKHY exist at xStocks, Ondo or Backpack.

## Measured: Backpack Securities on Solana (2026-12-24 and 2026-12-25)

**What they are.** Tokenized securities issued by Backpack Securities, a brokerage; the terms name "Backpack/Trek Tokenized
Equities" (docs.sunrise.xyz/recipes/rfq-orders, read 2026-12-25). Per Sunrise's page on them: real security entitlements held
through US securities infrastructure, each token backed 1:1 by a share in custody and convertible both ways (shares at
Backpack to tokens in a Solana wallet and back), dividends and corporate actions included; rollout since June 2026. Sunrise
(incubated by Wormhole Labs) is the listing and liquidity side, not the issuer. Backpack's own documentation and terms were
not reachable: the eligibility rules ("only available to eligible users in supported jurisdictions", same page) were **not read**.

**Native or bridged (placement rule 3): native.** Sunrise's "Listed assets" gives SPCX the origin chain "Solana" and no bridge
route, where its bridged listings name Wormhole NTT, LayerZero or Hyperlane; "Solana-native launches trade on Solana only". On
chain each mint has its own mint authority held by the issuer side, and there is no other chain to be a copy of.

**On chain, all 69 CoinGecko mints** (`getMultipleAccounts`, api.mainnet-beta.solana.com, 2026-12-25):

| Property | Value | Meaning |
|---|---|---|
| Program, decimals | Token-2022, 6 | – |
| Freeze authority, permanent delegate, pause authority, metadata update authority, transfer-hook authority | one key for all: `2cVYpagTt7ZGc3mmTXBa7fAznUtx5DUu6aCq8uVDaf4a` | the issuer can freeze an account, move or burn any holder's tokens, and pause every transfer of a mint |
| Mint authority | a different key per mint (SPCX: `HK6jF79d…XctZ`) | – |
| `pausableConfig.paused` | false for all 69 | the issuer's halt, readable on chain |
| `transferHook.programId` | null for all | no hook runs today; the issuer can set one |
| `defaultAccountState` | initialized for all | a new wallet's account is usable at once: no allowlist |
| `scaledUiAmountConfig.multiplier` | 1 for 45; 1.0001 to 1.02 for 22; **8.0 (SNDK) and 0.1 (CYPH)** | shares per token, as with xStocks: splits and reinvested dividends. Raw balances × multiplier = shares (ADR 0010) |
| `confidentialTransferMint` | present, no auto-approve | not used by a plain transfer |
| Metadata | name "<Company> - Backpack Securities", symbol = the bare ticker, URI at metadata.backpack.exchange or trek-labs.github.io | – |

Sunrise's page lists SPCX's update authority as that same `2cVY…Daf4a` and its mint authority as `HK6jF79d…XctZ`: the one
official, documented address agrees with the chain, and through the shared key with every other mint.

**Mint lists.**

| Source | What it has | Usable? |
|---|---|---|
| Sunrise API `GET /v1/tokens?issuer=backpack_securities` (api.sunrise.xyz) | the official machine-readable list: address, symbol, name, decimals, issuer; `GET /v1/tokens/{mint}` adds the share's ticker, currency and exchange MIC | **needs a key** ("private alpha", by request). No ISIN |
| Sunrise docs "Listed assets" | SPCX only | no |
| Jupiter verified list (`tokens/v2/tag?query=verified`, the list `tokenLists.ts:57` already reads) | **98 mints tagged `backpack`**, all verified, all Token-2022, all with freeze authority `2cVY…Daf4a`. Two more verified mints carry that authority without the tag (CAKE, FIG) | yes, keyless; the pattern Ondo on Solana already uses (`ondo.ts:57`) |
| CoinGecko `backpack-securities-ecosystem` | 69 mints, ids ending `-backpack-securities`; 67 of them in Jupiter's 98 (PLTR and COIN are not tagged there) | yes: rule 1 for those 69 |

31 of Jupiter's 98 are not on CoinGecko (ANT, MSFT, NFLX, TSM, BRK.B, ARM, the ETFs EWY, EWZ, SQQQ, UVXY and others).

**Liquidity and cost.**

- 67 of the 69 have a pool; 21 have $100k or more against stablecoins, 5 have $1M or more (MU $4.1M, SPCX $3.4M, SKHY $2.0M,
  META $1.0M, TSLA $1.0M); $17.5M in all, second to xStocks' $23.8M.
- The claim "over half of Solana's weekly stock volume" [14] did not hold in this snapshot: $9.0M of $28.4M in 24 h (32%).
- Against the best of xStocks and Ondo, 16 tickers: cheaper or equal for 7 at $10 and 5 at $100; medians 0.16% against 0.19% at
  $10, 0.18% against 0.19% at $100. Clearly better for MU, AMD, SKHY. Several routes go through the xStocks token and a Manifest
  order book between the two (TSLA: USDC to TSLAx on GoonFi, TSLAx to TSLA on Manifest).
- New tickers over Ondo, xStocks and bStocks among the 69: 13, of which only DKNG has a $100k pool.

**Hours and halts.** Pools trade at any hour. Sunrise's own RFQ route quotes Sunday 20:00 to Friday 20:00 Eastern Time and is
closed on US market holidays from 20:00 the evening before; inside hours it can answer `trading_paused` or `no_quote`. The
engine does not use that route (it needs the key), so its rule is the one it has: US hours for the grade, and the mint's
`paused` flag as the halt.

### The provider, as it can be built

| Where | Change |
|---|---|
| `packages/shared/src/api.ts:392` | `StockProvider`: add `"backpack"`; the comment names it. `TRUSTED_STOCK_PROVIDERS` (`:479`) stays as it is (below) |
| `apps/server/src/tokens/providers/backpack.ts` (new, the size of `ondo.ts`) | `fetchBackpackStocks(opts)`: from the Solana seeds of `fetchTokenList("solana")`, keep `verified && tags.includes("backpack")`; ticker = the symbol as it is (no suffix to cut); `isin: null`; `halted: false`. Reference price like Ondo's: the xStocks price of `${ticker}x`, null when xStocks has none |
| `apps/server/src/tokens/catalog.ts` | `:46` import; `:76` `STOCK_SOURCES`; `:101` `COINGECKO_ISSUER.backpack = /backpack-securities/`; `:382` a fourth `read("backpack", …)` sharing Ondo's Solana seeds; `:481` the log line; `:654`, `:666` and `:886`: Backpack on Solana reads the mint's multiplier the way Ondo does (`uiMultiplier`) |
| the same sync, one on-chain check | a seed is taken only when the mint's freeze authority is `2cVY…Daf4a` (pinned, with the date and Sunrise's page as source); decimals are already read on chain there. `pausableConfig.paused` sets `halted` |
| `apps/server/src/chains/solana/driver.ts:2237` (safety flags) | add a flag for `pausableConfig`, and list it in `ISSUER_CONTROLS` (`catalog.ts:1048`): today a pausable mint raises nothing |
| `apps/server/src/engine/representations.ts`, `tokens/icons.ts`, `packages/shared/src/{source-health,price-trust,placement-compare}.ts`, `apps/web/src/lib/stocks.ts`, `components/common/catalog-sources.tsx`, `apps/mcp/src/{tools,guide}.ts` | every place that lists the three issuers by name (found by `grep -l bstocks`): the label "Backpack", its source row, its icon |
| Tests, after the existing ones | `test/tokens/backpack.test.ts` (as `bstocks.test.ts`: only verified and tagged seeds, bare-ticker symbols, a look-alike with the same symbol and another freeze authority refused); `ondo-shares.test.ts` extended for the 8.0 and 0.1 multipliers; `stock-sync.test.ts` (a cut list, a paused mint is halted); `issuer-trust.test.ts`; `share-identity.test.ts` (TSLA of Backpack is the same share as TSLAx and TSLAon by ticker and company); fixture: the 98 Jupiter entries of 2026-12-25 |
| Contracts | the enum is seen outside: `pnpm contracts:update`, and say so |

What stands in the way, by rule:

1. **Placement rule 1 (verified address).** Met for the 69 CoinGecko mints. For the other 31 the proof is Jupiter's tag plus the
   pinned authority: the same footing Ondo's Solana mints have today, not one of the three sources the rule names. Either the
   provider takes only CoinGecko-matched mints (no decision needed, 67 tokens), or the owner accepts "issuer's authority on
   chain" as a source (a line in ADR 0012).
2. **Trusted issuers** (`TRUSTED_STOCK_PROVIDERS`). bStocks are listed but not trusted "until it is known whether any wallet
   can receive them". For Backpack the chain says any wallet can (accounts start initialized, no hook, not paused), but its
   eligibility terms are unread, and its controls are stronger than a freeze: a permanent delegate and a pause. Listing it is
   buildable now; making it trusted (basket suggestions, placement's first choice) is the owner's call.
3. **ADR 0012, rule 2 and 3 (one share by ISIN, foreign listings held back).** No source gives an ISIN or a listing without
   the Sunrise key, so identity rests on ticker and company name and every token is taken as US-listed. All 98 names are US
   tickers; a foreign one would not be told apart. A key (by request to Sunrise) would close this.
4. **ADR 0012, rule 11 (a second address for one symbol waits for a second source).** The symbols are bare tickers ("TSLA"),
   exactly what look-alikes use; the pinned authority is the second source that makes this safe. Without it, don't build.
5. **Direct delivery** (`chains/solana/direct.ts:21`) refuses these mints (permanent delegate, pausable, scaled amounts), as
   it does xStocks: buys land in the strategy's wallet first. No change.
6. Nothing in the Money rules is touched: same chain, same swap path (Jupiter), no new venue.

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
| Backpack Securities (via Sunrise) | Solana [14] | 69 mints, 67 with a pool (measured) | Jupiter-verified Token-2022 mints with a freeze authority; pools on Whirlpool, Raydium, Meteora, Manifest (measured) | **no** |
| Coinbase Tokenized Stocks | **Base** only [16] | 75 on CoinGecko, 38 with a $100k pool (measured); 260 by the press, +11 iShares ETFs on 12-16 [17][22] | no wallet whitelist; Reg S (non-US); issuer keeps a transfer blocklist and a redeem allowlist [18] | no |
| Robinhood Stock Tokens | **Robinhood Chain** only [19] | 214 on CoinGecko, 37 with a $100k pool (measured) | standard ERC-20, no allowlist found; not for US persons, limits for UK, Canada, Switzerland [19] | no |
| Dinari dShares | Ethereum, Arbitrum, Base, Avalanche; Solana, Sei planned [21] | 724 | eligible US investors after onboarding; ~$10M in total, own order book $6.5k/day [21] | no (not open) |
| Securitize | Avalanche, Solana [7] | few | no (*memory*: transfer-restricted) | no |

Every chain the engine has is the home of at least one issuer; the two issuers it cannot reach each live on exactly one chain it
lacks. That is the whole case for new chains.

## Candidates

### 1. Base (Coinbase Tokenized Stocks)

| | | Evidence |
|---|---|---|
| Issuance | native, Coinbase's own; "B20" precompile, 8 decimals, addresses `0xb2…`; tokens end in `c` | MEASURED (above), [18] |
| Restrictions | plain transfers to unknown wallets pass (`eth_call`); issuer keeps a transfer blocklist and a redeem allowlist; Reg S, non-US; Coinbase's own app blocks US users | MEASURED, [16][18] |
| Tickers | 75 on CoinGecko, 49 with any pool, 38 with $100k or more; 260 by the press; 11 iShares ETFs since 12-16: the one on CoinGecko (TLTc) has no stable pool | MEASURED, [17][22] |
| Depth | $21.9M in Aerodrome USDC pools on chain; NVDAc $4.5M; $1,000 within 0.35% for 26 of 27 | MEASURED |
| Volume | $153M in 24 h, 89% against USDC; above $10B cumulative | MEASURED, [22] |
| Venue for a bot | **KyberSwap's keyless API routes all 28 sampled tokens** through the router already pinned on other chains, mostly into Aerodrome's concentrated pools (factory `0x9cb2…7a76`); Relay refuses the token; 0x needs a key | MEASURED, [17] |
| Stablecoin | native USDC, the quote asset of every pool that matters | MEASURED |

Adds: a fourth issuer for shares the engine already buys, at about 0.1% less per buy for money already on Base. No liquid new
ticker. Risks: the issuer's blocklist is a new kind of halt (a blocked wallet cannot sell); the token has no bytecode to
verify; much of the tail's depth was seeded by one party; four months old.

### 2. Robinhood Chain (Robinhood Stock Tokens)

| | | Evidence |
|---|---|---|
| Chain | Arbitrum Orbit L2, chain id 4663, ETH for gas, mainnet 2026-07-01 | [19][24][25] |
| Issuance | native, Robinhood Assets (Jersey); ERC-20, 18 decimals, ERC-8056 `uiMultiplier()`; only authorised participants mint | [20] |
| Restrictions | holdable and transferable by any wallet per the docs; not offered to US persons; limits for UK, Canada, Switzerland. Not tested on chain (no RPC) | [19] |
| Tickers | 214 on CoinGecko, 137 with a pool, 37 with $100k or more against USDG, 12 with $1M or more: SPY $4.1M, SPCX $3.7M, NVDA $3.2M, GLD $2.3M, ANT, CRCL, META, QQQ, USO, GOOGL, MSTR, MU | MEASURED |
| Depth | $33.9M against USDG, $7.5M against WETH; $16.5M against other tokens, where stock tokens are the quote asset of memecoins | MEASURED |
| Volume | $54.4M in 24 h, 56% against USDG | MEASURED |
| Venues | Uniswap ($52M of the pools), Metric, Aerodrome, Ramses; the propAMM Rialto; RFQ through 0x (key); KyberSwap says its aggregator is live | MEASURED, [20][24] |
| Stablecoin | **USDG (`0x5fc5…d168`), every stable pool. No USDC pool for any stock token** | MEASURED |
| New tickers | 59 not at Ondo, xStocks or bStocks; none of the 59 has a $100k pool | MEASURED |

Its ETF pools (SPY, QQQ, GLD, USO at $1.2M to $4.1M) are among the deepest stock-token pools measured on any chain. Blocks:
Money rule 3 moves money between chains only as USDT or USDC. Buying here means holding USDG, or a USDC to USDG swap before
every buy. An owner decision. No executable quote was possible.

### 3. Arbitrum One

MEASURED: 1,101 stock tokens listed (Remora rStocks 595, Dinari and others 420, xStocks 86), four with a pool: two Remora and
two others at $150k to $205k each, $37k of volume in 24 h. xStocks: none. It adds no issuer the rules would accept today and
no ticker. Whether it is worth having for crypto is `chain-cost`'s question.

### Not candidates today

| Chain | Measured | Documented |
|---|---|---|
| Ink | 22 xStocks tokens, 4 with a pool; wrapped SPYx $584k and QQQx $519k, nothing else | – |
| Mantle | 45 xStocks, 5 with a pool, two at $100k, $4k of volume | "essentially zero DEX liquidity", July [30] |
| Hyperliquid spot, HyperEVM | 16 spot markets, $99k a day; HyperEVM $0.2M of pools | order book: a driver family of its own [29] |
| TON | 49 xStocks, one pool, $0 | STON.fi runs no xStocks pools; swaps through Omniston [31] |
| Monad, Optimism, X Layer, Tron | 92, 16, 40, 2 tokens listed, no pool | xStocks names them as native [15] |
| Avalanche | 179 tokens listed, no pool | Securitize ($123M, permissioned by *memory*), Dinari [7][21] |
| Sui, Plume, Sei | no stock token in CoinGecko's lists | Dinari plans Sei [21] |

## Scoring anyone can redo

Gate: an ordinary wallet can hold and swap the token with no onboarding. Then six criteria, 0 to 3, weighted; maximum 30. What
is not found or not measured scores 0.

| | Criterion | Weight | 0 | 1 | 2 | 3 |
|---|---|---|---|---|---|---|
| B | Depth of native stock tokens (table "by chain") | ×3 | under 5 tokens with a $100k stable pool | 5 to 19 | 20 or more | 20 or more, and most of a 20-token sample fills $1,000 within 0.5% |
| A | A route a bot can use | ×2 | none | own API or order book | pools needing a new module, or an aggregator with a key | a keyless aggregator, verified on these tokens |
| D | Money fits rule 3 | ×2 | stock pools not against USDC or USDT | bridged only | native, not the quote asset | native and the quote asset |
| C | What the three chains lack | ×1 | nothing | a new issuer, no liquid new ticker | under 20 liquid new tickers | more |
| E | A $10 buy within `maxFeePct` | ×1 | no | – | – | yes |
| F | Share of 24h volume against stablecoins | ×1 | under 25% or unknown | 25 to 50% | 50 to 75% | over 75% |

| Chain | B | A | D | C | E | F | Score | Measured? |
|---|---|---|---|---|---|---|---|---|
| Base | 3 | 3 | 3 | 1 | 3 | 3 | **28** | all measured: A by 84 KyberSwap quotes, E by its fee of $0.0055 a swap |
| Robinhood Chain | 2 | 2 | 0 | 1 | 3 | 2 | **16** | B, D, C, F measured by DexScreener; no quote, no RPC |
| Arbitrum One | 0 | 3 | 3 | 0 | 3 | 0 | **15** | B measured; A, E from memory |
| Ink | 0 | 2 | 1 | 0 | 3 | 1 | 10 | B, F measured; A, D from memory |
| Mantle | 0 | 3 | 1 | 0 | 3 | 0 | 11 | B measured |
| Hyperliquid | 0 | 1 | 2 | 0 | 3 | 0 | 9 | B measured |
| TON | 0 | 1 | 1 | 0 | 3 | 0 | 7 | B measured |
| Solana, BNB Chain (for scale) | 3, 3 | 3, 3 | 3, 3 | – | 3, 3 | 2, 2 | 26+, 26+ | 48 and 29 tokens at $100k; quotes of 2026-12-17 |

What the measurement changed against the documented version of this note: Base 26 to 28 (depth proven, B 2 to 3; no new
liquid ticker, C 2 to 1; KyberSwap routes it keyless, A stays 3). Robinhood Chain 15 to 16
(over half its volume is against USDG). Arbitrum stays at 15, now measured as having no stock market. The order did not change.

## What would change the ranking

| Event | Effect |
|---|---|
| Stock pools on Robinhood Chain move to USDC, or the owner accepts USDG as a lane currency (a change to Money rule 3, a new ADR) | D 0 to 3: Robinhood Chain scores 22; with a verified quote sample, 25 |
| KyberSwap stops routing Coinbase's tokens, or its router on Base fails the source check | A 3 to 2 (26): an Aerodrome pool module becomes the price of Base |
| Coinbase's blocklist stops ordinary wallets, or the party that seeded the $105k pools withdraws | the gate fails, or B falls to 1 (about 20 tokens left): Base 20 |
| Pools appear for Coinbase's unique tickers or its iShares tokens | C 1 to 2 |
| Ondo or bStocks issue on another chain with market makers | that chain's B and C rise; Ondo reached 0.2% at $1,000 on Solana with no pools at all |
| xStocks gets pools on Arbitrum, Mantle or Ink beyond two tokens | B rises; today the count is 0, 2 and 2 |

## Still to measure (hosts not reachable on 2026-12-24)

1. KyberSwap on chain 4663 from USDG (Base is done, above); and the source of Kyber's router on Base (Sourcify, chain 8453:
   `sourcify.dev` was refused).
2. `rpc.mainnet.chain.robinhood.com` (or another RPC of chain 4663): token code, a simulated transfer, pool state and a quote
   for 20 tokens, as done for Base. Also whether any USDC contract exists there.
3. A simulated swap of a Coinbase token from a funded ordinary address (`eth_call` with a state override), to see the token's
   policy let it through; Kyber's quotes already confirm the price.
4. Coinbase's own token list and prospectus (the 260 tickers, the blocklist's terms); Backpack's own terms (eligibility) and a
   Sunrise API key for its official mint list.
5. All of it again in an open US session.

## Proposals

| # | Proposal | Gain | Risk to money | Size | Owner decision |
|---|---|---|---|---|---|
| 1 | Add Backpack Securities' Solana tokens as a provider (specified above) | 67 CoinGecko-matched tokens with pools, 21 at $100k or more (98 by Jupiter's tag); cheaper than xStocks and Ondo for 5 to 7 of 16 tickers (MU: 0.19% against 0.21%, and against 9.8% in xStocks' pool); one liquid new ticker (DKNG) | low: the existing Solana path. Bare-ticker symbols, made safe by pinning the issuer's authority; the issuer can freeze, pause, and move tokens | S | no for the 67 listed, untrusted; **yes** to take the other 31 (rule 1's sources) or to make the issuer trusted |
| 2 | Measurements 1 to 5 above | settles A for Base and everything for Robinhood Chain | none | S | no (network access) |
| 3 | Add Base: `EvmDriver` config, Coinbase's list as a provider, KyberSwap as the venue (router verified for chain 8453), USDC lanes | median 0.10 to 0.14% per buy against Solana for money already on Base (1 cent per $10); a fourth issuer; 38 tokens. No new liquid ticker | medium: issuer blocklist, a token with no bytecode, seeded depth, L1 data fee in the estimate | **M** (no pool module) | no, while only USDC moves; enabling the chain stays the owner's switch. KyberSwap would be the only venue there, and `venues.kyberswap` is off by default |
| 4 | Robinhood Chain | a fifth issuer; the deepest ETF pools measured (SPY $4.1M, GLD $2.3M, QQQ $1.7M, USO $1.2M) | high until USDG is settled | M | **yes** (Money rule 3) |
| 5 | Arbitrum, Ink, Mantle, TON for stocks | none | – | – | not proposed |

On the measured numbers, 3 is hard to justify on cost alone: a strategy that receives no deposits on Base gains nothing, since
moving the money there costs more than the 0.1% saved.

## Sources (documented claims; read through web search on 2026-12-24, the pages themselves were not opened)

Measured data: api.coingecko.com (`/coins/markets?category=…`, `/coins/list?include_platform=true`), api.dexscreener.com
(`/tokens/v1`, `/token-pairs/v1`), mainnet.base.org (`eth_call`, `eth_getCode`), lite-api.jup.ag (`/swap/v1/quote`,
`/ultra/v1/order`, `/tokens/v2/search`), api.relay.link (`/quote`); 2026-12-24 23:40 to 2026-12-25 00:10 UTC.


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
