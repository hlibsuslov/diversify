# ADR 0011: A deposit buys where it lands unless the owner turns moves on

- Status: accepted
- Date: 2026-12-22
- Scope: `packages/shared/src/api.ts` (`DEFAULT_LANE_TRANSFERS`), `apps/server/src/engine/{planner,lanes,lane-funder,lane-waits,lane-gas,lane-netting}.ts`
- Amends ADR 0005: only where a new strategy's own switch starts. The global switches and its other defaults stay
- Decided by the owner

## Context

The owner deposits $3 to $10 at a time, mostly on Solana and BNB Smart Chain. A move between chains costs about the same whatever
its size, so a share of such a deposit waits weeks to be worth one. With a strategy's "Moves between chains" off it was worse: the
share was still set aside for the other chain, and nothing could ever carry it there.

## Decision

1. **Off means no split.** A deposit, less the basket's stablecoin share, belongs to the lane it lands on. The owner funds each
   chain's own address in the proportion they want.
2. **A new strategy starts with the switch off**, in the panel, the API and agent tools alike (one shared default). The owner may turn
   it on while creating; an API key of any scope can't.
3. **Existing strategies are not touched at upgrade**: no switch, basket, schedule or limit changes.
   **An edit that takes a strategy from one chain to several turns its switch off**, in the same transaction and whoever edits: on one
   chain a stored "on" was only ever a default. The answer to the edit (`movesTurnedOff`) and the log say so, and the owner turns it on
   afterwards. Every basket of a rotation counts, whichever is current. A paused strategy is treated the same; a closed one is left alone,
   as it never buys again. A strategy already on several chains keeps its switch; a chain removed and added again is a second chain again.
4. **Turning it off** gives what is owed back to the lane it sits on, in one transaction, and ends a proposal that waits for the owner.
   A transfer already approved or sent keeps its credits; whatever it gives back is free money. The same is done once for a strategy
   that was already off with money set aside or a proposal still open. A transaction signed but never sent is dropped; one a node may hold
   is followed to its end.
5. **Turning it on** splits only deposits planned from then on.
6. **The bridge fee limit covers the full cost of a lane transfer**, the origin network fee included. The owner's approval of a proposal
   and every signature are held to the same rule: the fee is read then, at a price at most 15 minutes old, a Solana quote's own
   priority fee counts, and an EVM transaction is signed with a ceiling of what the limit leaves. A CCTP transfer the owner plans by hand is not: its limit stays on the protocol fee,
   because the owner names the amount and approves that exact plan.
7. **Opposite debts of two lanes are netted in the books before anything is quoted**, the same coin only: USDT against USDC would move
   value between lanes at a rate nobody quoted. (Amended by ADR 0028, 2026-12-25: debts are netted over all of a strategy's lanes, and
   USDT against USDC at face value while both hold their peg.)

## Consequences

- With the switch off the basket's weights hold within each chain, not between chains: those follow what is deposited where.
- Money on a chain where the basket has no token stays free money of that lane, which says so; it can be withdrawn, or the switch turned on
  before the next deposit.
