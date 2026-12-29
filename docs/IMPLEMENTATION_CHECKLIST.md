# Implementation checklist

The owner's specifications of December 2026, item by item: what is done, what is tested, what waits and why. Updated with each
change; the newest state is at the top of each section.

Legend: **IMPLEMENTED** (code), **TESTED** (automated tests), **LIVE** (verified with read-only live quotes), **KEY** (needs an
API key), **PARTNER** (needs an agreement or KYC), **DEFERRED** (not done yet), **NOT VIABLE**.

## Strategy reconciliation and allocation lifecycle (PR: fix/strategy-replan)

- [x] Plans bound to a configuration fingerprint and version; stale reservations free at once; replan (dry run, journal,
      idempotent) on every relevant edit; executor retires stale buys before signing. IMPLEMENTED, TESTED.
- [x] Plan state (`/plan-state`, MCP `inspect_strategy_state`), replan (`/replan`, MCP `replan_strategy`, CLI). IMPLEMENTED, TESTED.
- [x] Preview answers while waiting (status, reasons, next check), for an enabled or disabled strategy. IMPLEMENTED, TESTED.
- [x] A switched-off strategy forgets its waiting reason. IMPLEMENTED, TESTED.
- [x] Panel: waiting explained in the preview; editor warns that a basket change replans the pot. IMPLEMENTED, TESTED (unit, e2e).

## RPC reliability, withdrawal safety, observability

- [x] SDK errors read from their fields; no 'npx decode' text anywhere. IMPLEMENTED, TESTED.
- [x] RpcPool: Retry-After on 429, 403 denied per method, request priorities, per-capability health. IMPLEMENTED, TESTED.
- [x] RPC failures before signing don't spend attempts (wait up to 6 h); confirmations and withdrawals first. IMPLEMENTED, TESTED.
- [x] Solana scan: an unretrievable transaction no longer stalls the wallet (retry queue in the cursor). IMPLEMENTED, TESTED.
- [x] Withdrawals: idempotency key, groups, phase, funds status, retry of the failed one only (owner, within a day). IMPLEMENTED, TESTED.
- [x] Event log: repeats grouped, categories, filter. IMPLEMENTED, TESTED.
- [x] Panel: plain balance errors with retry and details; several assets as one operation. IMPLEMENTED, TESTED (unit, e2e).
- [ ] WebSocket subscriptions instead of polling. DEFERRED (polling is adaptive and thinned for idle wallets).
- [ ] Wallet-level RPC budgets per provider (beyond per-endpoint pacing). DEFERRED.

## Transit wallets, primary wallet, closing and settlement

- [x] Primary wallet per chain: suggested, set by the owner only (API, panel, MCP `get_primary_wallet`). IMPLEMENTED, TESTED.
- [x] Close: return the strategy's own pot to the primary wallet, or send it to an allowed address (owner only, exactly the
      pot, never the shared wallet's other money); final investment; keep; transfer. IMPLEMENTED, TESTED.
- [x] `onClose` strategy setting (ask, return_primary, keep): preselects the close dialog, never acts by itself. IMPLEMENTED.
- [x] Send to a new address typed by the owner, confirmed with the master password, optionally saved; zero, burn and system
      addresses refused; never from an API key. IMPLEMENTED, TESTED.
- [x] The chain's coin goes last when several assets are sent together. IMPLEMENTED, TESTED.
- [x] Wallet residuals (balance vs pots vs in flight vs free): API, MCP `list_wallet_residuals`. IMPLEMENTED, TESTED.
- [x] Money arriving on a closed strategy's wallet is reported, not invested. IMPLEMENTED, TESTED.
- [x] Convert-and-send (option D): preview with bounds and a plan hash, owner-only execute, close action `convert_send`, MCP
      `preview_convert`. IMPLEMENTED, TESTED (simulator chain; no live swap).
- [x] Closing empty Solana token accounts to recover rent (owner only, idempotent, accounts a strategy uses are kept). IMPLEMENTED,
      TESTED (fake RPC and simulator; nothing sent on mainnet).
- [x] Wallet card redesign (details folded, role badge, Manage menu), Send in steps, QR scan where the browser can, 25/50/75%/Max.
      IMPLEMENTED, TESTED (e2e at desktop and 360px).
- [ ] Settings UI for `onClose`. DEFERRED (API and close dialog use it).

## Liquidity, registry, cross-chain (latest specification)

- [x] Tradability from buy and sell quotes at sizes; Jupiter `/swap/v2/order` read-only; live sample of 120 xStocks. LIVE.
- [x] Provider matrix and owner setup: [PROVIDERS.md](PROVIDERS.md), [PROVIDER_SETUP.md](PROVIDER_SETUP.md).
- [x] Reproducible coverage benchmark over the full catalog (per-issuer counts, seeded sample both ways, kept reports to compare):
      `POST /api/benchmarks`, MCP `start_coverage_benchmark` / `get_coverage`. IMPLEMENTED, TESTED. Live numbers: run it on the
      installation (the 2026-12-14 sample of 120 Solana xStocks is in PROVIDERS.md).
- [x] Executing `/swap/v2/order` routes behind `settings.venues.jupiterOrder` (off). Only the `jupiterz` RFQ router passes the guard;
      OKX and DFlow are refused (commission accounts not documented). IMPLEMENTED, TESTED, LIVE quotes; `/execute` not run live.
- [x] Uniswap Trading API classic routes behind `settings.venues.uniswapApi` (off) with a calldata guard and exact Permit2 allowances.
      IMPLEMENTED, TESTED, KEY (never called live: no key). UniswapX quote-only, 0x: DEFERRED.
- [ ] Ondo API, xStocks xChange RFQ, issuance/redemption. PARTNER.
- [ ] Universal registry entities (underlying, instrument, issuer) beyond ticker/ISIN grouping. DEFERRED.
- [x] Icon resolver with server-side cache and SSRF-safe fetching (`/api/icons`, issuer > curated lists > CoinGecko/Trust Wallet >
      same asset elsewhere > another issuer's logo of the same share > drawn initials). IMPLEMENTED, TESTED (live fetch of one logo; private addresses refused).
- [~] Logical baskets: a basket item's `alternatives` (same chain, chosen by the owner) are bought while the item's own token is set aside. Issuers and chains as a registry stay DEFERRED.
- [x] Cross-chain route planner (preview, MCP, Settings comparison) and CCTP bridge operations (state machine, migration v16).
      IMPLEMENTED, TESTED; bridging is allowed by default since ADR 0005, each bridge waits for the owner. EVM→EVM executable;
      Solana leg plan-only; BNB Chain has no USDC CCTP: NOT SUPPORTED. No panel flow to plan or approve a CCTP bridge (API only): DEFERRED.
- [x] Lane transfers between a strategy's own chains through Relay ([CHAIN_LANES.md](CHAIN_LANES.md)): off for a new strategy
      (ADR 0011), a strategy's first live transfer approved in the panel (ADR 0005). IMPLEMENTED, TESTED.
- [x] `maxAssetsPerBuy: "all"`, INSTANT / ADAPTIVE / ECONOMY modes (engine/execution-mode.ts, held legs per token).
- [x] Pricing policies STRICT_MARKET_HOURS / EXTENDED_HOURS / ADAPTIVE / TWENTY_FOUR_SEVEN_VERIFIED. IMPLEMENTED, TESTED.
      EXTENDED_HOURS buys outside the regular session on the xStocks issuer API's quote; a token no source prices then waits. IMPLEMENTED, TESTED.
- [x] Catalog filters (issuer, available to buy/sell, for USD, trading status), company search with representation comparison.
      IMPLEMENTED, TESTED.
- [x] Connections settings: owner's keys and RPC entered in the panel, masked, env wins. IMPLEMENTED, TESTED.

## Smart fees and micro-investing

- [x] One fee rule for planner, executor and previews; a delivery priced as a transfer (Solana exact, EVM transfer gas). IMPLEMENTED, TESTED.
- [x] Fee policy individual / portfolio / hybrid with a per-buy cap and per-buy allowance. IMPLEMENTED, TESTED.
- [x] Minimum deposit for the whole basket (readiness, MCP). IMPLEMENTED, TESTED. $2 into 20 tokens verified on the simulator with
      Solana's fees (hold: all 20; forward at 1%: waits, minimum $2.30).
- [x] Reservations survive execution-only edits; freed only by allocation changes. IMPLEMENTED, TESTED.
- [x] Swap simulation failures classified by the failing program (logs); token set aside after its attempts. IMPLEMENTED, TESTED.
- [x] MCP get_permissions; transfer requests between own wallets with owner approval. IMPLEMENTED, TESTED.
- [ ] Daily and absolute fee caps (`maxDailyFeeUsd`, `maxAbsoluteFeeUsd`). DEFERRED (the per-strategy `dailyCapUsd` caps spending).
- [ ] Route choice by net value after all costs across venues (today: the pinned route, a venue only when it beats it by
      `minAdvantageBps`). DEFERRED.
- [x] Several sends of bought tokens in one Solana transaction (ADR 0015, `DIVERSIFY_SWEEP`, off by default). IMPLEMENTED, TESTED.
- [ ] Batching several swaps into one Solana transaction. DEFERRED (one failing swap must not undo the others).
- [~] Gas top-up in the panel: each strategy address shows what fee coin is missing. Refilling it from another own wallet: DEFERRED.
