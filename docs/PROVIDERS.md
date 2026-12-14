# Issuers and execution venues

As of 2026-12-14. Each fact is marked **live** (seen in a read-only request from this repo's checks), **docs** (official
documentation, linked) or **secondary** (news or aggregators). No trade was made for any of it.

## What Diversify does with each

| | Catalog | Reference price | Quotes | Execution |
|---|---|---|---|---|
| xStocks (Solana) | yes (public API, no key) | yes (xStocks price, multiplier; Pyth with a key) | Jupiter Metis + `/swap/v2/order` | Jupiter Metis, checked by the swap guard |
| Ondo Stocks (Solana) | via the Jupiter token list | xStocks price of the same share where one exists | `/swap/v2/order` only (in market hours) | **no**: Metis answers `TOKEN_NOT_TRADABLE` (live) |
| Ondo Stocks (Ethereum, BNB) | no | no | no | **no**: needs the Uniswap Trading API (key) or UniswapX (about $300 minimum) |
| Securitize, Superstate | no | no | no | **no**: holders must be allowlisted after KYC |
| Dinari, Swarm | no | no | no | **no**: KYC |

`GET /api/capabilities` (MCP `get_capabilities`) reports the same, for this installation.

## Live findings (2026-12-14)

- ASMLx, 1 USDC: Metis `/swap/v1/quote` routes through one FluxBeam pool, 17 736 units out, 76% price impact.
  `/swap/v2/order` routes through OKX, 77 647 units out (4.4×), 2.5%. Selling those 77 647 back quotes 0.701357 USDC (a 30%
  round trip at this size).
- ASMLon (Ondo, Token-2022): Metis says `TOKEN_NOT_TRADABLE`; `/swap/v2/order` says "Trading is not available outside of
  market hours" (a Sunday).
- `/swap/v2/order` gives the same answer as `/ultra/v1/order`, at both `api.jup.ag` and `lite-api.jup.ag`, without a key.

### How many xStocks can actually be traded (live, 2026-12-14 00:42 UTC)

The xStocks API lists 1 557 tokens, 1 542 of them on Solana. A seeded random sample of 120 was quoted through the executable
route (Jupiter Metis): buy at $1, $10 and $100, then sell exactly what the buy got; plus `/swap/v2/order` at $10. Rules as in
the engine (impact over 3% or a round trip losing over 6%: excessive; over 1% or 3%: with limits).

| Size | Tradable | With limits | Excessive | No sell route | No buy route |
|---|---|---|---|---|---|
| $1 | 2 | 2 | 7 | 3 | 106 |
| $10 | 2 | 1 | 8 | 2 | 107 |
| $100 | 1 | 1 | 11 | 2 | 105 |

Usable at $10: COINx, ORCLx, PGx. No buy route at $10: 88 `TOKEN_NOT_TRADABLE` (Jupiter doesn't route the token), 19
`NO_ROUTES_FOUND`. `/swap/v2/order` quoted 16 of the 120 at $10, better than the executable route by more than 5% for 4.
Roughly 2–3% of the listed tokens are usable at these sizes: a basket should be checked with `analyze_basket` before it is
funded. Jupiter's own `priceImpactPct` is not enough: HPEx quoted 0.02% for $10 and selling the result returned under 1%;
the engine classifies by the round trip as well.

So the 9 INTUx failures of the incident and the poor prices of thin xStocks are partly a property of the Metis route, not of
the market: better quotes exist. They are shown by tradability (as `alternatives`, `executable: false`) and not used.

## Why `/swap/v2/order` is not executed (yet)

`/order` with a taker returns a whole transaction built for Jupiter's `/execute`, which broadcasts it; RFQ fills get the market
maker's signature there (docs [2][3]). The swap guard (`chains/solana/swap-guard.ts`) only signs instruction shapes it has
verified against live Metis responses; routes through OKX, DFlow or JupiterZ use other programs it cannot check. Executing them
needs: the guard extended to those programs (verified against live transactions), a Jupiter API key for `/execute`, and
settlement that reads the result from `/execute`. That is a separate change, not done here. `/build` (Metis instructions) adds
nothing over the current route.

## Issuers

| | xStocks (Backed) | Ondo Stocks | Securitize | Superstate | Dinari | Swarm |
|---|---|---|---|---|---|---|
| Chains | EVM incl. Ethereum, Solana, TON [5] | Ethereum, BNB, Solana [9] | Solana [22] secondary | Solana, Ethereum [24] | secondary | secondary |
| Token list API | public, no key [1] | `x-api-key` after onboarding [10][11]; address CSV public [31] | none found | none | KYC for trading [25] | none |
| Self-custody holding | "without technical transfer restrictions" [5]; freeze authority on Solana (secondary [17]) | "generally transferable outside the US" [14]; redemption needs KYC [30] | allowlist (secondary [23]) | allowlist [24] | flagged wallets blocked [25] | allowlist (secondary) |
| Splits, dividends | multiplier; EVM balance rebases, Solana does not [6] | reinvested; display multiplier on Solana/BNB [9] | — | real shares | — | — |
| Hours | tokens 24/7, mint/redeem 24/5 [5] | Sun 20:05 – Fri 19:59 ET, some 24/7 [20] | — | — | — | — |

Not confirmed: on-chain sanctions checks in Ondo's EVM contracts; xStocks EVM pause/freeze functions; who fills Ondo orders on
UniswapX; Dinari's current chains; xStocks and Ondo API rate limits.

## Venues

| Venue | Key | Signing | Broadcast | Note |
|---|---|---|---|---|
| Jupiter Metis `/swap/v1` (used) | optional | plain transaction, guard-checked | own RPC | no RFQ |
| Jupiter `/swap/v2/order` + `/execute` | quotes keyless; `/execute` keyed [4] | transaction built for `/execute` [2] | Jupiter | RFQ (JupiterZ), OKX, DFlow; 10 bps fee on most pairs [3] |
| Uniswap Trading API / UniswapX | `x-api-key` [20b] | Permit2 / signed Dutch order | you / fillers | UniswapX about $300+ per order [21]; Ondo listed 2026-06-30 [15] secondary |
| 0x Swap v2 | required; stocks opt-in by email [18][19] | Permit2 / AllowanceHolder | you | |
| CoW | none for basics [29] | EIP-712 order | solvers | |
| 1inch | Business Portal key [28] | — | — | |

Never used for a buy: perpetuals, CFDs or synthetic exposure in place of a spot token.

## Sources

[1] https://docs.xstocks.fi/apis/openapi · [2] https://developers.jup.ag/docs/swap/order-and-execute.md ·
[3] https://developers.jup.ag/docs/swap/index.md · [4] https://developers.jup.ag/docs/portal/rate-limits.md ·
[5] https://docs.xstocks.fi · [6] https://docs.xstocks.fi/docs/dividends-and-stock-splits ·
[9] https://docs.ondo.finance/ondo-global-markets · [10] https://docs.ondo.finance/api-reference/overview.md ·
[11] https://docs.ondo.finance/api-reference/quickstart.md · [14] https://docs.ondo.finance/ondo-stocks/transferability.md ·
[15] https://www.kucoin.com/news/flash/ondo-integrates-with-uniswap-enables-trading-of-430-tokenized-stocks-and-etfs ·
[17] https://dexscreener.com/solana/XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB ·
[18] https://0x.org/post/tokenized-equities-xstocks · [19] https://0x.org/post/0x-now-supports-ondo-stocks ·
[20] https://docs.ondo.finance/ondo-stocks/market-hours-and-trading-availability.md ·
[20b] https://developers.uniswap.org/docs/trading/swapping-api/faqs ·
[21] https://developers.uniswap.org/docs/trading/swapping-api/supported-chains.md ·
[22] https://www.theblock.co/news/defi/2026-05-05-securitize-taps-jump-and-jupiter-as-it-rolls-out-fully-onchain-regulated-onchain-stocks-400051 ·
[23] https://solanacompass.com/news/securitize-launches-securitize-stocks-on-solana-12-us-equities-as-11-backed-security-entitlements ·
[24] https://docs.superstate.com/investors/tokenized-equities · [25] https://docs.dinari.com/docs/restrictions ·
[28] https://business.1inch.com/portal/documentation/apis/authentication · [29] https://docs.cow.fi/cow-protocol/integrate/api ·
[30] https://docs.ondo.finance/ondo-stocks/secondary-market-restrictions.md · [31] https://docs.ondo.finance/addresses.md
