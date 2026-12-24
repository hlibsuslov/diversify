# ADR 0020: One API key can be held to its own strategies, its own daily limits and an end

- Status: accepted
- Date: 2026-12-24
- Extends: ADR 0009 (scopes and the limits all keys share stay in force)
- Scope: `packages/shared/src/key-bounds.ts`, `apps/server/src/engine/key-bounds.ts`, `key-buys.ts`, `key-sends.ts`, `wallet-pool.ts`,
  `apps/server/src/api/key-reach.ts`, `routes-api-keys.ts`, `apps/mcp` (`get_permissions`), the panel's API keys section
- The owner ordered the agent platform on 2026-12-24 (`docs/design/agent-platform.md`) and left the details to the engineer.

## Context

Several independent agents are to work on one engine, each with its own key. A scope says what kind of thing a key may do, not to whose: any `admin`
key can edit, close or spend the pot of every strategy, and one agent can use up the whole daily limit of ADR 0009.

## Decision

1. **Four optional bounds on a key**, each of which only takes away: `strategies` (ids), `dailyBuyUsd`, `dailySendUsd`, `expiresAt`. None is the
   default, and what every key that exists has. The scope still decides first; a bound never adds a right.
2. **On top of the shared limits, not instead of them.** ADR 0009 rejected a limit per key because several keys would add up to more than the owner
   set. That stays rejected: a buy or a send must fit the shared limit **and** the key's own. The own one is counted by the same counters, only
   over what this key started, in the same synchronous step that queues. Money that another key's funding already counted isn't counted again.
   A buy that another key retries counts as that key's from then on. The answers to a send show the limit that leaves the key less.
   - *Money sent to a strategy's wallet* by a key with any bound counts as buying whatever coins that strategy takes now: the key could send a
     coin the strategy ignores and then name it in the strategy. For a key without bounds the rule of ADR 0009 stays (only a coin the strategy
     takes). What a bounded key sends this way takes from the shared limit too, as all it counts does.
3. **A key with `strategies` writes only to those.** One it creates joins its list in the same transaction. An empty list means only those.
   - *Baskets*: it may change one, and give one to its strategies, when no strategy outside its list uses it (a closed one counts). A basket the
     owner already gave its strategy stays usable, not editable.
   - *Buys*: those of its strategies, and what the key itself started. The routes for all held buys take only these.
   - *What all share* is refused: settings, tokens, new wallets, benchmarks.
   - *Emergency stop*: turning it on is always allowed where the scope allows it.
4. **It spends a wallet's free money only when its own strategies alone have, or ever had, that wallet** (at least one). What a strategy bought
   stays on its wallet as free money (ADR 0006), so on a shared or reused wallet "free" may be another agent's holdings. This holds for sends,
   conversions, trades, funding, one-time runs, a retry of such a buy or of any delivery, and naming a wallet for a strategy. `run-now` spends the strategy's own pot and
   is allowed on any wallet. A wallet no strategy ever had is the owner's money: refused.
   - *What a strategy takes of the deposits* is free money as well. When one of its wallets (lanes included) is not its strategies' alone, a key
     may not turn the strategy on (that credits what came while it was off), raise its share, or let it take another coin: by its trigger
     coins, by another basket, or by an edit of its basket that a token leaves. Refusing was chosen over turning it on without the missed
     deposits: one rule for all of it, and no half-done switch to explain. The key may turn such a strategy off; the owner turns it on again.
   - *Recipients* are those of ADR 0009, but not a wallet that another strategy has: the money would become its deposit.
   - *The pool* (ADR 0014) gives such a key's strategies and lanes no wallet that others used; when there is none it derives a new one.
5. **Refused unless sorted.** Each write route is in one table with what it writes to. A route missing there is refused to a key with any bound, and
   a test over the routes the server registers fails. The check runs with the body read, without a pause before the route, and again in the step
   that writes when the route waited for the network: also where a run queues its buys, a strategy closes, held buys are let go, and the pool
   gives a wallet. A key that is gone has no room in any limit.
6. **An end is a revocation at a time**: the key is refused from then on, and the executor cancels its sends before the next signature. The same
   happens when a queued send's wallet left the key's bounds. Buys already queued go on, as after a revocation.
7. **Only the owner sets bounds.** Creating a key takes them; `PATCH /api/api-keys/:id` changes them. Widening any takes what creating such a key
   takes: the session, and for a `full` key the master password. Narrowing takes the session. Both are in the log with before and after.
8. **An agent can plan**: `GET /api/whoami` and `get_permissions` give the bounds and what is left today of the key's own and the shared limits.

## Consequences

- The owner can give each agent a wallet, a list and a budget; an agent misled by what it read stays inside them.
- On a wallet shared with another agent's strategy a bounded key can only run its pot. One strategy per wallet is what the pool gives anyway.
- The sum of the own limits may be above the shared one: then the first to spend gets it.
- Reads are not bounded: every key sees every strategy, balance and address.

## Known gaps

- A basket that no strategy uses yet can be edited or deleted by any agent, until a strategy takes it.
- Scheduled buys of a key's strategies don't count toward its own limit, as they don't toward the shared one (ADR 0009).
- Nor do deposits a strategy picks up when a key turns it on. By naming the coin first, a key can put one that came uncredited into the pot of a
  strategy it may change without counting it. With a list that holds only on wallets its strategies alone have had.
- "Ever had" (4) doesn't see a deleted strategy: its leases go with it. Only one that no money went through can be deleted, so nothing it bought
  is on the wallet, but money that arrived there while it was off may be.
- Going back to a version without bounds restores a copy whose keys have none: see UPGRADING for which to revoke then.

## Rejected

- **Bounds in the MCP client**: the key works without it.
- **Refusing by a list of forbidden routes**: a new route would be open until somebody remembers.
- **Free money split by strategy on a shared wallet**: the books don't record whose free tokens are whose once they are bought.
- **Reads held to the list as well**: overview, portfolio and activity add up over everything; half-shown totals would mislead. A separate decision.
