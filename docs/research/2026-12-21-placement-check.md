# Does the recommended token give the most for the money? (2026-12-21)

Fifteen assets, 86 tokens on Ethereum, BNB Chain and Solana, quoted at $25, $100 and $1,000 with the engine's own
`assessTradability` (USDC in, straight back out; nothing signed), 21:00 to 21:15 UTC. The US market had just closed (21:00),
so every stock figure here is after-hours, and none is from the session. KyberSwap and the Jupiter order venue were off, as by default.
Data: `apps/server/test/fixtures/placement/quotes-2026-12-21.json`; `placement-live.test.ts` replays it through the ranking.

"Got" is the coins, ounces or shares a buy received, less the network fee; for stocks, against the share price the engine read with the quote, with
Ondo's real shares per token (`scaledUiAmountConfig` of its Solana mints: SPY 1.0118, QQQ 1.0053, NVDA 1.0028). Moving money is
not counted here.

## Result

In 45 cases the recommended token gave the most among those that pass the rules in 37, within 0.04% of the most in 4, and 0.12 to
0.21% less in 4 (AAPL at every size, CAKE at $25).

| Asset | $25 | $100 | $1,000 | Next best got, at $100 |
|---|---|---|---|---|
| NVDA | NVDAx Solana 0.00% | same 0.01% | same 0.02% | NVDAB BNB −0.05% |
| SPY | SPYx Solana 0.00% | same 0.02% | same 0.01% | SPYB BNB +0.01% |
| TSLA | TSLAx Solana 0.01% | same 0.01% | same 0.01% | TSLAB BNB −0.40% |
| AAPL | AAPLB BNB 0.10% | same 0.24% | same 0.30% | AAPLx Solana **+0.21%** |
| COIN | COINx Solana 0.17% | same 0.20% | same 0.35% | none passes |
| QQQ | QQQB BNB 0.04% | same 0.03% | same 0.07% | QQQx Solana −0.09% |
| MSTR | MSTRx Solana 0.09% | same 0.09% | same 0.65% | MSTRB BNB −0.18% |
| GOOGL | GOOGLx Solana 0.04% | GOOGLB BNB 0.07% | GOOGLB BNB 0.10% | GOOGLx Solana −0.05% |
| GLD | GLDx Solana 0.03% | same 0.02% | same 0.07% | none passes |
| Gold | PAXG Ethereum 0.21% | same 0.07% | same 0.07% | XAUT Ethereum −0.24% (ounces) |
| LINK | Ethereum 0.26% | Ethereum 0.12% | Ethereum 0.14% | Solana −0.51% |
| AAVE | Solana 0.10% | Solana 0.08% | Ethereum 0.16% | Ethereum +0.03% |
| UNI | Ethereum 0.26% | same 0.12% | same 0.13% | none passes |
| WETH | Ethereum 0.20% | same 0.06% | same 0.08% | none passes |
| CAKE | BNB 0.08% | same 0.08% | same 0.18% | Solana −0.04% (**+0.21%** at $25) |

## Errors found, and fixed with a failing test first

- **A larger size that fails failed a smaller buy.** SPYon on BNB Chain costs 1.50% at $150 and 65% at $1,000; TSLAon on Ethereum
  1.19% at $150 and 2.24% at $1,000. A $150 buy was read at $1,000. Now that is "not measured", and the buy's own size is measured.
- **The third option was never measured.** Placement queued only the first two ranked options, even when both were fresh.
- **Bridged copies passed as originals.** Binance's LINK and AAVE on BNB Chain are named "ChainLink Token" and "Aave Token", and
  were the pick at $25. Known copies are now recognised by address: 14 Binance pegs, 11 Wormhole tokens on BNB, 1 on Solana.
- **"UNI" found Universal Display.** A company whose name contains the query won over the coin with that exact symbol.

## What decides by kind

- **Stocks: the issuer decides the chain.** xStocks trade on Solana only, bStocks on BNB Chain. On Ethereum only some Ondo tokens
  fill, at 0.4 to 1.5%. xStocks on Ethereum and BNB Chain have no usable market.
- **Ondo on Solana needs the order venue.** Pools lost 8 to 99% there and back at $25 (GOOGLon excepted); JupiterZ quoted near 0%. The comparison says so on the line.
- **Premium.** TSLAB got 0.40% fewer shares than TSLAx while its cost says 0.25%: the rest is a price above the share, which a
  round trip can't see. xStocks
  were within 0.1% of the share up to $100 except COIN and MSTR (0.1 to 0.2%).
- **Gold.** The bridged copies were cheaper to trade at $25 (XAUt0 on Solana 0.03%) and stay out by rule 3.
- **Crypto.** At $25 Ethereum's fee (about $0.05 that evening) is most of the cost; from $100 depth decides.

## Not covered

One quarter of an hour, after the close: no quote from the US session, from a weekend, or from a pot in USDT.
