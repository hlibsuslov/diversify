# How far DEX prices are from independent ones, 2026-12-23

Read-only, 20:30 to 21:30 UTC: DexScreener (`tokens/v1`, `token-pairs/v1`), DefiLlama (`prices/current`), CoinGecko's figures and the xStocks API,
for the 3,531 tokens of a full catalog that had a pair. Used by ADR 0017 and the constants of `packages/shared/src/price-trust.ts`.

## The batch answer

`tokens/v1` gave exactly one pair for each of the 3,531 tokens. For TSLAB it was a pool with $0.0003 of TSLAB while `token-pairs/v1` listed
one with $2.07M against USDT. For CRCLB it was at $2,273.83 in one answer and at $46.56 in a later one.

Stored prices against an independent one: 1,554 compared, 127 more than twice off, 75 more than ten times.

## Agreement

The pair's price against DefiLlama's, pairs against a stablecoin or a major coin, by the value of the pool's thinner side:

| Thinner side | Tokens | Median | 95% within | 98% within |
|---|---|---|---|---|
| ≥ $10k | 950 | 0.4% | 3.1% | 12.2% |
| ≥ $100k | 434 | | | 99% within 3.5% |

At ≥ $10k 16 tokens were over 20% off and the same 16 over 25%. DefiLlama against CoinGecko: 749 tokens, 95% within 1.3%, 99% within 4.7%, at most
14.1%. DefiLlama's own price was 9 minutes old at the median, 2.6 hours at 99%.

## No source is right by itself

| Token | Pools | Others | Which |
|---|---|---|---|
| MUB, BNB | $84.24 in a USDT pool with $35.7k and $64.6k of trades; $770.28 in another | share $767 | the smaller pool |
| GALA, Solana | 3.86e-8 in seven pools | $0.000815 (CoinGecko, DefiLlama) | can't be told: another contract |
| OPENAI, Solana | $1,853 and $1,815, $385k of trades | $1,229 (DefiLlama) | the pools |
| SNDKB, BNB (8 shares) | $695.62 | share $86.88, and so DefiLlama | both: DefiLlama gave the share |
| AZNx, Solana (0.511 of a share) | $89.69 | share $176.89, DefiLlama $176.53 | both |
| KLACon, BNB | | share $137.76, DefiLlama $1,399 | about ten shares, a count nobody publishes for Ondo on EVM |

Of 313 pairs against a coin that is neither a stablecoin nor a major, 202 were within 20% of an independent price: the other coin is a reason to ask, not to
refuse.

## The rule on the same catalog

Three quarters of it (2,700 tokens) through the new code against the live sources: about 70% `confirmed`, 8% `pool_only`, 6% `unproven`, 1.6% `conflict`, the rest without a pair. No believed
price was further from the independent source than its unit or age explains. One pool list was read for every ten tokens.
