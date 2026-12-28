# Where tokenized stocks can be bought, by venue: measurements of 2026-12-28

Read-only: quotes and chain data, nothing signed, no order placed. Taken **11:13 to 11:43 UTC, before the US session** (06:13 to 06:43 New York; xStocks reported
"extended"). **The regular session was not measured.** To do it, after 14:30 UTC on a trading day:

```sh
node scripts/liquidity/measure.mjs quotes --sample=50 --usd=100 --out=xstocks-100-session.json
node scripts/liquidity/measure.mjs quotes --sample=50 --usd=10,100 --venues=built,order --wallet=<a public Solana address> --out=xstocks-wallet-session.json
node scripts/liquidity/measure.mjs fills --chain=bsc --out=cow-fills-bsc-session.json
```

The seed is fixed, so the same tokens are asked. Data of this run: [`2026-12-28-stock-routes/`](2026-12-28-stock-routes). It repeats and corrects a first look of the same morning (10:30 to 10:48 UTC, another
random 50); where the two disagree, both are given.

## Method

- **Tokens**: xStocks' own list, 1,572 entries; 1,153 are a US share (by ISIN), issued today, not halted, and exist on Solana, Ethereum and BNB Chain. 50 of them, seed 20261228. Ondo: 25 of 297 that
  exist on the three chains and whose ticker xStocks prices.
- **Cost**: how much less than the share's price a buy gets, fees included: 1 − tokens × shares per token × price ÷ money paid. Price: xStocks' `price-data` at that moment. For Ondo the same price, without the dividends
  its tokens gathered, so its figures are off by up to about 1.5%, and by far more after a split (four tokens of the 25: NOWon, CVNAon, KLACon, SOXSon).
- **Venues**: Jupiter Metis `/swap/v1/quote`; Jupiter `/swap/v2/order` for nobody ("order") and for a named wallet, JupiterZ only ("built": counted when a transaction came back); CoW Protocol's quote endpoint with
  `priceQuality: "verified"`; KyberSwap's `/routes`. Money: USDC, on BNB Chain USDT.
- The named wallet is an exchange's public address; it was never asked to sign.

## 1. Who quotes, at $100

| 50 xStocks | Quoted | Within 1.5% | Within 3% | Over 10% off | Median cost |
|---|---|---|---|---|---|
| Metis (pools, Solana) | 6 | 3 | 3 | 3 | – |
| KyberSwap Ethereum, BNB Chain | 14, 10 | 0, 0 | 0, 0 | all (83% or more) | – |
| Jupiter order, for nobody | 44 | 18 | 20 | 11 | 3.7% |
| **Jupiter order, built for a wallet** | **31** (12 more want the token account first) | 13 | 15 | – | 3.7% |
| CoW Ethereum | 50 | 21 | 24 | 11 | 3.6% |
| CoW BNB Chain | 50 | 39 | 42 | 3 | 1.2% |

| 25 Ondo | Quoted | Within 1.5% | Within 3% |
|---|---|---|---|
| Metis | 17 | 0 | 0 |
| KyberSwap Ethereum, BNB Chain | 25, 25 | 1, 0 | 2, 1 |
| Jupiter order, for nobody | 22 (3: "not available outside of market hours") | 12 | 16 |
| CoW Ethereum, BNB Chain | 25, 25 | 12, 12 | 15, 15 |

The first look had, for its own 50 xStocks: Metis 12 quoted, 3 within 3%; order 44 and 23; CoW Ethereum 49 and 26. The same picture. It had not asked CoW on BNB Chain at $100, which is the best of all here.

## 2. How small

| 10 xStocks, quoted / within 3% | $0.50 | $1 | $5 | $10 | $20 | $1,000 |
|---|---|---|---|---|---|---|
| Jupiter order, for nobody | 6 / 4 | 6 / 4 | 6 / 4 | 7 / 5 | 7 / 5 | 9 / 5 |
| CoW Ethereum | 3 / 0 | 3 / 0 | 3 / 0 | 10 / 5 | 10 / 5 | 10 / 5 |
| CoW BNB Chain | 6 / 0 | 8 / 1 | 8 / 7 | 10 / 8 | 10 / 6 | 10 / 8 |

**A price for nobody is not an order.** For a named wallet (50 xStocks, JupiterZ only):

| | Built | "Missing associated token account" | "Failed to get quotes" |
|---|---|---|---|
| $10 | 13 (10 within 3%) | 12 | 25 |
| $100 | 31 (15 within 3%) | 12 | 7 |

- **The floor of the thin names is $10, exactly**: DALx and PFGx answered at $10 and not at $9.90, asked for nobody.
- **It is not the rent.** KMBx, DALx and PFGx refused $1 to $7 for a wallet without the token's account, for a holder of the token, and for nobody alike.
- **It is not one floor.** TSLAx is built at $5; NVDLx, KMBx, DALx from $10; WMSx and CYPHx at $100 and not at $50, although their price for nobody starts at $0.50.
- **The rent is in the fee.** For a wallet whose account the maker's side pays for, the fee was 99, 55, 33 and 15 bps at $5, $10, $20 and $100: 10 bps and about $0.045, which is the rent of one account. A
  holder with SOL paid 10 bps and its own rent.
- **All 16 transactions checked passed the engine's guard** (`assertSafeOrderTransaction`), sponsor included.

CoW: at $5 and under Ethereum has no answer or an absurd one: a settlement costs about $0.09. BNB Chain costs about $0.015 and quotes from $0.50 at 5%, $1 at 3%, $5 at 1.6%.

## 3. How much a CoW price is worth

**`verified` was false because it wasn't asked for.** CoW's own description says `priceQuality: "optimal"` skips the simulation; the first look used it, and then WETH is unverified too. Asked with `"verified"`:

| | Verified |
|---|---|
| WETH (Ethereum), BTCB (BNB Chain), $100, for an empty wallet | yes |
| 18 quotes of TSLAx, SPYx, KMBx, DALx, PFGx, TSLAon, MSFTon on Ethereum and four of them on BNB Chain | none |
| the 100 xStocks and 50 Ondo quotes of section 1 | none |

So the flag means something, and for these tokens it says no. CoW's documentation: unverified quotes "often over-promise" (docs.cow.fi, "Integrate: API", read 2026-12-28).

**They do fill, on Ethereum.** The settlement contract's `Trade` events, blocks 26718533 to 26728532 (2026-12-27 01:56 to 12-28 11:30 UTC, Sunday to Monday morning): 16,114 trades, **65 buys of tokenized stocks**, 56 of
Ondo, 9 of xStocks, from about $0.60 (HOODon) to $12,000. Among them names without a usable pool:

| | Paid | Per token | Share on 12-28, 11:40 UTC | KyberSwap for the same |
|---|---|---|---|---|
| NVDLx `0x76aede5f…` | 0.0077 WETH, about $11.83 | about $11.22 | $11.06 | no route |
| BRK.Bx `0x3cb3c9c1…` | $29.57 | $594.50 | $588.55 | 88% off |
| QQQx `0x9658fb4f…` | $10,000 | $678.64 | $673.87 | 97% off |

**On BNB Chain, nothing was seen**: 430 trades from 10:16 to 11:31 UTC, no stock. The public node keeps 75 minutes there. Its good prices are therefore unproven. They are also the oddest: 19 of 50 lay
between 1.2 and 1.35% whatever the others asked (CNAx: 37.6% on Solana and Ethereum, 1.31% here), and the same token swung within seconds (TQQQx: 84.6% at $10, 0.2% at $20).

**One wallet was refused outright**: for an exchange's address CoW answers 403, "your account is deny-listed".

## 4. Is it one source?

| Pairs with both prices, $100 | Tokens | Median difference | Within 0.1 points | Within 0.5 |
|---|---|---|---|---|
| JupiterZ (Solana) and CoW Ethereum | 42 | **0.03** | 37 | 42 |
| CoW Ethereum and CoW BNB Chain | 48 | 0.19 | 18 | 30 |

- Solana and Ethereum show **one price**, also where it is absurd (CACCx 32.29% and 32.29%, BXPx 25.57 and 25.55%). BNB Chain shows it for about half the tokens and something else for the rest.
- **That it is xStocks' xChange is not shown.** The issuer says xChange is behind CoW Swap and 1inch on Ethereum and aggregators on Solana (xstocks.fi, "Introducing xChange"). But the Solana orders are plain Order Engine fills signed by at
  least four market makers' keys, without any issuer program; and of 64 CoW settlements read on Ethereum, one minted the token in its transaction. Makers pricing off the same primary quote would look exactly like this. *Inferred.*

## 5. What the first look claimed, and what became of it

| Claim | Now |
|---|---|
| 1. JupiterZ and CoW reach about half of a random sample within 3%, pools almost none | **confirmed** on another sample (20 and 24 of 50; pools 3) |
| 1. One source, xStocks' xChange | one price on Solana and Ethereum: **confirmed**. BNB Chain: **refuted**. xChange itself: **not proven** |
| 1. Spreads of 10 to 38% outside the session | **confirmed** (11 of 44) |
| 2. Thin xStocks from $10 on Solana, perhaps a rent effect | $10 **confirmed** as a real floor, **not** rent; but it varies, and 24% of the names need their token account first |
| 2. CoW Ethereum from $10; BNB Chain from $0.50 | **confirmed**, prices as given |
| 3. Every CoW quote unverified | true for stocks, but the test couldn't have shown otherwise: **corrected** (section 3). Real fills exist on Ethereum |
| 4. Ondo: 16 of 25 on Solana, sane prices for as many through CoW | **confirmed**: 16, 15, 15 within 3% of 25 |
| 5. `PROVIDERS.md` and `LIQUIDITY.md` contradict this | true of pools, outdated for the market; both updated |

## Limits

One morning, one hour of it, before the session, in the days between Christmas and New Year. One address for the wallet test. Costs are against xStocks' own price, which nobody checked here. A price at a time is not a fill later. CoW's fills are
a public node's last 10,000 blocks. Public endpoints without keys throughout. Which maker stands behind a quote is not told by any of the venues.

## Sources

`api.xstocks.fi`, `api.jup.ag`, `api.cow.fi`, `aggregator-api.kyberswap.com`, `ethereum-rpc.publicnode.com`, `bsc-rpc.publicnode.com`, `api.mainnet-beta.solana.com`; CoW's `crates/orderbook/openapi.yml`
(github.com/cowprotocol/services, `main`) and docs.cow.fi; [xstocks.fi/news/introducing-xchange](https://xstocks.fi/news/introducing-xchange); Ondo's token list (github.com/ondoprotocol/ondo-global-markets-token-list). All read 2026-12-28.
