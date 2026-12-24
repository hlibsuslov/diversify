# ADR 0009: A `full` API key sends free balances to the owner's own addresses, within a daily limit; buying by keys has one too

- Status: accepted
- Date: 2026-12-21
- Amends: ADR 0006 point on API keys (a key still never takes committed money; a `full` key may now send free money)
- Scope: `apps/server/src/api/http.ts`, `routes-send.ts`, `routes-convert.ts`, `engine/key-sends.ts`, `engine/key-buys.ts`, `engine/scheduler.ts`, `engine/executor.ts`
  (emergency stop), `packages/shared/src/send.ts`, `apps/mcp`, the panel's API keys section
- Extended by: [ADR 0020](0020-bounds-of-one-key.md) (bounds of one key, under the shared limits)
- Decided by the owner, 2026-12-21; the limit for buying (point 9) 2026-12-22

## Context

Only the owner can create an API key, and the owner wants an agent to manage assets, sending included, with the widest access by
default. An agent also reads text that strangers write: token names, notes, web pages. A key that can send anywhere turns one
poisoned description into a theft. So the key's reach grows, and the places money can go do not.

## Decision

1. **A new top scope, `full`**: everything `admin` may do, plus `POST /api/send/preview`, `/api/send/execute` and
   `/api/convert/execute`. The panel offers it first when a key is created. Existing keys keep the scope they have.
2. **What it may send**: a wallet's free balance (ADR 0006), on the same chain, to the owner's own wallets or an address already in
   the address book. A non-custodial vault is never a source, and a recipient only when it is in the book, also when it is the primary wallet. Any other address is 403
   at the preview and again at execute; the executor checks the recipient once more before signing.
3. **What stays the owner's**, for every scope: `/api/withdraw` (it can confirm a new address and take committed money), the
   address book, API keys, the vault and phrase, live mode, everything between chains, sign-in, provider keys, vaults, and the limits
   below. Retrying a withdrawal, a buy paid to another address, or the transfer after such a buy, is the owner's too.
4. **A daily limit** the owner sets (`settings.keySends.dailyUsd`, $500 by default, 0 stops sends): all keys together, any 24 hours,
   paper and live counted apart. It counts the value and the network fee, and for a conversion that leaves the wallet every input,
   its fees and the account rent. It is read in the transaction that queues the send, so parallel calls can't pass it. A send that
   waits counts whatever its age, a finished one for 24 hours after its last change, and one that ended without a signed transaction
   not at all. An asset or fee without a USD price above zero, read in the last 15 minutes, is refused.
5. **Two steps.** The preview returns a confirmation: exact amount, resolved address, mode, a fee ceiling, an expiry (5 minutes) and a
   hash bound to the key. Execute refuses anything else, and checks everything again in the wallet's turn. An idempotency key makes a
   repeat return the first send; the same key with another request is refused, a
   conversion and a plain send included.
6. **Seen and stoppable.** Each send writes an audit row in the same transaction (`withdraw.apikey`) and a Telegram message with
   sound. The emergency stop refuses new sends by keys and holds queued ones that aren't signed; the owner's own withdrawals go on.
   Revoking a key cancels its sends that aren't signed yet, in the same transaction, with an audit row. Before every signature the
   executor checks again that the key that started the send exists and is still `full`, also for the swap after an approval and the
   transfer after a swap: otherwise it is cancelled and the assets stay on the wallet. A transaction already signed finishes.
   Free money a key puts into a strategy (funding, a one-time run) counts toward the limit of point 9, not this one; it leaves its own
   row (`fund.apikey`) and message.
7. **The master password** is needed to create a `full` key and to raise either daily limit, on top of the owner's session: a stolen
   session must not turn into a permanent key that sends money. Checked on the server; wrong ones are counted with every
   other password check (five a minute, `api/password-gate.ts`). Refusals (`auth.refused`) and
   creations (`settings.audit`) are logged. Narrower keys and lowering a limit need the session only.
8. Everything a person or a key confirms (withdrawals, conversions, manual trades, a closed strategy's money, approved transfers,
   closing token accounts) stores the mode it was confirmed in and is signed live only when that was live. One queued before this was
   stored is not sent live: it fails, its money stays, and it can be started again.
9. **A daily limit for buying**, for keys of any scope and the keys that exist (`settings.keyBuys.dailyUsd`, $500 by default, 0 stops
   them): its own counter beside the one for sends, all keys together, any 24 hours, paper and live apart, raised by the owner only.
   - It counts every purchase or funding a key starts: `/fund`, `/run-now`, a one-time run (its whole amount), a manual trade, the swaps
     of a conversion, a close that invests the pot, and a retry or release of a buy. `test/key-buys.test.ts` sorts every route a key may
     write to, so a new one can't be left out. The engine's scheduled buys, deposits and what the owner starts don't count.
   - A send or conversion by a `full` key to a wallet of a strategy, in an asset that strategy takes, funds it: its value counts toward
     this limit as well as the one for sends, once each, also while the strategy is off. The deposit it becomes and the buys from it
     aren't counted again.
   - A limit of $0 also stops a key from running a strategy on money that was counted before.
   - The value is the money put in, at a price read in the last 15 minutes; without one it is refused. Network fees aren't in it.
   - It is read in the step that queues, with the same rules as sends for what waits, what finished and what ended unsigned. A funding
     counts for 24 hours from when it was made (`key_funding`).
   - The same money counts once: a run leaves out the part of the pot that a key's funding or an earlier buy of a key counted, followed
     through the credits, also after a failed buy gave it back.
   - A run is counted over all its chains and refused whole. When funding with `runNow` fits and the rest of the pot doesn't, the money
     is added, nothing is bought and the answer says why.

## Consequences

- **The daily limit bounds sends, not everything a key can do.** Through `send` and `convert` a key moves at most the limit, only
  between the owner's own addresses. An `admin` right can add to what is free (closing a strategy releases its pot): the limit still holds.
- **Money can leave a wallet past the limit for sends through a strategy**, with an `admin` key as well as a `full` one: a funding or a
  one-time run spends free money on a strategy, and what it buys goes to the destination the owner gave that strategy. Up to the limit
  for buying, to an address the owner chose; each funding is audited and notified.
- **The limit for buying doesn't cover what the engine buys later.** An `admin` or `full` key can edit a basket, a strategy's limits or
  schedule, the global daily cap, or enable a strategy; the scheduled buys that follow spend pots and new deposits without counting.
  A worthless token in a basket can still lose nearly all of that. The strategies' own limits don't stop it, since the same key can change
  them; the emergency stop and the messages do.
- It bounds the money put in, not the loss: a trade at a bad price loses at most what it counted.
- Both limits trust the engine's price of an asset. A price far too low would let more through, still only to the owner's addresses.
- The approval in the conversation is the agent's word; the server can't see it. The recipient rule and the limit don't depend on it.
- An MCP client older than this doesn't know the scope and lists only read tools for a `full` key: update it with the server.

## Known gaps

To be closed in a follow-up:

- Buys from money a key put in on paper that still wait when live is turned on go out live without counting toward the live limit.
- One chain that can't be planned stops a key's run on the strategy's other chains; the owner's run goes on without it.
- A funded pot moved to another strategy by closing its own is counted again when a key runs that one.
- Releasing all held buys counts old held rows of a key once more, so it can be refused with room left.

## Rejected

- Opening `/api/withdraw` to keys: it carries the password paths; one mistake there would open both.
- Widening `admin`: keys that exist would gain a right nobody gave them.
- A limit per key: several keys would add up to more than the owner set.
- The limit in the MCP client: a key works without it.
