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
- [ ] Convert-and-send (option D). DEFERRED: needs a swap followed by a transfer as one confirmed plan.
- [ ] Closing empty Solana token accounts to recover rent. DEFERRED.
- [ ] Wallet card redesign (details folded, fewer badges), QR scan, 25/50/75% amounts. DEFERRED.
- [ ] Settings UI for `onClose`. DEFERRED (API and close dialog use it).

## Liquidity, registry, cross-chain (latest specification)

- [x] Tradability from buy and sell quotes at sizes; Jupiter `/swap/v2/order` read-only; live sample of 120 xStocks. LIVE.
- [x] Provider matrix and owner setup: [PROVIDERS.md](PROVIDERS.md), [PROVIDER_SETUP.md](PROVIDER_SETUP.md).
- [x] Reproducible coverage benchmark over the full catalog (per-issuer counts, seeded sample both ways, kept reports to compare):
      `POST /api/benchmarks`, MCP `start_coverage_benchmark` / `get_coverage`. IMPLEMENTED, TESTED. Live numbers: run it on the
      installation (the 2026-12-14 sample of 120 Solana xStocks is in PROVIDERS.md).
- [ ] Executing `/swap/v2/order` routes (RFQ, OKX). DEFERRED, KEY: swap guard must verify those programs first.
- [ ] Uniswap Trading API / UniswapX, 0x. KEY.
- [ ] Ondo API, xStocks xChange RFQ, issuance/redemption. PARTNER.
- [ ] Universal registry entities (underlying, instrument, issuer) beyond ticker/ISIN grouping. DEFERRED.
- [ ] Icon resolver with server-side cache and SSRF-safe fetching. DEFERRED.
- [~] Logical baskets: a basket item's `alternatives` (same chain, chosen by the owner) are bought while the item's own token is set aside. Issuers and chains as a registry stay DEFERRED.
- [ ] Cross-chain planning and bridges (CCTP etc.). DEFERRED; execution stays off until the owner enables it.
- [x] `maxAssetsPerBuy: "all"`, INSTANT / ADAPTIVE / ECONOMY modes (engine/execution-mode.ts, held legs per token).
