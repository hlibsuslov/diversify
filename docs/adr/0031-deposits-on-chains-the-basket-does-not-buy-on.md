# ADR 0031: a strategy may take deposits on chains its basket doesn't buy on

- Status: accepted, on the owner's order of 2026-12-28 ("one strategy, deposit addresses on several chains")
- Date: 2026-12-28
- Scope: `depositChains` of a strategy; `apps/server/src/engine/{lanes,deposit-chains,lane-wallets,lane-funder,lane-netting}.ts`, the
  panel's Deposits step, the MCP tools and the setup file
- Keeps: ADR 0005 (the owner approves a first live transfer), ADR 0011 (moves are the owner's switch, off for a new strategy), ADR 0014
  (a wallet is one strategy's), every limit and every money rule. No rule of `AGENTS.md` changes

## Context

A strategy had a wallet only where its basket buys. An owner whose exchange charges little for a withdrawal to BNB Smart Chain and a lot
for one to Solana (about $0.7, the owner's figure of 2026-12-28) had to pay it for every deposit of a Solana basket, or list a BNB
Smart Chain token they did not want just to get an address there. The way from one chain to the other existed (lanes, Relay).

What the way costs, USDT from BNB Smart Chain, one Relay quote each, read only, 2026-12-28 22:57 UTC (`POST /quote/v2`); the source
network fee was $0.0018 in all of them:

| sent | to Solana | to Ethereum |
|---|---|---|
| $10 | $0.032 (0.32%) | $0.051 (0.51%) |
| $50 | not read | $0.091 (0.18%) |
| $100 | $0.140 (0.14%) | $0.141 (0.14%) |

At the default limit of 0.5% about $5.8 is the least that moves to Solana. The simulated engine (`test/scenarios/deposit-chains.test.ts`, the
route model of 2026-12-24) pays the same: $0.035 for one deposit of $10, $0.35 for ten; $3 a day moves every second or third day.

## Decision

1. **`depositChains` lists chains the strategy also takes USDT and USDC on.** Each gets a lane: a wallet of the strategy's own, from the same
   recovery phrase. The strategy's own chain is never listed. Only chains money moves between (Ethereum, BNB Smart Chain, Solana) are taken.
2. **Money only leaves such a chain.** The chains a strategy buys on (`buyingChains`) stay the only ones money is ever owed or moved to. All
   its chains (`strategyChains`) have wallets. If the basket later buys there too, the lane is an ordinary one.
3. **A deposit there is split like any other**: owed to the chains the basket buys on, by weight. The basket's stablecoin share stays where it landed.
4. **Money there that is owed to nobody gets an owner before each round of the funder** (`owePots`), while moves are on: a deposit made while they were
   off, wallet money put into the pot by hand, a share whose chain left the basket. There is nothing else it could be spent on. This
   is books only. On a chain that is not listed ADR 0011 holds as before: turning moves on changes only later deposits.
5. **Moves stay the owner's.** An API key may list a chain, and that never turns moves on: a strategy that goes from one chain to several has
   them turned off. A new lane asks for a new approval, and so does a chain that
   only took deposits once the basket buys on it: the owner had approved moves away from it, never to it. In the panel, choosing a network says that its money is moved, and saving turns the switch on.
6. **The strategy is paid in USDT and USDC only** once it lists a chain: no other coin moves, so any other would wait there for good.
7. **The address is the engine's pick, or a free pool wallet the owner names** (`laneWallets`, in the request only): an address already on an
   exchange's withdrawal list can be used again. A wallet that isn't free is refused, never shared.
8. **Taking a chain off the list keeps its wallet with the strategy.** A late deposit is still credited, and still split for the
   chains the strategy buys on.

## Consequences

- The deposit wallet needs a little of its chain's coin: a move from BNB Smart Chain is two transactions there. Without it the money waits, and the lane says so.
- Small deposits wait for each other until the move fits the fee limit; the panel says how many it takes at $5.
- A deposit's part is one per lane. When the part for a chain has already left and another part of the same deposit is freed later, that part goes to another
  chain the strategy buys on. If there is none, it stays on the wallet, in the pot, and can be withdrawn.
- A chain taken off the list gets no second look at money that arrived while moves were off (point 4 is for listed chains): list it again, or withdraw.

## Considered and left out

- **A strategy whose own wallet is on the cheap chain and whose basket is elsewhere.** The strategy's chain decides its DEX, its destination and its
  baskets; a second meaning for it would touch all of them.
- **One address shared by several strategies.** ADR 0014 gave each its own so that a deposit is never guessed at.
