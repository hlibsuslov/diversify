# ADR 0002: The owner picks the asset, the engine picks where it is bought

- Status: accepted
- Date: 2026-12-17
- Scope: `packages/shared/src/placement.ts`, `apps/server/src/engine/placement.ts`, the basket editor, MCP asset tools

## Context

A basket used to be chosen chain first: pick a network, then tokens on it. The same asset exists as several tokens (issuers) on
several chains with very different markets: NVDAx has $3.9M of pools on Solana and $4.8k on Ethereum; NVDAon has $2.5M on
Ethereum and $2.2k on BNB Smart Chain. An owner who wants NVDA should not need to know this, and must never end up in the thin
market by accident. With baskets across chains (`docs/CHAIN_LANES.md`) the chain no longer has to be fixed per basket.

## Decision

1. The owner chooses kind, asset and (optionally) issuer. The engine chooses the token's chain, and shows the reason.
2. A token may be bought only if it passes the placement rules (`AGENTS.md`, "Asset placement"): verified address, not halted,
   native issuance unless allowed, liquidity proven by pools or an executable quote at the size, impact and fees within limits,
   money able to reach the chain.
3. Among those, the lowest expected cost of one buy wins, measured from executable quotes, live network fees and the lane model.
4. Missing data blocks a recommendation until it is assessed; a cheap option that fails a rule is never recommended.

## Consequences

- One function (`rankPlacements`) decides for the panel, the API and agents, so they never disagree.
- Rules 1 to 3 can be tightened but not loosened from the panel; changing them needs a new ADR.
- Recommendations depend on fresh tradability assessments: the picker triggers them for the options it shows.
- ETFs are recognised by a ticker list (issuers don't mark them) and commodities by pinned issuer addresses; both lists are
  maintained in code with their source.

## Alternatives considered

- **Chain first (as before).** Simple, but leaves the owner to find the liquid market, and can't express "gold" or "NVDA" as one
  choice. Rejected.
- **Rank by pool size only.** Cheap, but pools miss market makers (Ondo on Solana has none and fills well) and big pools can
  still quote badly at a size. Quotes first, pools second.
- **Let the engine switch issuers on its own.** Issuers are different instruments; switching is the owner's choice (the existing
  "alternatives" of a basket item stay owner-listed).
