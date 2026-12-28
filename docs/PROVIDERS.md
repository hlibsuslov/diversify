# Issuers and execution venues

As of 2026-12-14, with what a date beside it says was read later. **On 2026-12-28 the market makers' side was measured anew**: see "How many xStocks can
actually be traded" below, [the measurements](research/2026-12-28-stock-routes.md) and the proposal that follows from them, [liquidity-providers.md](design/liquidity-providers.md). Each fact is marked **live** (seen in a read-only request from this repo's checks), **docs** (official
documentation, linked) or **secondary** (news or aggregators). No trade was made for any of it, and no transaction seen here was
signed or sent.

## What Diversify does with each

| | Catalog | Reference price | Quotes | Execution |
|---|---|---|---|---|
| xStocks (Ethereum, BNB) | yes (the same API) | the same | on-chain pools, KyberSwap; CoW Protocol, a price only (2026-12-28) | pools where they exist, which is for few names; what CoW prices can't be bought from here |
| xStocks (Solana) | yes (public API, no key) | yes (xStocks price, multiplier; Pyth with a key) | Jupiter Metis + `/swap/v2/order` | Jupiter Metis, checked by the swap guard; or the `/swap/v2/order` RFQ route when `venues.jupiterOrder` is on and it pays more (below) |
| Ondo Stocks (Solana) | via the Jupiter token list | xStocks price of the same share where one exists | `/swap/v2/order` only (in market hours) | **yes, with `venues.jupiterOrder` on**: JupiterZ RFQ fills, checked by the order guard. Metis answers `TOKEN_NOT_TRADABLE` (live) |
| Ondo Stocks (Ethereum, BNB) | yes (Ondo's own token list) | xStocks price of the same share where one exists | on-chain pools, KyberSwap, Uniswap Trading API (key) | **only where a pool route exists**: the on-chain routers, KyberSwap (`venues.kyberswap` on) or a classic V2/V3 route (`venues.uniswapApi` on, key set). Ondo's UniswapX routes are quoted, never executed (below) |
| Securitize, Superstate | no | no | no | **no**: holders must be allowlisted after KYC |
| Dinari, Swarm | no | no | no | **no**: KYC |

`GET /api/capabilities` (MCP `get_capabilities`) reports the same, for this installation: each venue with whether it is executable under
the current settings and key.

## Live findings (2026-12-14)

- ASMLx, 1 USDC: Metis `/swap/v1/quote` routes through one FluxBeam pool, 17 736 units out, 76% price impact.
  `/swap/v2/order` routes through OKX, 77 647 units out (4.4×), 2.5%. Selling those 77 647 back quotes 0.701357 USDC (a 30%
  round trip at this size).
- ASMLon (Ondo, Token-2022): Metis says `TOKEN_NOT_TRADABLE`; `/swap/v2/order` says "Trading is not available outside of
  market hours" (a Sunday).
- `/swap/v2/order` gives the same answer as `/ultra/v1/order`, at both `api.jup.ag` and `lite-api.jup.ag`, without a key.

### The transactions `/swap/v2/order` builds (live, 2026-12-14, keyless, with a public exchange wallet as taker; nothing signed)

With a `taker`, `/order` returns the transaction to sign (and no transaction when the taker lacks funds: `errorCode` 1 or 2).
Seen for USDC to SOL, SOL to USDC, USDC to TSLAx, ORCLx, ASMLx and WIF, and USDC to the Ondo tokens TSLAon, ASMLon and AAPLon
(the Ondo ones in market hours); about thirty requests:

| Router | Seen | Programs in the transaction | Fee payer |
|---|---|---|---|
| `jupiterz` (RFQ) | whenever a market maker quoted: SOL, USDC, xStocks, Ondo tokens | compute budget, associated-token `create idempotent`, **Order Engine** `61DFfe...TpYH` (`fill`); Ondo tokens add a Jupiter Lend flash loan `jupgfS...6XS`, a secp256k1 attestation and the Ondo Global Markets program `XzTT4X...ogm` | the market maker (gasless); the wallet pays only the rent of a token account it needs |
| `dflow` | USDC to JUP and BONK, SOL to USDC | compute budget, DFlow aggregator `DF1ow4...7QBH` (45 accounts, most behind lookup tables) | the wallet |
| `okx` | SOL to TSLAx, USDC to SOL | compute budget, associated-token, OKX DEX Router `proVF4...CX3u` (89 accounts), token program (wrap, close) | the wallet |
| `metis` | **never**: with the other routers excluded `/order` answers 400 "Failed to get quotes", for every pair tried (without a key) | | |

For `jupiterz` the fill's output equals `outAmount` and `otherAmountThreshold` exactly (a guaranteed price: the fee, 2 to 10 bps, is in
it), and the fill's data is the published 24 bytes of arguments plus five bytes (the fee in bps, then four zero bytes), which the
program ignores. For ASMLx the RFQ fill paid 749 385 units for 10 USDC (74 939 per USDC), against the 17 736 per USDC Metis'
single-pool route gave for 1 USDC earlier the same day (not re-measured at 10 USDC): the better price of the first finding exists on
the RFQ route too, not only on OKX. The recorded answers are the fixture `apps/server/test/solana/fixtures/jupiter-order.json`.

### How many xStocks can actually be traded

**Through market makers about half, through pools almost none (live, 2026-12-28, 11:20 to 11:43 UTC, before the session; `scripts/liquidity/measure.mjs`).** 50 of 1,153 US xStocks at $100, against the
share's price:

| | Quoted | Within 3% |
|---|---|---|
| Jupiter Metis; KyberSwap on Ethereum, on BNB Chain | 6; 14, 10 | 3; 0, 0 |
| Jupiter `/swap/v2/order`, a price for nobody | 44 | 20 |
| the same, an order built for a named wallet | 31, and 12 more once the wallet has the token's account | 15 |
| CoW Protocol on Ethereum, on BNB Chain (prices it can't verify) | 50, 50 | 24, 42 |

- The order venue builds nothing under **$10** for the thin names, for some nothing under $100; names with a pool from $5. This is a minimum, not the account's rent. Why the engine doesn't see
  these orders yet: the proposal, 2.1.
- CoW fills such orders on Ethereum (65 stock buys in 33.5 hours, read from its contract); none was seen on BNB Chain in 75 minutes.
- Not measured with the US session open.

What follows is the measurement of two weeks before. It holds for the **pool route**; its "2-3% of the listed tokens are usable" is not true of the order venue.

**2026-12-14 00:42 UTC, Sunday evening in New York, the market closed.**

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

## How `/swap/v2/order` is executed (Solana)

Off by default. The owner turns it on with the setting `venues.jupiterOrder.enabled` (and `minAdvantageBps`, default 50: the order has
to pay at least 0.5% more than Metis, as the wallet receives it, since the RFQ price already contains Jupiter's fee). A key is not
needed: `/order` and `/execute` answer keyless (`/execute` has its own bucket, 20 requests a second). The setting is changed with
`PATCH /api/settings` by an owner session; an API key of any scope is refused.

1. **Quote.** The driver asks Metis and, in parallel, `GET /swap/v2/order` with the wallet as `taker` and `excludeRouters=metis,dflow,okx`.
   Only `jupiterz` is asked for: its transactions are the only ones whose layout is published and verified (below). Metis' own answer
   stands when the order is not better by the margin, when there is no order, or when anything about it cannot be verified; the reason
   is logged once (`venue.*` events). When Metis cannot route the token at all (Ondo), any verified order is used.
2. **Guard** (`chains/solana/order-guard.ts`, separate from the Metis swap guard). Before the quote is returned and again before
   signing, the transaction must consist of: compute budget (limit, price); associated-token `create idempotent` for the wallet's own
   account of the input or output mint; exactly one Order Engine `fill`; and, for Ondo tokens, the maker-side legs of the official
   flash-fill (flash loan, secp256k1 attestation, Ondo mint or redeem), which must not name the wallet or its token accounts. The
   fill is checked field by field: taker is the wallet, its token accounts are the wallet's canonical associated accounts of the right
   mints and token programs (or absent for native SOL, and then the mint is wrapped SOL), the maker is another signer who pays the
   fee, input amount is exactly the approved one, output amount is at least the approved minimum (the owner's slippage), and it expires
   within 10 to 300 seconds. Any other program, any transfer, approval, close or authority change, an unknown instruction, a lookup
   table that cannot be read, or the wallet paying the network fee: refused (the buy goes through Metis).
3. **Simulate, then sign.** The same bytes are simulated; their balances must show the wallet giving at most the approved input,
   receiving at least the minimum, and nothing else of its own changing beyond the rent of accounts opened for it. Only the wallet's
   signature slot is filled (the market maker signs in `/execute`).
4. **Submit and settle.** `POST /swap/v2/execute` with the signed transaction and the `requestId`. Its answer carries the transaction's
   id, which replaces the wallet's own signature as the transaction's hash; whether it landed is read from the chain by that id, as
   for every transaction (balances of the wallet give the amount received). Without the answer (a restart, a lost response) the
   landed transaction is found among the wallet's newest by the wallet's own signature, which is in it. A transaction is called expired
   only when its blockhash is gone and it is not on the chain. The wallet is charged no network fee for it.
5. **Delivery.** Always to the wallet; a recipient is served by the forward that follows (the existing path). A buy planned for direct
   delivery is not offered the order venue at all, so the owner's delivery policy keeps its meaning. The comparison with Metis is by
   output only: the wallet pays no network fee on an RFQ fill, which the margin does not credit. (`receiver` exists on `/order` for
   Metis and JupiterZ; a receiver's transfer is an extra token instruction by the wallet's authority, which this guard does not accept.)

**Never used:** `okx` and `dflow` routes. Both programs publish an Anchor IDL on chain, but nothing published says how their commission
and platform-fee accounts are paid, and most of their accounts sit behind lookup tables; a guess would be the only basis for signing
them. `metis` as an `/order` router is not used either (it never answered keyless; its transactions are the ones the Metis swap guard
already knows through `/swap/v1`). `/build` (Metis instructions) adds nothing over the current route.

## Issuers

| | xStocks (Backed) | Ondo Stocks | Securitize | Superstate | Dinari | Swarm |
|---|---|---|---|---|---|---|
| Chains | EVM incl. Ethereum, Solana, TON [5] | Ethereum, BNB, Solana [9] | Solana [22] secondary | Solana, Ethereum [24] | secondary | secondary |
| Token list API | public, no key [1] | `x-api-key` after onboarding [10][11]; address CSV public [31] | none found | none | KYC for trading [25] | none |
| Self-custody holding | "without technical transfer restrictions" [5]; freeze authority on Solana (secondary [17]) | "generally transferable outside the US" [14]; redemption needs KYC [30] | allowlist (secondary [23]) | allowlist [24] | flagged wallets blocked [25] | allowlist (secondary) |
| Splits, dividends | multiplier; EVM balance rebases, Solana does not [6] | reinvested; display multiplier on Solana/BNB [9] | — | real shares | — | — |
| Hours | tokens 24/7, mint/redeem 24/5 [5] | Sun 20:05 – Fri 19:59 ET, some 24/7 [20] | — | — | — | — |

Not confirmed: the Uniswap Trading API's live answers (no key was available: its guard and tests follow its documentation); on-chain sanctions checks in Ondo's EVM contracts; xStocks EVM pause/freeze functions; who fills Ondo orders on
UniswapX; Dinari's current chains; xStocks and Ondo API rate limits.

## Venues

| Venue | Key | Signing | Broadcast | Note |
|---|---|---|---|---|
| Jupiter Metis `/swap/v1` (used) | optional | plain transaction, guard-checked | own RPC | no RFQ |
| Jupiter `/swap/v2/order` + `/execute` (used for `jupiterz` when `venues.jupiterOrder` is on) | none: both answer keyless (live); `/execute` has its own bucket [4] | transaction built for `/execute`, partly signed: the wallet, then the maker [2] | Jupiter | RFQ (JupiterZ) used; OKX and DFlow never; 2 to 10 bps in the RFQ price [3] |
| Uniswap Trading API: classic routes (used when `venues.uniswapApi` is on) | `x-api-key` [20b] | transaction through the Universal Router 2.1.2, allowances as transactions of the wallet | you | V2 and V3 pools only; see below |
| KyberSwap aggregator (used when `venues.kyberswap` is on; priced always) | none; `x-client-id` (a generic name); optional `X-Api-Key` to the keyed gateway | MetaAggregationRouterV2 `swap` with the input sent to Kyber's executor; exact ERC-20 approval to the router | you | pools and RFQ market makers (`pmm-*`); see ASSET_PLACEMENT.md, "KyberSwap" |
| Uniswap Trading API: UniswapX | `x-api-key` [20b] | a signed Dutch-auction order (typed data) | fillers | **quoted only**; about $300+ per order [21]; Ondo listed 2026-06-30 [15] secondary |
| 0x Swap v2 | required; stocks opt-in by email [18][19] | Permit2 / AllowanceHolder | you | |
| CoW Protocol (its **price** is read since 2026-12-28; never bought at) | none; 10 quotes a second [29], 120 a minute and 1,000 an hour by its answers' headers | EIP-712 order | solvers | Ethereum, BNB Chain. Fee 2 bps, 0.3 for "correlated assets (stables, RWAs)"; the quotes of stocks said 0. `verified` only when asked for with `priceQuality: "verified"`. Refuses addresses on its deny list (403) |
| 1inch | Business Portal key [28] | — | — | |

## CoW Protocol's price (Ethereum, BNB Chain; 2026-12-28)

Read beside the other quotes and never bought at: the engine has no way to sign an order, and no setting changes that (ADR 0033, *proposed*, would). `chains/evm/cow-api.ts` sends the two tokens, the amount and an address that is nobody's; no
wallet, no key. The answer is what would arrive after the network's and CoW's fees. It counts as a price only within the impact limit of our own price of the token and is labelled when CoW couldn't verify it; otherwise the line keeps the reason
and no amount (`engine/price-only.ts`). KyberSwap's and the Uniswap API's prices are held to the same while they are off.

## How the Uniswap Trading API is executed (Ethereum, BNB Chain)

Needs the key (`DIVERSIFY_UNISWAP_API_KEY` or the panel's, Settings › Networks & keys) **and** the setting `venues.uniswapApi.enabled`
(owner only; `minAdvantageBps` default 50). Without the key the venue does nothing; with the key and the setting off, Uniswap's price is
still shown next to the on-chain quotes (`executable: false`) in tradability. A buy that pins a DEX, a vault wallet and a buy for direct
delivery keep the on-chain routers.

- **Quote.** `POST /quote` for an exact-input classic route over V2 and V3 pools, `permitAmount: EXACT` and
  `generatePermitAsTransaction: true` (the Permit2 allowance as a transaction, not as a signature), pinned to Universal Router 2.1.2
  with `x-universal-router-version`. The swap transaction comes with the quote, or from `POST /swap` when it does not. The minimum output
  is computed here from the owner's slippage and the quote's output, never taken from the API.
- **Guard** (`chains/evm/uniswap-guard.ts`, before the quote is returned and again before building). The transaction goes to the
  Universal Router address pinned in code for the chain (Ethereum `0x23617e59...De85`, BNB Chain `0xDc264714...7C9f`, from [34]), from the
  wallet, with the value of the input only if it is the native coin. Its calldata is decoded: the only commands are `PERMIT2_TRANSFER_FROM`,
  `WRAP_ETH`, `V2_SWAP_EXACT_IN`, `V3_SWAP_EXACT_IN`, `UNWRAP_WETH` and `SWEEP`, none allow-revert; the swaps spend exactly the approved
  amount along a path from the input to the output token; every recipient is the wallet (or the router, which must then send it on);
  nothing is left in the router; and the minimums the transaction guarantees add up to at least the approved minimum. Anything else
  (`PERMIT2_PERMIT`, `TRANSFER`, `PAY_PORTION`, V4 swaps, exact-output, sub-plans, an unknown router) is refused and the on-chain route
  is used; the reason is logged once.
- **Approvals.** Built here, never taken from the API, and exact: the token's allowance to Permit2 for this swap's amount (or the total
  of the wallet's open buys of the token), after a reset to 0 when a smaller one exists; then Permit2's allowance to the router for
  the same amount, expiring in 30 minutes. Never unlimited. The fee planner counts two approvals for a token buy while the venue is on.
  The comparison with the on-chain routes is by output only: an extra approval and a longer route cost gas the margin has to cover, so
  a small trade wants a larger `minAdvantageBps` than a large one. This is the Permit2 flow without an off-chain signature: the engine builds
  and simulates every transaction before it signs, and a Permit2 message has to be signed between the quote and the swap, which this
  sequence has no place for. (The API's "proxy approval" alternative, `0x00000000...ffad`, needs no signature either, but its calldata
  is a call to a contract whose interface is not published, so the guard could not read it.)
- **UniswapX** (Dutch V2, V3, priority): reported by `readOnlyQuotes` and tradability, never executed. It needs the wallet to sign an
  order as typed data and a filler to settle it, so what the wallet authorises could not be checked here against anything published;
  Ondo's tokens on Ethereum and BNB Chain are largely reached that way.
- **Not exercised against the live API**: there was no key to call it with. The calldata layouts were taken from Uniswap's documentation and
  SDK, and the guard is tested with calldata encoded to them; a response in a form the guard does not read is refused, which costs
  coverage, never safety.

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
[30] https://docs.ondo.finance/ondo-stocks/secondary-market-restrictions.md · [31] https://docs.ondo.finance/addresses.md ·
[32] https://github.com/jup-ag/rfq-webhook-toolkit (idls/order_engine.json, order-engine-sdk/src/fill.rs and flash_fill.rs, programs/order-engine) and
https://developers.jup.ag/docs/swap/routing/rfq/v1/settlement.md · [33] the on-chain Anchor IDLs of the OKX DEX Router (`proVF4...CX3u`) and the DFlow aggregator
(`DF1ow4...7QBH`), read from the program's IDL account · [34] https://developers.uniswap.org/docs/trading/swapping-api/supported-chains.md ·
[35] https://developers.uniswap.org/docs/protocols/universal-router/concepts/commands.md and the SDK's
sdks/universal-router-sdk/src/utils/routerCommands.ts · [36] https://developers.uniswap.org/docs/protocols/permit2/overview.md,
/docs/trading/swapping-api/concepts/permit2.md and /no-permit2-workflow.md · [37] https://trade-api.gateway.uniswap.org/v1/api.json (the OpenAPI document)
