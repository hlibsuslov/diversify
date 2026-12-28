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
| Relay API key (free) | moving a strategy's USDT/USDC between its own chains (chain lanes). With a key: `/quote/v3`, one quote in 1.3 s. Without: the keyless `/quote/v2`, one in 20 s, throttled since 2026-12-11, cut further from **2027-01-09** and **retired 2027-02-23** (docs.relay.link, read 2026-12-18), after which lanes can't move money without a key | Relay dashboard, Apps → Create (self-serve) | `DIVERSIFY_RELAY_API_KEY` |

Every key in this file can also be entered in the panel, Settings › Networks & keys (owner only, stored masked; a value in the environment
wins). Each row there says what the key unlocks and on which chains; Jupiter, Uniswap and Relay keys apply at once, Pyth and CoinGecko
at the next start.

## C. Extends liquidity coverage (keys, no partnership)

| Service | What it would add | Status in Diversify | Needs |
|---|---|---|---|
| Jupiter `/swap/v2/order` + `/execute` | RFQ market makers (JupiterZ): much better prices on thin xStocks, the only route to Ondo tokens on Solana (market hours) | **executable when you turn it on**: `venues.jupiterOrder.enabled` (off by default). Only JupiterZ routes, checked by their own guard; OKX and DFlow routes are quoted but never used | no key: both endpoints answer keyless (a key only raises the quote limit). The setting is owner-only: `PATCH /api/settings` with `{"venues": {"jupiterOrder": {"enabled": true, "minAdvantageBps": 50}, "uniswapApi": {...}}}` from an owner session (both venues are sent together) |
| Uniswap Trading API | better routes than the pinned routers on Ethereum and BNB Chain (classic V2/V3 pools, multi-hop and split) | **executable with the key and the setting**: `DIVERSIFY_UNISWAP_API_KEY` (or Settings > Providers) and `venues.uniswapApi.enabled`; exact-amount approvals; bought to the wallet. Without the setting its price is still shown beside the on-chain quotes | developer account and `x-api-key` (free tier, about 6 requests a second per their FAQ). Not exercised against the live API: no key was available when it was built |
| KyberSwap aggregator | pools and market makers (RFQ) on Ethereum and BNB Chain: real depth for Ondo stocks where the pools are thin | **executable with the setting**: `venues.kyberswap.enabled` (off by default, owner only); exact-amount approvals to its pinned router; bought to the wallet. Without the setting its price is still shown beside the on-chain quotes | no key: the public host answers a generic client name at about 3 requests a second. An optional `DIVERSIFY_KYBER_API_KEY` (or the key entered in Settings › Networks & keys, read at the next start) goes to its keyed gateway for higher limits (the gateway's path was checked, not exercised with a key) |
| Uniswap UniswapX | Ondo stocks and ETFs on Ethereum and BNB (largely reached through it) | **quotes only**, never executed: it needs a signed order (typed data) and a filler, which this engine does not do | UniswapX orders are only from about $300 anyway |
| CoW Protocol | a price for stocks no pool holds, on Ethereum and BNB Chain, to compare with | **a price only** since 2026-12-28: shown, never bought at; no setting | nothing: keyless |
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
| EVM liquidity | on-chain quoters | + Uniswap Trading API key and `venues.uniswapApi` | + Uniswap, 0x |
| Monthly cost | 0 | 0 (free tiers) | depends on the providers' current price lists: check them on their pages |

## What the owner should do first

1. Add a second Solana RPC endpoint (free) to `DIVERSIFY_RPC_SOLANA` (comma-separated).
2. Create a free Jupiter key and set `DIVERSIFY_JUPITER_API_KEY`.
3. Decide whether executing Jupiter `/swap/v2/order` routes is wanted (`venues.jupiterOrder`): they are built for it and checked by their
   own guard (see [PROVIDERS.md](PROVIDERS.md)), but it is a second route that signs, so read that section and the guard's test fixtures first.
   `GET /api/capabilities` shows whether it is on.
4. If better EVM routes matter: create a Uniswap developer key, set `DIVERSIFY_UNISWAP_API_KEY`, then turn on `venues.uniswapApi`. Ondo
   stocks on Ethereum/BNB that are only reachable through UniswapX stay quotes-only.
