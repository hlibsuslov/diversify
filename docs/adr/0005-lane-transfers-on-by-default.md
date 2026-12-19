# ADR 0005: Lane transfers are on by default, with one owner approval per strategy

- Status: accepted (the owner's decision, 2026-12-19, issue #63)
- Date: 2026-12-19
- Scope: `packages/shared/src/api.ts` (`DEFAULT_CROSS_CHAIN`), `apps/server/src/db/db.ts` (migration v22),
  `apps/server/src/engine/lane-funder.ts`, `apps/server/src/engine/bridge.ts`, `apps/server/src/engine/lane-claims.ts`,
  `apps/server/src/engine/lifecycle.ts`, `apps/server/src/api/routes-crosschain.ts`, `apps/server/src/api/routes-strategies.ts`,
  the panel (strategy settings, the proposal dialog) and the MCP bridge view
- Builds on: `docs/CHAIN_LANES.md` (phase 4), `docs/design/cross-chain-ux.md` (Q1 to Q3)
- Changes: AGENTS.md, money rule 2

## Context

A strategy whose basket spans several chains splits every deposit by lane: what another lane's tokens need is owed to that lane and
moves there through Relay shortly before that lane buys (`docs/CHAIN_LANES.md`). Both switches that let it move,
`crossChain.enabled` and `crossChain.autoLanes`, were off by default, so on a fresh install a multi-chain strategy bought only on
the chain each deposit landed on, and the owed money waited forever. Turning them on was one global step: the owner never saw a
concrete transfer (what, from which wallet, to which, how much, at what fee, on whose quote) before money moved.

`updateSettings` stores the whole merged settings object, so a changed default reaches only installs that never saved a setting.

## Decision

1. **On by default.** `crossChain.enabled` and `crossChain.autoLanes` default to true. They stay owner-only switches, re-read
   before every signature; an API key never changes them. Live trading stays a separate owner switch: without it, transfers are
   paper (point 7).
2. **Existing installs (migration v22).** Both are set on in the stored settings only when the stored cross-chain settings are
   still the old defaults in every field (off, off, fee limit 0.5%, min gain 1%, $500 in transit, $1000 a day), the event log has no
   `settings.audit` row starting with "Cross-chain ", and the install has no bridge operation at all. Any of these means the owner
   chose (the audit rows alone are pruned by a shared row cap, so they are not enough), and the stored settings are left as they
   are. An install that never stored cross-chain settings reads the new defaults. Risk accepted: an owner who turned cross-chain on
   and back off, never bridged, and whose audit rows were pruned, is turned on; the approval below still holds every first live
   transfer.
3. **A per-strategy switch**, "Moves between chains" (`strategies.lane_transfers`, on by default), owner session only
   (`PATCH /api/strategies/:id/lane-transfers`, audited `strategy.lane_transfers` with before and after). Off: no transfer of the
   strategy starts and no new transaction of it is signed; a signed transaction is still sent and followed. The global switches
   still gate everything. No per-strategy limits: the global `maxInTransitUsd` and `dailyTransferUsd` bound the total.
4. **One approval per strategy, of an exact quote.** A strategy's first live transfer, and the first after its policy changed
   (`policyHashOf`: either switch, the fee limit, either cap, the mode) or its set of lanes changed (`lanesHash`: its sorted
   chains), is not started by policy. In the same database transaction that would start it, the funder consumes the credits and
   stores the transfer as a *proposal*: the existing lane transfer row in the existing `PLANNED` state, with the verified Relay
   quote, no new state and no second state machine. It is audited (`lanes.proposal`) and pinged on Telegram. While a strategy has
   an open proposal, the funder starts nothing else for it. The proposal's money is claimed on the source wallet like a started
   transfer's (`lane-claims.ts`), and closing the strategy cancels it. A proposal moves nothing, so it counts against neither cap
   (`laneCapRefusal`): one strategy's unanswered proposal never holds another's transfers; the caps are checked when it is
   approved, and the daily cap counts a transfer on the day it was approved. A proposal unanswered for 24 hours ends (its money is owed again, audited `lanes.proposal_expired`), and the next round
   proposes afresh with a new quote.
5. **Approve** (`POST /api/crosschain/bridges/:id/approve`, owner session only, the plan hash and `confirm: true`): the switches,
   live trading, the strategy's switch and its being active are read again; the stored policy and lanes hashes must equal the
   current ones (else the proposal ends, its money is owed again, and the answer is 409 `policy_changed`); the stored quote is
   verified again (`verifyRelayQuote`). The owner approves an exact quote, so only a fresh one can be approved: a quote that has
   expired (or is older than the quote age limit) records nothing, the proposal ends with nothing sent, its money is owed again
   (`lanes.proposal_expired`), the answer is 409 `quote_expired`, and the funder's next round proposes afresh with a new quote for
   the owner to approve. A quote that fails for any other reason records nothing either: the proposal ends unsent, its money is
   owed again, the answer is 409 `quote_refused` (audited `lanes.proposal_refused`), and the next round proposes afresh. Otherwise one
   transaction reads the switches, both hashes and the caps again (the quote check awaited the network), records the approval
   (`lane_approvals`: strategy, lanes hash, policy hash, transfer, who, when) and approves the transfer with the usual 10-minute
   start deadline. Audited `lanes.approved` (who, address, strategy, transfer, both hashes, quote time).
   A strategy holds one approval: approving another pair drops its older one, and changing the cross-chain settings drops every
   approval of another policy, so an old approval never revives (limits P1 -> P2 -> P1 ask again; so does turning a switch off and
   on). Adding a lane to a strategy drops its approvals of any other lane set, for the same reason.
   A stored cross-chain setting saved before `autoLanes` existed reads it as off (its old default): only v22, which writes it,
   turns it on.
6. **The gate before every signature.** The bridge stepper refuses every new signature of a live lane transfer (the token
   approval and the deposit after it alike) while the strategy's switch is off, or while no approval row matches the strategy's
   CURRENT lanes and policy, read from its lanes and the settings at that moment, not from the transfer's plan: a transfer made
   under P1 does not sign after the limits became P2 until P2 is approved. A stored signed transaction is always sent and
   re-sent. A transfer that cannot sign waits until its start deadline or its Relay order runs out, then ends with nothing
   deposited and its money owed again.
7. **Paper never moves real money's debts.** Before, with paper trading on, the funder consumed the credits real deposits owed to
   another lane and credited a simulated arrival there. Turned on by default, that would have quietly erased what real deposits
   owe their lanes on every install trading on paper. Now a transfer is made on paper only for test money (a simulated deposit);
   real money owed to a lane waits, owed, until live trading is on (and then its first transfer waits for the approval). Paper needs
   no approval.
8. **"Not now"** is the existing cancel of a `PLANNED` transfer: the money is owed again, and the funder proposes again for that
   strategy after 6 hours, not before.
9. **A better chain found on a re-check** (Q2) is only flagged, and the owner accepts it. Nothing of this exists in code yet;
   ADR 0002 already forbids the engine changing an instrument on its own.

## Options considered

From `docs/design/cross-chain-ux.md`:

- A. The global switch only (as before): rejected, the owner never sees a concrete transfer before money moves.
- C. Approve every transfer by hand: rejected, a move is needed shortly before a buy, when the owner is usually away, and
  deposits of a few dollars would ask dozens of times.
- D. Per-chain baskets picked by the owner: rejected by ADR 0002 (the owner picks the asset, the engine the chain).

## Consequences

- A multi-chain strategy funds its lanes without the owner finding two switches; the owner sees one proposal per strategy with
  the exact numbers, then transfers run on their own within the global limits.
- A changed limit or a chain added to a basket asks again, per strategy.
- Every approval is a row that survives event pruning, so the gate never depends on the log.
- On paper, a multi-chain strategy with real deposits buys only on the chain each deposit landed on; what is owed waits for live.
- MCP and API keys can read proposals (the bridge list) but never approve one or toggle a switch.
