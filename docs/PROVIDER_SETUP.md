# Provider setup: what the owner connects, and what it changes

Checked 2026-12-14 against official documentation (sources in [PROVIDERS.md](PROVIDERS.md)) and read-only live quotes. Prices of
paid plans are not listed where they could not be confirmed on the provider's own page: check them there before buying. Nothing
here was registered, bought or accepted on the owner's behalf.

Diversify works in the free configuration: every row marked A below. Everything else adds reliability or coverage.

## A. Needed for the basics (free)

| Service | What for | Account / key | Setting | How to check |
|---|---|---|---|---|
| A Solana RPC | balances, deposits, sending | public endpoint works; a free key from any RPC provider is steadier | `DIVERSIFY_RPC_SOLANA` (several, comma-separated) | `GET /api/diagnostics/providers` or MCP `get_provider_status`: each endpoint's condition and capabilities |
| An Ethereum / BNB RPC | the same on EVM chains | public endpoints work, rate-limited | `DIVERSIFY_RPC_ETHEREUM`, `DIVERSIFY_RPC_BSC` | same |
| Jupiter (Solana swaps) | quotes and the executable route | keyless: one call in about 2 s | `DIVERSIFY_JUPITER_API_KEY` (optional) | a preview of a Solana strategy |
| xStocks public API | the tokenized-stock catalog, prices, multipliers | none | none | MCP `get_capabilities` lists the issuer |

## B. Recommended for stability

| Service | What it changes | Account | Setting |
|---|---|---|---|
| Jupiter API key (free tier) | 1 call per second instead of one in 2 s: previews, buys and tradability checks wait less | free account at portal.jup.ag | `DIVERSIFY_JUPITER_API_KEY` |
| A second and third RPC endpoint per chain | rate limits and 403s of one provider no longer stop scans or withdrawals (the pool moves to the next one) | free accounts at any RPC provider | add the URLs to the chain's `DIVERSIFY_RPC_<CHAIN>` |
| Pyth (Hermes) | a second reference price for stocks; weekend and pre-market checks have a source besides the issuer | API key from Pyth/Douro Labs | `DIVERSIFY_PYTH_API_KEY` |

## C. Extends liquidity coverage (keys, no partnership)

| Service | What it would add | Status in Diversify | Needs |
|---|---|---|---|
| Jupiter `/swap/v2/order` + `/execute` | RFQ market makers (JupiterZ), OKX, DFlow routes: much better prices on thin xStocks, the only route to Ondo tokens on Solana | **quotes only** (shown as `executable: false`); not executed | a Jupiter key for `/execute`, and extending the swap guard to the programs those routes use (code work, then a review) |
| Uniswap Trading API / UniswapX | Ondo stocks and ETFs on Ethereum and BNB | **not integrated** | developer account and `x-api-key` (free tier, about 6 requests a second per their FAQ); UniswapX orders only from about $300 |
| 0x Swap API v2 | RFQ depth for xStocks on Ethereum, Ondo routes | **not integrated** | API key; tokenized stocks need a separate opt-in by email |

## D. Needs a commercial agreement or KYC (not possible for an app alone)

| Service | Why |
|---|---|
| Ondo Global Markets API, mint and redeem | API key after onboarding; mint/redeem for qualified, KYC'd, non-US customers |
| xStocks issuance and redemption, xChange RFQ | issuer onboarding; not available to an arbitrary self-custody wallet |
| Securitize, Superstate | holders must be allowlisted after KYC |
| Dinari, Swarm | KYC |

## E. Only when scaling

Paid RPC plans and the higher Jupiter tiers: only needed when one installation runs many wallets or assessments.

## Recommended configurations

| | Free / Personal | Reliable self-hosted | Production / commercial |
|---|---|---|---|
| Solana RPC | public | 2-3 free-tier endpoints | a paid endpoint plus a free fallback |
| Jupiter | keyless | free key | paid tier |
| Reference prices | xStocks | xStocks + Pyth | xStocks + Pyth |
| EVM liquidity | on-chain quoters | + Uniswap Trading API key | + Uniswap, 0x |
| Monthly cost | 0 | 0 (free tiers) | depends on the providers' current price lists: check them on their pages |

## What the owner should do first

1. Add a second Solana RPC endpoint (free) to `DIVERSIFY_RPC_SOLANA` (comma-separated).
2. Create a free Jupiter key and set `DIVERSIFY_JUPITER_API_KEY`.
3. Decide whether executing Jupiter `/swap/v2/order` routes is wanted: it needs code work on the swap guard and a security review
   before it may sign anything (see [AUDIT-2026-12.md](AUDIT-2026-12.md)).
4. If Ondo stocks on Ethereum/BNB matter: create a Uniswap developer key; integration work follows.
