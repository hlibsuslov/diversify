# Incident: Tech Future 20 retried buys for two hours and lost 0.630202 USDT from its pot

Strategy *Tech Future 20* on Solana (Jupiter): a basket of 20 tokenized stocks, a 3.80 USDT deposit, a 0.02 SOL gas
reserve, up to 4 and later 20 tokens a batch, a 1% premium limit and a 1% price-impact limit. In 24 hours the engine made
184 executions and bought nothing; the pot went from 3.800000 to 3.169798 USDT. The nine failed INTUx buys, none with a
transaction hash, add up to exactly the 0.630202 that went missing. The strategy was switched off by hand.

The replay is `apps/server/test/incident-tech-future-20*.test.ts` (simulator chain, no real funds); the regression test that
fails on the previous engine is *a token the aggregator can't route* in `apps/server/test/fund-safety.test.ts`.

## Root causes

1. **A failed buy kept its pot money.** A batch consumes the pot's credits and hands each buy its part. Only the guards
   that called `deferToPot` gave the money back; a buy that ended `failed` (a quote error after five attempts, a failed
   simulation, a revert) or was cancelled by the operator never did. Jupiter answered `TOKEN_NOT_TRADABLE` for INTUx; the
   executor treated it as a transient error, retried it five times with a growing delay and marked the buy `failed`. Its
   money stayed in the wallet but left the books: nine such buys are the 0.630202.
2. **Nothing remembered that INTUx can't be bought.** Every new batch planned INTUx again, and each buy asked Jupiter five
   times. The other legs went back to the pot (price impact, no reference price), which paused the whole strategy for
   10–15 minutes and then planned the same batch again: a retry storm of 184 executions without a single fill.
3. **No reference share prices.** The xStocks price API answers `{"quote": null}` when it has no price (it does so on
   weekends and for shares it doesn't price). The client validated `quote` as a positive number, so a null was a "broken
   answer", and the catalog then stored `referencePriceUsd: null` over the last good price. Every stock leg went back to
   the pot as "no reference share price".
4. **Thin pools.** $0.19 legs moved several pools by more than the 1% price-impact limit; correctly refused, but, with 2.,
   the refusals came back every few minutes.
5. **One refusal paused everything.** A guard that refused one token (impact, premium, reference) set the cooldown of the
   whole strategy, so the tradable tokens waited with it.

Two more defects found during the audit: a buy deferred with simulated (test) money came back to the pot as real money;
and the buy-back credit was written in its own transaction before the buy's final status, so a stop between the two
writes left the money in the pot *and* the buy runnable (a double spend after the restart).

## What changed

| Area | Change | Code |
|---|---|---|
| Fund lifecycle | Every batch buy settles against its pot share exactly once: `planned = spent + returned + unbacked`. A buy that ends without spending (failed, skipped, cancelled, reverted, expired) gives the rest back in the same transaction as its final status; a confirmed smaller buy (caps) gives back the remainder. Nothing is returned while a transaction may still land. A buy whose money is already back never runs. | `engine/settlement.ts`, `Executor.finish`, `routes-trading.ts` (cancel), `basket-edit.ts` |
| Error classes | transient, infrastructure, asset, market, financial, permanent; rate limits and 5xx retry with a 30 s jittered backoff, no route is not retried | `engine/failure.ts` |
| Token availability | A token that fails for a reason of its own is set aside with a growing wait (no route: 30 min → 24 h; not tradable: 1 h → 24 h; impact, premium, reference: 10–15 min → 2–6 h; closed session: until the open). The scheduler gives it no leg (its weight stays, it is owed what it missed); a buy already planned goes back without a quote. A confirmed buy clears it. | `engine/asset-health.ts`, `asset_status` table |
| Retry storm | 30 buys in an hour and none confirmed pauses the strategy for an hour, money in the pot | `BatchScheduler.retryStorm` |
| Reference prices | One service: issuer API and Pyth (with a key), per-source cache, rate limit, circuit breaker with jittered backoff; quote time vs fetch time; 5-minute freshness; the issuer's quote (no time) only in session; sources more than 2% apart or a Pyth confidence over 1%: no reference; the last good price is kept, never overwritten by null | `tokens/reference-prices.ts` |
| Micro-buys | A new token's account rent (refundable) is planned against the wallet's SOL, not the fee limit; tokens that don't fit wait and stay owed; a refill covers the rent | `accountSetupCost`, `BatchScheduler.fitRent` |
| RPC | Solana endpoints with their own circuit breakers; healthy first, round-robin; open ones still tried last; errors shown with the host only | `RpcPool` |
| Transparency | Readiness per token, tokens set aside, provider health, reconciliation report and repair (API, CLI, MCP) | `routes-diagnostics.ts`, `asset-readiness.ts`, `reconcile.ts` |

Unchanged on purpose: the user's limits (premium, impact, fees, caps) are never loosened by the engine; amounts and
minimum outputs still come only from DEX quotes; no model takes part in any buy decision.

## Reconciliation of existing records

The books identity, per strategy and input asset (real money):
`deposited = available + ignored + spent + in flight + kept as cash + unbacked + orphaned + unexplained`.
*Orphaned* is money a settled buy neither spent nor returned — what the old engine lost track of. A repair returns
exactly that, and only for buys with no transaction that may still land; it writes credits back to the pots and touches
nothing on chain.

1. Back up first: `pnpm cli backup /path/diversify-before-repair.sqlite` (a consistent copy, safe while running).
2. Read the report and the dry run: `pnpm cli reconcile` (or `GET /api/diagnostics/reconciliation?onchain=true` and
   `/repair-plan`). For the incident's database it lists nine INTUx buys, 0.630202 USDT, and `unexplained: 0`.
3. Check the on-chain part: each wallet must hold at least what its pots claim (`wallets[].shortfall` = 0).
A buy whose swap was given up as *expired* is listed as uncertain, not orphaned, and never returned automatically: a
Solana node without the transaction history answers a landed signature with nothing, so "expired" from the RPC is not a
proof. Check its hash on an explorer; if it never landed, add the buy to `expiredVerified` in the repair request.

4. Only then, as the owner: `pnpm cli reconcile-repair <ids from the dry run…> "RETURN TO POT"` (or the owner-session
   `POST /api/diagnostics/reconciliation/repair`). Repeating it changes nothing.

The repair was **not** run against any real database here.

## Rollout

1. Merge through a PR; CI runs Biome, typecheck, all server/MCP/web tests (coverage ratchet) and the image build.
2. Before deploying: `pnpm cli backup …`, then the emergency stop on (`pnpm cli kill`) so nothing is planned during the
   upgrade. Trading mode stays as it was.
3. Deploy. Migration v11 is additive (a column on `credits`, a new `asset_status` table) and runs at start.
4. Check `GET /api/diagnostics/providers` (xStocks healthy; Pyth disabled without a key), `/assets`, and the readiness of
   each strategy. Run the reconciliation (step 2 above) and decide on a repair.
5. Turn the emergency stop off. Re-enable *Tech Future 20* only after its readiness looks right; on weekends its stock legs
   wait for the session (premium limit, no current price), which is expected.

## Rollback

The previous image runs on the upgraded database: it ignores `credits.simulated` and `asset_status` (its migrations stop at
v10 and it does not lower `user_version`). Credits the new engine returned stay valid pot money for it. One exception: money of a
simulated deposit that a buy gave back is marked simulated by the new engine; the old one would read such a credit as
real money. Before rolling back, check `SELECT COUNT(*) FROM credits WHERE simulated = 1 AND batch_id IS NULL` and cancel
or spend those test pots first. To return to the
exact previous state instead, stop the engine and restore the backup from step 2 of the rollout — any deposits seen since
are picked up again by the scan (cursors are in the database).

## Limits that remain

- The premium check needs a current share price. Without a Pyth key, the only source is the issuer's API, which gives no
  quote time: outside the US session stock buys with a premium limit wait for the open (by design; a strategy without a
  premium limit is not affected). Chainlink equity feeds are not integrated (EVM-only, per-chain contracts).
- Pyth's `Equity.US.*` feeds publish during the regular session only; pre-market, post-market and overnight prices would
  need feeds this integration doesn't use.
- Account rent on Token-2022 is sized like the accounts this engine already opens for recipients (immutable-owner
  extension); a mint whose accounts need more extensions makes the swap's simulation fail, which waits for SOL instead.
- EVM RPC failover is still viem's own; the per-endpoint health is Solana's.
- The holiday calendar of the US session is maintained by hand (`engine/market-hours.ts`, through 2027).
- The panel shows each token's readiness on the strategy page; the reconciliation report and the repair are in the API,
  the CLI and MCP (read-only there), not yet in the panel.
