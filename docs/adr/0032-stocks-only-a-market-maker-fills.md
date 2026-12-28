# ADR 0032: Stocks that only a market maker fills

- Status: **proposed**; needs the owner. Nothing of it is built
- Date: 2026-12-28
- Scope: `engine/{buy-checks,venue-minimum,scheduler}.ts`, `chains/solana/order-venue.ts`, `packages/shared/src/{placement,pricing-policy}.ts`, the asset finder
- Extends ADR 0013 (a slice waits for its venue's minimum) and changes one sentence of it (point 3); limits `ANY_TIME_DEX` (point 1)
- Needs ADR 0031. Evidence: `docs/research/2026-12-28-stock-routes.md`

## Context

About nine in ten xStocks have no pool Metis routes. Market makers fill many of them on Solana through `venues.jupiterOrder`, which the engine has, guarded, off by default. Four things keep it from
buying them well:

- **No price of ours, no check.** Such a token has no DEX price. Without a current share price (nights, weekends) a strategy with `ANY_TIME_DEX`, the default, buys at whatever the maker asks: `checkQuote`
  passes a quote worth half the share. The makers' spreads outside the session are the reason to care: 11 of 44 were over 10%.
- **The minimum differs by token and wallet**: $5 (TSLAx), $10 (KMBx, DALx, NVDLx), $100 (WMSx, CYPHx). It is not the rent: a wallet that holds the token was refused under $10 too.
- **Some mints want the wallet's token account first** ("Missing associated token account": BJx, PFGx).
- **Small strategies never get there**: at $5 a week, a 5% share reaches $10 after 40 weeks.

## Decision

1. **A buy only a market maker can fill needs a current share price, whatever the pricing policy**, and passes the premium limit against it. Without one the token waits, its money kept. A strategy
   without a premium limit uses the balanced one (2%). This closes the gap above and comes first, by itself.
2. **The minimum is learned per venue and token** from the answers to the strategy's own wallet: the smallest size built, the largest refused, each good for a day. A configured minimum is only the first guess.
   ADR 0013's rules for when money waits and when it stops waiting stay.
3. **Thin names may save up together** (a strategy's choice, off by default). The money kept for its maker-only tokens is one sum; when it fills one order, it buys the token owed most, and the ledger of ADR 0016
   remembers what the others lent. ADR 0013 says kept money "never goes to another token": with this on, it does, inside the strategy and among such tokens only.
4. **The engine opens the wallet's own token account when the venue asks for it**: one own transaction, only for a buy that is otherwise ready, then a new quote. At most twice per buy, as for direct delivery.
5. **Bought in the regular session by default**; outside it only within the premium limit. A measurement from outside the session doesn't mark a token as too dear inside it.
6. **The asset finder puts first what fills at the strategy's own batch size**, and folds the rest with its count.

`venues.jupiterOrder` stays the owner's switch and stays off by default.

## Consequences

- No maker-only stock is bought at a weekend. Ondo's aren't today either.
- Idle money is at most one minimum per strategy with point 3 on, and up to the sum of the minimums without it.
- With point 3 on a basket of thin names is off its weights for longer between buys, and right on average.
- Direct delivery stays impossible for xStocks; a strategy that delivers only directly can't hold them, as today.

## Alternatives considered

- **Leave the check to the premium setting.** It exists and is on by default; what is missing is that it applies when there is no price.
- **A fixed $10 minimum for xStocks.** Too low for some, and it would hold back TSLAx, which pools fill at any size.
- **Refuse maker-only tokens.** Honest and simple; gives up what the owner asked for.

## Open for the owner

Points 1 and 3. Recommended: both, 1 at once.
