# ADR 0031: What a quote may decide depends on who stands behind it

- Status: **proposed**; needs the owner. Only the first line of the table (a price decides nothing) is built, because it follows from the rules there are
- Date: 2026-12-28
- Scope: placement rule 4, `packages/shared/src/{venues,placement,liquidity}.ts`, `apps/server/src/engine/{tradability,price-only,venue-minimum}.ts`
- Refines ADR 0003 (liquidity is proven by an executable quote); changes the wording of rule 4 in `AGENTS.md` once accepted
- Evidence: `docs/research/2026-12-28-stock-routes.md`; the whole design: `docs/design/liquidity-providers.md`

## Context

"An executable quote at the buy's size, from any venue" covers answers of very different worth. Measured on 2026-12-28:

- Jupiter's order venue priced xStocks from $0.50 while no wallet was named, and built an order for a wallet from $10, or $100, or not at all.
- CoW Protocol priced 100 of 100 xStocks and could verify none of the prices.
- KyberSwap priced 24 of 100, all of them 80% or more off the share.

The engine counts the first as proof for Ondo and as nothing for xStocks, by a list of issuers. So it calls KMBx unbuyable while the venue it would buy through builds the order.

## Decision

1. **A quote has a strength**, and each decision names the least it needs:

   | | | Decides |
   |---|---|---|
   | Q0 | a price nobody promised to this wallet | nothing; it is shown, labelled, and only near our own price |
   | Q1 | computed from the chain's state by the engine (pools) | that a market exists; placement |
   | Q2 | a transaction or order for this wallet and size that passed the guard | placement; a venue's minimum |
   | Q3 | Q2, simulated by our own node | a buy |
   | Q4 | our own fill | how far this venue's next quote is trusted |

2. **Rule 4 reads: liquidity is proven by a quote of strength Q1 or more at the buy's size.** For a token only market makers fill that is Q2, whoever issued it.
3. **Q2 is asked with the strategy's own wallet**, for the tokens of enabled strategies and right before a buy. Browsing names no wallet and gives Q0 for such tokens: "a market maker prices it; checked when it
   is in a strategy".
4. **Q0 counts in neither direction.** It never makes a token available, and its outage never makes one "not measured".
5. **Each venue is described once**, in one record that grows a field when something reads it. A phase adds no field it doesn't use.

## Consequences

- Thin xStocks become recommendable where they can really be bought, and stop being so when the venue stops building.
- Jupiter learns which wallet looks at which token up to a day before a buy instead of at the buy.
- One more request per size for tokens only makers fill; the budget of ADR 0007 holds, so such tokens are measured less often.
- Ondo loses its exception: its priced quotes (ADR 0012) stop being proof by themselves. Its minimum and price held when it was checked, so little changes.

## Alternatives considered

- **Add xStocks to the list of issuers.** One line, and wrong: their minimum is not one number, and a price without a wallet is not an order.
- **Trust the venue's own flag** (CoW's `verified`). It is the venue's word, and false for every token this is about.
- **Trust nothing but fills.** Then nothing new could ever be bought first.

## Open for the owner

Point 3: is naming the wallet before a buy acceptable? Recommended: yes, for enabled strategies only.
