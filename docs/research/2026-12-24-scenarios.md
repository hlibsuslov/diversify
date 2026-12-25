# A basket over three chains with 6, 20 and 55 tokens: scenarios (2026-12-24)

Does the engine work with one basket over Solana, BNB Smart Chain and Ethereum, and with more than 50 tokens? The scenarios are tests:
`apps/server/test/scenarios/`. Nothing in `src` was changed, nothing was signed or sent, no outside service was asked.

**Short answer.** The engine's money logic holds at 55 and 60 tokens over three lanes: 1,080 single deposits and 216 thirty-day
runs kept every invariant to the base unit. The limit of 20 is a validation limit (API, panel, MCP), not an engine limit. What breaks
or disappoints is at the edges: five findings below, none of which loses money. What a wide basket really costs is transactions and
time (a transaction per token per deposit), not fees.

Status of every figure: **measured on the simulator** unless marked *estimated*. The simulator's own inputs are the repository's
documents, named below. No figure here is a measurement of a real chain.

## 1. How it was run

`world.ts` boots the real application (planner, scheduler, executor, lane funder, allocator, netting, books, API) on a temporary
database with three stubbed chains and a simulated clock.

| part | real or stubbed |
|---|---|
| deposit split, credits, owed money, netting, pots, schedules, "auto", fee limits, asset holds, reconcile | real code |
| money | real money to the engine (test money pays no fees and skips the size rules: `scheduler.ts:1153-1160`), bought on paper (`executor.paperFill`) |
| lane funder | real, run with trading "live" for its tick only (on paper it refuses to move real money) |
| Relay quote | stub priced by the fitted route model `packages/shared/src/lane-routes.ts:31-62` (cost = fixed + bps); `verifyRelayQuote` is mocked for these quotes only |
| a transfer after it is approved | the world walks `BRIDGE_TRANSITIONS` to `DELIVERED` after the route's time (+150 s for an Ethereum source) and credits the quoted output once. The stepper itself (signing, refunds, restarts) is not run here: `test/lanes/bridge-lane.test.ts` covers it |
| swap quote | stub: every token costs $10, impact 5 bps, any size fills. No venue minimum, no fixed route cost, no rate limit |
| network fees | Solana swap $0.000864, send $0.000288 (`docs/FEES.md`); BNB Smart Chain swap $0.006085 (ADR 0016), send $0.001978; Ethereum swap $0.0288, approval $0.0072, send $0.00936 (`docs/design/evm-small-buys.md`: 0.1 gwei, ETH $1,440) |
| strategy | defaults: fee limit 2% per buy, tokens per buy "auto", bridge fee limit 0.5%, lanes approved once (ADR 0005) |

Baskets: of every ten tokens five are on Solana, three on BNB Smart Chain, two on Ethereum (55 tokens: 27 / 17 / 11). Weights equal,
or skewed as 1/rank (55 tokens: the first has 22%, the last 0.4%). A basket of 55 or 60 is saved through the API with three tokens and
then written with `store.saveBasket`, below the validation.

Invariants checked after every deposit (`checkInvariants`, `world.ts`):

1. every deposit is credited in full, once; deposited = open credits + bought + buys under way + kept cash + what moves cost + in
   transit, to the base unit (18-decimal units for BNB Smart Chain's coins); a transfer consumed exactly its amount and is credited once;
2. the buys of a batch take no more than the credits it consumed (no credit spent twice);
3. no buy pays more than the strategy's fee limit;
4. every pot and every owed amount has a wait code or a reason;
5. `reconcile` balances.

Limits of the simulator, which bound every conclusion: no venue minimum (Ondo on Solana takes no order under $1, ADR 0012 and 0013, so a
real basket of stocks buys far fewer tokens from a small deposit than these tables show); no price impact that grows with size; no
rate limits (Jupiter, RPC), no token-account rent on Solana; time is counted in engine passes, not seconds; the bridge stepper is
replaced.

Run: `cd apps/server && pnpm exec vitest run test/scenarios` (about 30 s). `SCENARIOS=full` adds the whole matrix (1,080 cells, about
5 minutes) and 216 thirty-day strategies (about 30 minutes); `SCENARIOS_OUT=<file>` writes every row as JSON.

## 2. One deposit

Columns: **buys** per chain; **moves**: transfers between lanes that arrived; **txs**: transactions a live engine would sign (one per
buy, one per move from Solana, an approval and a deposit per move from an EVM chain); **costs**: network fees of
the buys plus what the moves cost; **passes**: rounds of the engine's loops until nothing changed (one buy per wallet per pass, as in
production where `DIVERSIFY_PARALLEL_LEGS` is off: `config.ts:64`); **waits**: wait codes of what is left (`pot:` a lane's pot, `owed:` money
owed to another lane; `size` too small to buy or to move within the limit, `fee` over a fee limit, `pot` waits for the lane's threshold).

Per deposit, moves on, equal weights:

| lands on | deposit | basket | bought | tokens | buys Sol/BNB/Eth | moves | txs | costs | of deposit | passes | pot / owed | waits |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Solana USDC | $2 | 6 | $1.00 | 3/6 | 3/0/0 | 0 | 3 | $0.0026 | 0.13% | 5 | $0 / $1.00 | owed:pot, owed:size |
| Solana USDC | $2 | 20 | $1.00 | 10/20 | 10/0/0 | 0 | 10 | $0.0086 | 0.43% | 12 | $0 / $1.00 | owed:pot, owed:size |
| Solana USDC | $2 | 55 | $0.99 | 22/55 | 22/0/0 | 0 | 22 | $0.02 | 0.95% | 24 | $0 / $1.01 | owed:pot, owed:size |
| Solana USDC | $10 | 6 | $5.00 | 3/6 | 3/0/0 | 0 | 3 | $0.0026 | 0.03% | 5 | $0 / $5.00 | owed:pot, owed:size |
| Solana USDC | $10 | 20 | $5.00 | 10/20 | 10/0/0 | 0 | 10 | $0.0086 | 0.09% | 12 | $0 / $5.00 | owed:size x2 |
| Solana USDC | $10 | 55 | $4.93 | 27/55 | 27/0/0 | 0 | 27 | $0.02 | 0.23% | 29 | $0 / $5.07 | owed:size x2 |
| Solana USDC | $50 | 6 | $41.65 | 5/6 | 3/2/0 | 1 | 6 | $0.04 | 0.08% | 5 | $0 / $8.33 | owed:size |
| Solana USDC | $50 | 20 | $39.98 | 16/20 | 10/6/0 | 1 | 17 | $0.07 | 0.14% | 12 | $0 / $10.00 | owed:size |
| Solana USDC | $50 | 55 | $40.02 | 44/55 | 27/17/0 | 1 | 45 | $0.15 | 0.30% | 29 | $0 / $9.96 | owed:size |
| Solana USDC | $100 | 6 | $99.91 | 6/6 | 3/2/1 | 2 | 8 | $0.13 | 0.13% | 5 | $0 / $0 | - |
| Solana USDC | $100 | 20 | $99.91 | 20/20 | 10/6/4 | 2 | 22 | $0.25 | 0.25% | 12 | $0 / $0 | - |
| Solana USDC | $100 | 55 | $99.91 | 55/55 | 27/17/11 | 2 | 57 | $0.53 | 0.53% | 29 | $0 / $0 | - |
| Solana USDC | $1000 | 6 | $999.85 | 6/6 | 3/2/1 | 2 | 8 | $0.20 | 0.02% | 5 | $0 / $0 | - |
| Solana USDC | $1000 | 20 | $999.86 | 20/20 | 10/6/4 | 2 | 22 | $0.30 | 0.03% | 12 | $0 / $0 | - |
| Solana USDC | $1000 | 55 | $999.85 | 55/55 | 27/17/11 | 2 | 57 | $0.59 | 0.06% | 29 | $0 / $0 | - |
| BNB USDT | $2 | 6 | $0.67 | 2/6 | 0/2/0 | 0 | 2 | $0.01 | 0.61% | 4 | $0 / $1.33 | owed:pot, owed:size |
| BNB USDT | $2 | 20 | $0.60 | 1/20 | 0/1/0 | 0 | 1 | $0.0061 | 0.30% | 3 | $0 / $1.40 | owed:pot, owed:size |
| BNB USDT | $2 | 55 | $0.62 | 2/55 | 0/2/0 | 0 | 2 | $0.01 | 0.61% | 4 | $0 / $1.38 | owed:pot, owed:size |
| BNB USDT | $10 | 6 | $3.33 | 2/6 | 0/2/0 | 0 | 2 | $0.01 | 0.12% | 4 | $0 / $6.67 | owed:pot, owed:size |
| BNB USDT | $10 | 20 | $3.00 | 6/20 | 0/6/0 | 0 | 6 | $0.04 | 0.37% | 8 | $0 / $7.00 | owed:size x2 |
| BNB USDT | $10 | 55 | $3.08 | 10/55 | 0/10/0 | 0 | 10 | $0.06 | 0.61% | 12 | $0 / $6.92 | owed:size x2 |
| BNB USDT | $50 | 6 | $41.62 | 5/6 | 3/2/0 | 1 | 7 | $0.07 | 0.13% | 6 | $0 / $8.33 | owed:size |
| BNB USDT | $50 | 20 | $39.95 | 16/20 | 10/6/0 | 1 | 18 | $0.10 | 0.19% | 13 | $0 / $10.00 | owed:size |
| BNB USDT | $50 | 55 | $40.00 | 44/55 | 27/17/0 | 1 | 46 | $0.18 | 0.36% | 30 | $0 / $9.96 | owed:size |
| BNB USDT | $100 | 6 | $99.85 | 6/6 | 3/2/1 | 2 | 10 | $0.20 | 0.20% | 6 | $0 / $0 | - |
| BNB USDT | $100 | 20 | $99.85 | 20/20 | 10/6/4 | 2 | 24 | $0.32 | 0.32% | 13 | $0 / $0 | - |
| BNB USDT | $100 | 55 | $99.85 | 55/55 | 27/17/11 | 2 | 59 | $0.60 | 0.60% | 30 | $0 / $0 | - |
| BNB USDT | $1000 | 6 | $999.16 | 6/6 | 3/2/1 | 2 | 10 | $0.89 | 0.09% | 6 | $0 / $0 | - |
| BNB USDT | $1000 | 20 | $999.13 | 20/20 | 10/6/4 | 2 | 24 | $1.04 | 0.10% | 13 | $0 / $0 | - |
| BNB USDT | $1000 | 55 | $999.13 | 55/55 | 27/17/11 | 2 | 59 | $1.31 | 0.13% | 30 | $0 / $0 | - |
| Ethereum USDC | $2 | 6 | $0 | 0/6 | 0/0/0 | 0 | 0 | $0 | 0.00% | 2 | $0.33 / $1.67 | owed:size x2, pot:size |
| Ethereum USDC | $2 | 20 | $0 | 0/20 | 0/0/0 | 0 | 0 | $0 | 0.00% | 2 | $0.40 / $1.60 | owed:size x2, pot:size |
| Ethereum USDC | $2 | 55 | $0 | 0/55 | 0/0/0 | 0 | 0 | $0 | 0.00% | 2 | $0.40 / $1.60 | owed:size x2, pot:size |
| Ethereum USDC | $10 | 6 | $0 | 0/6 | 0/0/0 | 0 | 0 | $0 | 0.00% | 2 | $1.67 / $8.33 | owed:size x2, pot:size |
| Ethereum USDC | $10 | 20 | $2.00 | 1/20 | 0/0/1 | 0 | 1 | $0.03 | 0.29% | 3 | $0 / $8.00 | owed:size x2 |
| Ethereum USDC | $10 | 55 | $1.99 | 1/55 | 0/0/1 | 0 | 1 | $0.03 | 0.29% | 3 | $0 / $8.01 | owed:size x2 |
| Ethereum USDC | $50 | 6 | $49.90 | 6/6 | 3/2/1 | 2 | 10 | $0.17 | 0.35% | 8 | $0 / $0 | - |
| Ethereum USDC | $50 | 20 | $34.95 | 14/20 | 10/0/4 | 1 | 16 | $0.19 | 0.38% | 18 | $0 / $15.00 | owed:fee |
| Ethereum USDC | $50 | 55 | $34.57 | 32/55 | 27/0/5 | 1 | 34 | $0.23 | 0.46% | 36 | $0 / $15.38 | owed:fee |
| Ethereum USDC | $100 | 6 | $99.90 | 6/6 | 3/2/1 | 2 | 10 | $0.18 | 0.18% | 8 | $0 / $0 | - |
| Ethereum USDC | $100 | 20 | $99.90 | 20/20 | 10/6/4 | 2 | 24 | $0.29 | 0.29% | 18 | $0 / $0 | - |
| Ethereum USDC | $100 | 55 | $99.90 | 55/55 | 27/17/11 | 2 | 59 | $0.58 | 0.58% | 42 | $0 / $0 | - |
| Ethereum USDC | $1000 | 6 | $999.87 | 6/6 | 3/2/1 | 2 | 10 | $0.21 | 0.02% | 8 | $0 / $0 | - |
| Ethereum USDC | $1000 | 20 | $999.87 | 20/20 | 10/6/4 | 2 | 24 | $0.32 | 0.03% | 18 | $0 / $0 | - |
| Ethereum USDC | $1000 | 55 | $999.87 | 55/55 | 27/17/11 | 2 | 59 | $0.60 | 0.06% | 42 | $0 / $0 | - |

The other dimensions, around $100:

| what differs | lands on | deposit | basket | bought | tokens | buys Sol/BNB/Eth | moves | txs | costs | of deposit | passes | pot / owed | waits |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| the other coin | Solana USDT | $100 | 20 | $99.88 | 20/20 | 10/6/4 | 2 | 22 | $0.28 | 0.28% | 12 | $0 / $0 | - |
| the other coin | BNB USDC | $100 | 20 | $99.88 | 20/20 | 10/6/4 | 2 | 24 | $0.28 | 0.28% | 13 | $0 / $0 | - |
| the other coin | Ethereum USDT | $100 | 20 | $99.86 | 20/20 | 10/6/4 | 2 | 24 | $0.33 | 0.33% | 18 | $0 / $0 | - |
| skewed weights | BNB USDT | $100 | 6 | $86.31 | 5/6 | 3/2/0 | 1 | 7 | $0.11 | 0.11% | 6 | $0 / $13.60 | owed:size |
| skewed weights | BNB USDT | $100 | 20 | $99.84 | 19/20 | 10/6/3 | 2 | 23 | $0.29 | 0.29% | 13 | $0 / $0 | - |
| skewed weights | BNB USDT | $100 | 55 | $99.84 | 47/55 | 27/17/3 | 2 | 51 | $0.37 | 0.37% | 30 | $0 / $0 | - |
| moves off | Solana USDC | $100 | 20 | $100.00 | 10/20 | 10/0/0 | 0 | 10 | $0.0086 | 0.01% | 12 | $0 / $0 | - |
| moves off | BNB USDT | $100 | 20 | $100.00 | 6/20 | 0/6/0 | 0 | 6 | $0.04 | 0.04% | 8 | $0 / $0 | - |
| moves off | Ethereum USDC | $100 | 20 | $100.00 | 4/20 | 0/0/4 | 0 | 4 | $0.12 | 0.12% | 6 | $0 / $0 | - |
| interval | BNB USDT | $10 | 20 | $3.00 | 6/20 | 0/6/0 | 0 | 6 | $0.04 | 0.37% | 12 | $0 / $7.00 | owed:size x2 |
| interval | BNB USDT | $100 | 20 | $99.85 | 20/20 | 10/6/4 | 2 | 24 | $0.32 | 0.32% | 18 | $0 / $0 | - |
| threshold | BNB USDT | $10 | 20 | $0 | 0/20 | 0/0/0 | 0 | 0 | $0 | 0.00% | 2 | $3.00 / $7.00 | owed:pot x2, pot:size |
| threshold | BNB USDT | $100 | 20 | $79.92 | 16/20 | 10/6/0 | 1 | 18 | $0.13 | 0.13% | 13 | $0 / $20.00 | owed:pot |

What the tables say:

- **$100 buys every token of 55** from any chain: 57 to 59 transactions, 0.5 to 0.6% in costs. **$1,000**: 0.06 to 0.13%.
- **$50** buys Solana's and BNB Smart Chain's tokens; Ethereum's share ($10) is under the smallest transfer worth its fee (about $12.8
  from Solana, $14.2 from BNB Smart Chain at the 0.5% limit) and waits, with the figure shown.
- **$2 and $10** buy the landing chain's tokens only. On Solana that is nearly every one of them (22 of 27 from $2, each $0.045; all 27
  from $10). On BNB Smart Chain the 2% limit allows $0.30 a buy: one or two tokens from $2, up to 10 from $10. On Ethereum ($1.44 a
  buy): nothing from $2, at most one token from $10.
- **The basket's size changes the count of transactions, not the outcome**: 6, 20 and 55 tokens from $100 cost 0.13 to 0.20%, 0.25 to
  0.32% and 0.53 to 0.60%.
- **Skewed weights**: from $100 the eight lightest Ethereum tokens of 55 are under Ethereum's smallest buy ($1.44); "auto" gives their
  money to the heavier ones (ADR 0016), so nothing waits and the drift is 3.4 points.
- **Moves off** (ADR 0011): the whole deposit buys the landing chain's tokens.
- **Interval**: the same buys as per deposit, a day later; the funder moves in the half hour before the buy.
- **Threshold $25**: the threshold is each lane's own. $100 over 20 tokens leaves Ethereum's $20 owed "until the lane's pot reaches
  $25"; $10 buys nothing.

The whole matrix (3 chains x USDT, USDC x 5 deposits x 3 baskets x 2 weightings x moves on, off x 3 modes; 1080 cells, no
invariant broken in any):

| mode | moves | deposit | cells | bought, mean | cells that bought nothing | cells that bought every token | costs of deposit, mean / max | transfers, mean |
|---|---|---|---|---|---|---|---|---|
| interval | on | $2 | 36 | 28% | 12 | 0 | 0.26% / 0.95% | 0.0 |
| interval | on | $10 | 36 | 36% | 8 | 0 | 0.20% / 0.64% | 0.1 |
| interval | on | $50 | 36 | 79% | 0 | 1 | 0.23% / 0.48% | 1.0 |
| interval | on | $100 | 36 | 100% | 0 | 23 | 0.30% / 0.61% | 2.0 |
| interval | on | $1000 | 36 | 100% | 0 | 36 | 0.07% / 0.13% | 2.0 |
| interval | off | $2 | 36 | 100% | 0 | 0 | 0.97% / 1.83% | 0.0 |
| interval | off | $10 | 36 | 100% | 0 | 0 | 0.42% / 1.44% | 0.0 |
| interval | off | $50 | 36 | 100% | 0 | 0 | 0.13% / 0.63% | 0.0 |
| interval | off | $100 | 36 | 100% | 0 | 0 | 0.07% / 0.32% | 0.0 |
| interval | off | $1000 | 36 | 100% | 0 | 0 | 0.01% / 0.03% | 0.0 |
| per_deposit | on | $2 | 36 | 28% | 12 | 0 | 0.26% / 0.95% | 0.0 |
| per_deposit | on | $10 | 36 | 36% | 8 | 0 | 0.20% / 0.64% | 0.1 |
| per_deposit | on | $50 | 36 | 79% | 0 | 1 | 0.23% / 0.48% | 1.0 |
| per_deposit | on | $100 | 36 | 100% | 0 | 23 | 0.30% / 0.61% | 2.0 |
| per_deposit | on | $1000 | 36 | 100% | 0 | 36 | 0.07% / 0.13% | 2.0 |
| per_deposit | off | $2 | 36 | 100% | 0 | 0 | 0.97% / 1.83% | 0.0 |
| per_deposit | off | $10 | 36 | 100% | 0 | 0 | 0.42% / 1.44% | 0.0 |
| per_deposit | off | $50 | 36 | 100% | 0 | 0 | 0.13% / 0.63% | 0.0 |
| per_deposit | off | $100 | 36 | 100% | 0 | 0 | 0.07% / 0.32% | 0.0 |
| per_deposit | off | $1000 | 36 | 100% | 0 | 0 | 0.01% / 0.03% | 0.0 |
| threshold | on | $2 | 36 | 0% | 36 | 0 | 0.00% / 0.00% | 0.0 |
| threshold | on | $10 | 36 | 0% | 36 | 0 | 0.00% / 0.00% | 0.0 |
| threshold | on | $50 | 36 | 33% | 14 | 0 | 0.08% / 0.19% | 0.6 |
| threshold | on | $100 | 36 | 82% | 0 | 0 | 0.15% / 0.30% | 1.3 |
| threshold | on | $1000 | 36 | 100% | 0 | 36 | 0.07% / 0.13% | 2.0 |
| threshold | off | $2 | 36 | 0% | 36 | 0 | 0.00% / 0.00% | 0.0 |
| threshold | off | $10 | 36 | 0% | 36 | 0 | 0.00% / 0.00% | 0.0 |
| threshold | off | $50 | 36 | 100% | 0 | 0 | 0.13% / 0.63% | 0.0 |
| threshold | off | $100 | 36 | 100% | 0 | 0 | 0.07% / 0.32% | 0.0 |
| threshold | off | $1000 | 36 | 100% | 0 | 0 | 0.01% / 0.03% | 0.0 |

## 3. The same deposit for 30 days

Does what waits get bought, and do the weights converge? Per deposit, equal weights, moves on (drift: the largest distance of a
token's share of what was bought from its weight):

| lands on | a day | basket | bought of deposits | tokens | buys Sol/BNB/Eth | moves | txs | txs a day | costs of deposits | owed at the end | drift pp after 1 / 3 / 10 / 20 / 30 days |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Solana USDC | $2 | 6 | 81.0% | 5/6 | 90/8/0 | 4 | 102 | 3.4 | 0.36% | $11.33 | 16.7 / 16.7 / 16.7 / 16.7 / 16.7 |
| BNB USDT | $2 | 6 | 83.1% | 5/6 | 15/60/0 | 5 | 85 | 2.8 | 0.87% | $10.00 | 33.3 / 33.3 / 16.7 / 16.7 / 16.7 |
| Ethereum USDC | $2 | 6 | 72.6% | 6/6 | 3/2/5 | 2 | 14 | 0.5 | 0.48% | $16.34 | 16.7 / 16.7 / 83.3 / 16.7 / 6.3 |
| Solana USDC | $2 | 20 | 93.1% | 20/20 | 300/18/4 | 4 | 326 | 10.9 | 1.02% | $4.00 | 5.0 / 5.0 / 5.0 / 5.0 / 0.7 |
| BNB USDT | $2 | 20 | 79.8% | 16/20 | 50/30/0 | 5 | 90 | 3.0 | 0.62% | $12.00 | 95.0 / 28.3 / 5.0 / 5.0 / 5.0 |
| Ethereum USDC | $2 | 20 | 76.2% | 20/20 | 10/6/6 | 2 | 26 | 0.9 | 0.58% | $14.20 | 5.0 / 5.0 / 45.0 / 5.0 / 3.8 |
| Solana USDC | $2 | 55 | 93.0% | 50/55 | 415/41/6 | 4 | 466 | 15.5 | 1.51% | $4.09 | 3.9 / 2.3 / 1.8 / 1.8 / 1.8 |
| BNB USDT | $2 | 55 | 79.9% | 44/55 | 135/58/0 | 5 | 203 | 6.8 | 1.02% | $11.95 | 48.4 / 14.9 / 3.3 / 1.8 / 1.8 |
| Ethereum USDC | $2 | 55 | 75.4% | 50/55 | 27/17/6 | 2 | 54 | 1.8 | 0.72% | $14.67 | 2.3 / 2.3 / 48.2 / 6.3 / 2.6 |
| Solana USDC | $10 | 6 | 98.7% | 6/6 | 90/30/4 | 19 | 143 | 4.8 | 0.32% | $3.33 | 16.7 / 16.7 / 4.4 / 4.4 / 1.0 |
| BNB USDT | $10 | 6 | 98.1% | 6/6 | 45/60/3 | 18 | 144 | 4.8 | 0.40% | $5.00 | 33.3 / 16.7 / 1.4 / 1.4 / 1.4 |
| Ethereum USDC | $10 | 6 | 96.5% | 6/6 | 21/12/15 | 13 | 74 | 2.5 | 0.46% | $10.00 | 16.7 / 83.3 / 1.9 / 0.0 / 0.6 |
| Solana USDC | $10 | 20 | 99.8% | 20/20 | 300/90/20 | 20 | 430 | 14.3 | 0.67% | $0 | 5.0 / 5.0 / 1.7 / 0.4 / 0.0 |
| BNB USDT | $10 | 20 | 95.8% | 20/20 | 150/180/12 | 18 | 378 | 12.6 | 0.77% | $12.00 | 11.7 / 5.0 / 0.8 / 0.8 / 0.8 |
| Ethereum USDC | $10 | 20 | 96.5% | 20/20 | 70/30/30 | 12 | 154 | 5.1 | 0.63% | $10.00 | 95.0 / 28.3 / 2.7 / 0.4 / 0.5 |
| Solana USDC | $10 | 55 | 99.8% | 55/55 | 810/255/28 | 20 | 1113 | 37.1 | 1.23% | $0 | 2.6 / 1.8 / 1.8 / 0.6 / 0.2 |
| BNB USDT | $10 | 55 | 95.8% | 55/55 | 405/257/19 | 18 | 717 | 23.9 | 1.06% | $11.95 | 8.3 / 1.8 / 1.8 / 0.9 / 0.4 |
| Ethereum USDC | $10 | 55 | 96.5% | 55/55 | 189/85/30 | 12 | 328 | 10.9 | 0.77% | $9.86 | 98.2 / 31.5 / 1.8 / 0.8 / 0.4 |
| Solana USDC | $50 | 6 | 99.9% | 6/6 | 90/60/15 | 45 | 210 | 7.0 | 0.17% | $0 | 16.7 / 4.9 / 0.0 / 0.0 / 0.0 |
| BNB USDT | $50 | 6 | 99.8% | 6/6 | 90/60/15 | 45 | 255 | 8.5 | 0.24% | $0 | 16.7 / 4.9 / 0.0 / 0.0 / 0.0 |
| Ethereum USDC | $50 | 6 | 99.8% | 6/6 | 90/60/30 | 60 | 300 | 10.0 | 0.35% | $0 | 0.0 / 0.0 / 0.0 / 0.0 / 0.0 |
| Solana USDC | $50 | 20 | 99.9% | 20/20 | 300/180/60 | 45 | 585 | 19.5 | 0.31% | $0 | 5.0 / 1.4 / 0.0 / 0.0 / 0.0 |
| BNB USDT | $50 | 20 | 99.8% | 20/20 | 300/180/60 | 45 | 630 | 21.0 | 0.39% | $0 | 5.0 / 1.4 / 0.0 / 0.0 / 0.0 |
| Ethereum USDC | $50 | 20 | 99.9% | 20/20 | 300/90/120 | 45 | 600 | 20.0 | 0.48% | $0 | 5.0 / 1.3 / 0.0 / 0.0 / 0.0 |
| Solana USDC | $50 | 55 | 99.9% | 55/55 | 810/510/165 | 45 | 1530 | 51.0 | 0.68% | $0 | 1.8 / 0.5 / 0.1 / 0.1 / 0.1 |
| BNB USDT | $50 | 55 | 99.8% | 55/55 | 810/510/165 | 45 | 1575 | 52.5 | 0.75% | $0 | 1.8 / 0.5 / 0.1 / 0.1 / 0.1 |
| Ethereum USDC | $50 | 55 | 99.9% | 55/55 | 810/255/129 | 45 | 1284 | 42.8 | 0.59% | $0 | 4.0 / 4.0 / 0.2 / 0.1 / 0.1 |
| Solana USDC | $100 | 6 | 99.9% | 6/6 | 90/60/30 | 60 | 240 | 8.0 | 0.13% | $0 | 0.0 / 0.0 / 0.0 / 0.0 / 0.0 |
| BNB USDT | $100 | 6 | 99.8% | 6/6 | 90/60/30 | 60 | 300 | 10.0 | 0.20% | $0 | 0.0 / 0.0 / 0.0 / 0.0 / 0.0 |
| Ethereum USDC | $100 | 6 | 99.9% | 6/6 | 90/60/30 | 60 | 300 | 10.0 | 0.18% | $0 | 0.0 / 0.0 / 0.0 / 0.0 / 0.0 |
| Solana USDC | $100 | 20 | 99.9% | 20/20 | 300/180/120 | 60 | 660 | 22.0 | 0.25% | $0 | 0.0 / 0.0 / 0.0 / 0.0 / 0.0 |
| BNB USDT | $100 | 20 | 99.8% | 20/20 | 300/180/120 | 60 | 720 | 24.0 | 0.32% | $0 | 0.0 / 0.0 / 0.0 / 0.0 / 0.0 |
| Ethereum USDC | $100 | 20 | 99.9% | 20/20 | 300/180/120 | 60 | 720 | 24.0 | 0.29% | $0 | 0.0 / 0.0 / 0.0 / 0.0 / 0.0 |
| Solana USDC | $100 | 55 | 99.9% | 55/55 | 810/510/330 | 60 | 1710 | 57.0 | 0.53% | $0 | 0.1 / 0.1 / 0.1 / 0.1 / 0.1 |
| BNB USDT | $100 | 55 | 99.8% | 55/55 | 810/510/330 | 60 | 1770 | 59.0 | 0.60% | $0 | 0.1 / 0.1 / 0.1 / 0.1 / 0.1 |
| Ethereum USDC | $100 | 55 | 99.9% | 55/55 | 810/510/330 | 60 | 1770 | 59.0 | 0.58% | $0 | 0.1 / 0.1 / 0.1 / 0.1 / 0.1 |

All 216 strategies (3 landings x $2, $10, $50, $100 x 6, 20, 55 tokens x equal, skewed x 3 modes):

| mode | a day | strategies | bought of deposits, mean / min | hold every token after 30 days | drift pp after 30 days, median / max | costs of deposits, mean / max | txs a day, mean / max |
|---|---|---|---|---|---|---|---|
| interval | $2 | 18 | 83% / 73% | 4 | 6.3 / 16.7 | 0.70% / 1.51% | 4.6 / 15.5 |
| interval | $10 | 18 | 98% / 96% | 15 | 0.6 / 3.3 | 0.64% / 1.23% | 12.3 / 37.1 |
| interval | $50 | 18 | 100% / 100% | 18 | 0.0 / 0.2 | 0.40% / 0.75% | 24.7 / 52.5 |
| interval | $100 | 18 | 100% / 100% | 18 | 0.0 / 0.1 | 0.31% / 0.60% | 29.1 / 59.0 |
| per_deposit | $2 | 18 | 83% / 73% | 4 | 6.3 / 16.7 | 0.70% / 1.51% | 4.6 / 15.5 |
| per_deposit | $10 | 18 | 98% / 96% | 15 | 0.6 / 3.3 | 0.64% / 1.23% | 12.3 / 37.1 |
| per_deposit | $50 | 18 | 100% / 100% | 18 | 0.0 / 0.2 | 0.40% / 0.75% | 24.7 / 52.5 |
| per_deposit | $100 | 18 | 100% / 100% | 18 | 0.0 / 0.1 | 0.31% / 0.60% | 29.1 / 59.0 |
| threshold | $2 | 18 | 31% / 0% | 0 | 19.5 / 29.8 | 0.08% / 0.15% | 0.4 / 1.0 |
| threshold | $10 | 18 | 92% / 80% | 15 | 1.0 / 6.3 | 0.29% / 0.53% | 3.9 / 8.1 |
| threshold | $50 | 18 | 100% / 99% | 18 | 0.1 / 1.0 | 0.29% / 0.48% | 18.0 / 40.6 |
| threshold | $100 | 18 | 100% / 100% | 18 | 0.0 / 0.1 | 0.24% / 0.42% | 26.8 / 53.5 |

- **Weights converge** wherever the lane shares reach the smallest transfer: under one point by day 10 to 20 for $10 a day and more.
- **$2 a day**: Ethereum's lane is reached once in the month or not at all (its fifth or sixth of the deposits has to reach $12.8
  from Solana), and a threshold of $25 a lane is reached by Solana's lane alone. Everything that waits names its figure.
- **What a wide basket costs is its buys on the EVM chains.** The moves cost 0.1 to 0.3% of the deposits whatever the basket. The
  buys' network fees grow with the count of tokens: $10 a day from Solana, 0.13% with 6 tokens and 1.02% with 55 (810 Solana buys
  $0.70, 255 on BNB Smart Chain $1.55, 28 on Ethereum $0.81); $50 a day, 0.06% and 0.57%. 37 transactions a day at $10, 51 at $50.
- **Threshold strategies** make a third of the transactions at $10 a day (3.9 a day against 12.3) and pay half the costs; from $50
  a day the threshold is passed by every deposit and changes little. At $2 a day only Solana's lane ever reaches $25.

## 4. Failures over three lanes

What exists already is not repeated. `failures.test.ts` adds what the rest of the strategy does meanwhile.

| scenario | already covered | added here, and what happens |
|---|---|---|
| one chain down | one lane's failure pauses that lane alone (`scheduler-lanes.test.ts:488, 519`, two lanes) | as destination: the other two buy; **its share is still moved to it** (the funder asks only the source chain) and waits there with the chain named; bought when it is back. As the landing chain: nothing bought or moved, no quote asked, three reasons; all goes on when it is back |
| Relay refuses, fails, refunds | refund, failure without refund, short fill, expiry, bent quote (`bridge-lane.test.ts:176-520`) | not answering for an hour: landing lane buys, $70 stays owed, asked 4 to 8 times (pause grows from ten minutes), moves when it answers. Eight times its price: nothing moves over the limit, one quote per lane per ten minutes |
| price jump | quote over the limit right before the signature (`bridge-lane.test.ts:413`) | on buys: finding 3 |
| restart in the middle of two transfers | an arrival credited once whatever steps it twice, never signed again (`bridge-lane.test.ts:156, 505`), netting atomic (`netting.test.ts:140`) | the application is closed and booted on the same database with two transfers approved: neither is started again, no new quote, both credited once, all 20 tokens bought |
| a deposit during a transfer | deposits on the wallet and coin a fill may land on are held (`bridge-lane.test.ts:718-815`) | two more deposits start transfers of their own; opposite debts in different coins both move (by design: only the same coin is netted, `lane-netting.ts:13-15`) |
| a lane removed with money in transit | what is owed to it is freed; a transfer under way is left alone (`funder.test.ts:481, 531`) | it arrives, once, and then sits there: finding 2 |
| kill switch | held deposits, nothing signed, orders that expire under the stop (`bridge-lane.test.ts:549-716`) | with two transfers approved and buys under way: no buy, no new transfer, the money stays counted in transit; all completes when the stop is off. Under the stop the strategy's state gives no reason for its pots (the stop is shown elsewhere) |

## 5. Found

Each is pinned in `apps/server/test/scenarios/bugs.test.ts`: a test of today's behaviour, and the right behaviour as `it.fails`.
The invariants hold in all of them.

1. **A threshold strategy pays for a move that then can't buy.** $50 in USDT on BNB Smart Chain, six equal tokens, threshold $25:
   Solana's share is exactly $25.00, the funder moves it "to reach the lane's threshold", $24.96 arrives and waits below $25 (`pot:size`).
   One transfer paid (about $0.04), nothing bought until the next deposit. The funder's "would it buy" (ADR 0016) counts the amount before
   the move's cost. **Fixed** (2026-12-25): the threshold is read with what would arrive, the owed sum less the most a move may cost;
   the $25.00 stays owed (`pot`, $24.88 of $25) and moves with the next deposit.
2. **Money that arrives on a chain the basket has left stays there.** A basket edit that takes Ethereum out frees what is owed to
   Ethereum (`docs/CHAIN_LANES.md`, "A chain that leaves the basket") but a transfer already under way still lands: $49.92 on Ethereum,
   reason "The active basket has no tokens on Ethereum", owed to nobody, still there a day and a deposit later. Only a withdrawal by
   the owner gets it out. *Since 2026-12-25 the lane says so.* By ADR 0011's rule (money on a chain where the basket has no token is that
   lane's free money) it stays there; a move back would be a second paid move. The reason names the sum, which is in that lane's
   pot and nowhere else.
3. **A price that was off for a moment keeps a lane from buying for days.** *Fixed 2026-12-25: the size is no longer a floor of the
   scheduler's; the token waits out its hold (15 minutes, doubling to two hours) and is asked again at any size.* Every Solana quote pays 5% under our prices once. On a buy
   under $25 with a shortfall under $1 this is read as the route's fixed cost (`buy-checks.ts:108-112`): "$8.34 or more would pass".
   That size is kept on the token until a buy confirms and is never asked again (`scheduler.ts:1539-1542` reads the hold without its
   `nextCheckAt`). With every token of the lane held, the second $100 deposit buys nothing on Solana either ($100 in the pot), and the
   state gives the wrong reason ("below the smallest buy ($0.043...)"). The third deposit buys. The size kept is the shortfall divided
   by the limit, so the wait is in deposits, whatever their size: 5% off against a 3% limit is 1.7 shares (the third deposit, since kept
   and new money are not added up), 20% off is 6.7 shares (*estimated*).
4. **The smallest transfer shown is not the one the funder moves, from Ethereum.** The state says "waits until $13.21"; at $14.99 the
   funder refuses: "the network fee is too close to the bridge fee limit". It needs room for twice the network fee before signing on
   Ethereum (`lane-gas.ts:38`, `lane-funder.ts:587`), which `minTransferUsd` (`packages/shared/src/lanes.ts:185`) doesn't count. With the
   stub's fees the real figure is about $16.6. In the month runs a share on Ethereum waits about a quarter longer than shown.
5. **A basket over 20 can be bought but not read.** *Closed 2026-12-25 with the limit of 60 (section 7).* `GET /api/baskets` answers 500 (response validation: `Basket` carries
   `BasketInput`'s `.max(20)`), while the strategy's state reads fine. Only reachable below the API today; it is the first thing the
   cap's change has to cover.

Not bugs, worth knowing:

- **A lane's share is moved to a chain that is down** (section 4). The money is safe and bought later; a destination health check before
  the quote would keep it where it could still be withdrawn or re-planned. **Built** (2026-12-25): nothing is started towards a chain
  the monitor's last look found down; section 4's row describes the behaviour before it.
- **USDT against USDC is never netted.** BNB Smart Chain's USDT and Solana's USDC owing each other $50 and $12 make two moves where one
  of $38 would do: about $0.05 lost per pair. **Built** (2026-12-25, ADR 0028): they cancel at face value while both hold their peg,
  and section 4's row describes the behaviour before it.
- **A move at the smallest size costs the whole limit.** That is what "smallest" means, and small daily deposits therefore pay about
  0.5% on whatever crosses. Waiting for twice the smallest transfer halves it.

## 6. Where 20 is assumed

| place | what | for 60 |
|---|---|---|
| `packages/shared/src/api.ts:651` | `BasketInput.items.max(20)`; also the response (`Basket`), the split preview (`:1005`), the setup file (`setup.ts:43`) and MCP's `create_basket` / `update_basket` (`apps/mcp/src/admin-tools.ts:210, 239`) through `BasketInput.shape.items` | one constant `MAX_BASKET_ITEMS = 60` |
| `packages/shared/src/api.ts:749` | `MaxAssetsPerBuy`: 1 to 20, "auto", "all" | 1 to `MAX_BASKET_ITEMS` |
| `packages/shared/src/basket-check.ts:63`, `:14` | a basket check takes 20 items and reads at most 10 unknown tokens from the chain (`MAX_CHECKED_READS`) | 60; keep 10 reads and say so, or raise with the RPC budget in mind |
| `apps/mcp/src/basket-tools.ts:72` | `check_basket`: 20 items | the constant |
| `apps/mcp/src/admin-tools.ts:67, 137` | tool texts "1-20" | from the constant; `docs/CLI.md:675, 686, 705, 740` are generated (`pnpm contracts:update`) |
| `apps/web/src/features/baskets/basket-dialog.tsx:111` | `MAX_ITEMS = 20` | import the constant; a 60-row editor needs a look at 360 px |
| `apps/web/src/features/strategies/strategy-draft.ts:348`, `:53` | tokens per buy over 20 refused | the constant |
| `apps/web/src/lib/i18n/en.ts:1047, 1795`, `uk.ts:1045, 1798` | "from 1 to 20" | interpolate the constant |
| `packages/shared/src/liquidity.ts:317` | a liquidity request: 40 tokens | 60, or the panel asks in two pages |
| `packages/shared/src/tradability.ts:124` | a tradability request: 50 tokens | 60 |

Not limits: the database (a basket is one JSON column, `db.ts:162-169`), the allocator (`allocator.ts`), the scheduler, the executor
(`dueExecutions(ACTIVE, 200)`, `executor.ts:393`: 60 buys and their forwards fit), Telegram (lists are cut at 12,
`telegram-format.ts:69-77`), Solana sweeps (`SWEEP_MAX = 6` per transaction, `driver.ts:237`: 27 forwards are five transactions).

Where cost grows with the count of tokens:

| what | growth | at 60 tokens |
|---|---|---|
| transactions per deposit | one per token bought ("auto" buys every token whose share passes the fee limit) | 62 from $200 (measured); every deposit again |
| swap quotes | one per buy, none per token per pass | 60 (measured, `bugs.test.ts`) |
| scheduler pass, strategy state, preview | linear, with `items.find` inside loops (quadratic, small) | 1 to 4 ms a pass, 7 to 14 ms an API call on the stubs (measured) |
| weights | whole basis points, the remainder to the first leg (`allocator.ts`, `splitBatch`) | 60 equal tokens: 166 bps each, the first 206; drift 0.1 to 0.2 points |
| time of a batch | one buy per wallet at a time; lanes run side by side | *estimated* from `docs/design/buy-speed.md` (simulated clock): 30 Solana buys at about 5 s = 2.5 min, 18 on BNB Smart Chain at 1.6 s = 0.5 min, 12 on Ethereum at 12 s = 2.4 min |
| Jupiter without a key | 5 swap builds per 10 s (`buy-speed.md`, "Jupiter's own limits") | 30 Solana buys: at least 50 s of builds; fits |
| liquidity measuring | `(quotes + 1) x sizes` requests per token (`liquidity-budget.ts:36-39`): 24 per stock at four sizes | *estimated*: 30 Solana stocks = 720 requests a round; at the keyless budget of 9 a minute about 80 minutes, and four rounds a day is 2,880 of the 4,000 a day |
| first buy of each token | `catalog.analyze` per token not yet analysed | once per token |
| Solana rent | a token account per token (`docs/FEES.md`, "Account deposits") | not simulated; refundable, 30 accounts |

## 7. Proposal: baskets of up to 60 tokens

Needs the owner's decision (a limit of the product; rules change by ADR). The engine needs no change.

*Done 2026-12-25 (the owner asked for baskets of 50 and more): points 1 to 5, and finding 3 of point 6. `MAX_BASKET_ITEMS` in
`packages/shared/src/api.ts` is the one figure; the liquidity and tradability requests take a whole basket. Finding 5 is closed by it.
Open: findings 1, 2 and 4, the editor's warning of point 6, and section 8.*

1. `packages/shared/src/api.ts`: `export const MAX_BASKET_ITEMS = 60`; use it in `BasketInput.items` and `MaxAssetsPerBuy`.
2. `packages/shared/src/basket-check.ts`, `liquidity.ts`, `tradability.ts`: take the constant (the last two at least 60).
3. `apps/mcp/src/basket-tools.ts`, `admin-tools.ts`: the constant in schemas and texts; `pnpm contracts:update` (seen outside: say so).
4. `apps/web`: `basket-dialog.tsx` (`MAX_ITEMS`), `strategy-draft.ts`, i18n texts; the editor and the strategy page looked at with 60
   rows at desktop width and 360 px; the liquidity panel asks for 60 profiles.
5. `apps/server/test/scenarios`: `world.ts` saves through the API again (drop the write below validation), finding 5's `it.fails`
   becomes a plain test, and a 60-token cell joins the default cut.
6. Before it: findings 1, 3 and 4 (they bite harder the smaller each token's share is), and a warning in the basket editor when a
   token's share of the usual deposit is under its chain's smallest buy (`readiness` has the figures).
7. Operations, not code: a Jupiter key and an own RPC endpoint for more than about 25 Solana tokens (Settings › Connections), since
   the measuring budget above is the first thing a wide basket exhausts.

### Checked at 60 tokens (2026-12-25)

Run, not read; each has its test. 30 tokens on Solana, 18 on BNB Smart Chain, 12 on Ethereum unless said otherwise.

| what | at 60 | where |
|---|---|---|
| saving and reading | saved at 60, refused at 61; `GET /api/baskets` 5 kB, a strategy 2 kB, readiness 36 kB in 23 ms, the split preview 12 kB in 61 ms (stubs) | `scenarios/bugs.test.ts` |
| one deposit of $200 | all 60 bought from any chain: 60 quotes, two transfers, costs under 0.5% | `scenarios/matrix.test.ts` |
| a scheduler pass | 9 ms with a fresh deposit, 1 ms idle, three lanes (stubs) | `scenarios/bugs.test.ts` (under 50 ms) |
| the panel | the list and the editor at 1440 px and 360 px: 60 rows, the total and Save stay in sight, nothing scrolls sideways; liquidity chips for all 60 (they stopped at 40) | `e2e/mock/basket-wide.spec.ts`, `basket-wide.mobile.spec.ts`, `?mock=baskets,wide` |
| a setup file | exported whole (under 10 kB with its strategy), plans to nothing, one changed weight is one step, 61 items are refused | `apps/mcp/test/cli-setup.test.ts` |
| Telegram | 60 buys of one deposit: the day's card is 3,790 characters and cuts itself at its limit ("… and N earlier"); every screen within 4,096, captions within 1,024 | `telegram/notifications.test.ts` |
| a reason for many tokens | **fixed**: `waitingReason` listed every token set aside with its whole reason (10 tokens 2.4 kB, 30 about 7 kB, shown on the strategy's card); now the first three and a count | `scheduler.ts` `firstReasons`, `scenarios/bugs.test.ts` |
| liquidity measuring (ADR 0007) | first measurement of the basket: 100 minutes without a Jupiter key, 50 with one (Solana's 900 requests set it; the EVM chains' 900 take 45). Four rounds a day of 30 thin Solana stocks are 3,600 of the keyless 4,000: it fits and leaves 400. A token about to be bought is measured next, after at most 4 minutes | `lanes/liquidity-watch.test.ts` |
| a basket in the editor only | a look queues 10 tokens at a time (ADR 0007), so a new basket of 60 is measured ten by ten while the editor is open; by design, slow | not changed |
| Jupiter without a key | 30 Solana buys wait about 53 s for the swap builds; the editor says so in one line from 20 Solana tokens | `basket-notes.tsx` |
| the editor's placements | **fixed 2026-12-25**: opening asked 60 (one per row; 90 with a deposit route, the rows off the basket's chain asking twice), and again for every new batch size; the server answers 120 a minute, so the third round got 429. A row now asks while it is in sight: 3 on opening, 4 for a new batch size at 1280×720. One weight typed was and is one request | `use-on-screen.ts`, `e2e/mock/basket-wide-asks.spec.ts`, `lanes/placement-api.test.ts` |
| MCP token names | **fixed 2026-12-25**: an answer named 25 tokens and left the rest as addresses; now up to 120 a call, 6 lookups at a time, cached | `apps/mcp/src/toolkit.ts`, `asset-resolver.test.ts` |

Not run: the MCP tools' texts (they list every item, uncapped: `list_baskets` is one line per basket with 60 entries; `get_strategy_readiness`
carries the 36 kB above), anything on a real chain.

## 8. Tokens per buy

*Built 2026-12-25 as ADR 0024. Measured on the engine: $10 a day into 55 tokens from Solana, 20 days, 744 transactions and 1.26% in costs
before, 607 and 0.69% after; the table below came out as 5 / 27 / 40 / 46 / 55 tokens for $2 to $1,000.*

"auto" already buys as many tokens as pass the fee limit, so the fee limit is never broken. What it doesn't weigh is that a buy of
$0.04 to $0.30 is a transaction, a quote, a rate-limit slot and, on a real route, a fixed cost the stub doesn't have. A sensible
default counts buys worth making: a buy whose network fee is at most a quarter of the limit (0.5% at the default 2%). With the fees of
section 1 that is $0.17 on Solana, $1.22 on BNB Smart Chain, $5.76 on Ethereum; for stocks on Solana the venue's $1 (ADR 0013) is
the larger floor. *Estimated* from section 3's rows for 55 tokens: the buys' fees fall from 1.02% to about 0.5% of the deposits at $10
a day (about 915 transactions a month for 1,113) and from 0.57% to about 0.24% at $50 a day.

Tokens per buy that rule gives, for a basket of 55 (27 / 17 / 11) with equal weights, per deposit (*estimated* by arithmetic from the
lane shares 49% / 31% / 20%; "today" is the measured count when the deposit lands on Solana):

| deposit | Solana (crypto / stocks at $1) | BNB Smart Chain | Ethereum | in all | today |
|---|---|---|---|---|---|
| $2 | 5 / 0 | 0 | 0 | 5 / 0 | 22 |
| $10 | 27 / 4 | 2 | 0 | 29 / 6 | 27 |
| $50 | 27 / 24 | 12 | 1 | 40 / 37 | 44 |
| $100 | 27 / 27 | 17 | 3 | 47 | 55 |
| $1,000 | 27 / 27 | 17 | 11 | 55 | 55 |

As a rule of thumb for the panel's hint: **one token per $1 on Solana, per $1.25 on BNB Smart Chain, per $6 on Ethereum of the
lane's share, at most the lane's tokens.** The tokens left out keep their weight and are caught up on (ADR 0016), so the weights
converge as in section 3, with fewer and larger buys. This changes what "auto" means and is the owner's decision (an ADR after 0016).

## 9. Not verified

- Anything on a real chain: fees, Relay's real quotes, the time of a batch, rate limits. The route model is the repository's fit, not
  re-measured here.
- The bridge stepper under these scenarios (replaced by the world); a kill switch or restart between a signature and its confirmation
  is covered only by the existing single-transfer tests.
- Venue minimums, fixed route costs and thin liquidity for 55 real tokens: the stub fills any size at 5 bps.
- The MCP tools' texts with 60 items: read, not run (the panel, the setup file and Telegram were run 2026-12-25, section 7).
- Calendar schedules, rotations of baskets, forwards to a destination, the stablecoin share, alternatives: not in the matrix.
- The times of section 6 and the tokens per buy of section 8 are arithmetic, not runs.
