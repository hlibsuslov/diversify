# ADR 0033: Orders signed off chain (CoW Protocol)

- Status: **proposed**; needs the owner. Nothing of it is built: the engine reads CoW's price and signs nothing for it
- Date: 2026-12-28
- Scope: a new venue on Ethereum and BNB Chain, `chains/evm`, `engine/executor.ts`, `docs/THREAT_MODEL.md`
- A new way for money to move: Money rules 1, 2 and 4 are read for a message instead of a transaction (points 1, 4 and 6)
- Evidence: `docs/research/2026-12-28-stock-routes.md`; threats one by one: `docs/design/liquidity-providers.md`, section 11

## Context

CoW Protocol's solvers fill tokenized stocks no pool holds: on Ethereum 65 buys in 33.5 hours (measured from the settlement contract's events, 2026-12-27 to 28), two of them of xStocks without a usable pool, for $12 and $30.
On BNB Chain its prices are better and its minimum lower, and no stock fill was seen in the 75 minutes that could be read. It is reached by signing an order (EIP-712), which a solver settles; the wallet pays no
gas and nothing for an order that isn't filled. Until now the engine signs only transactions, and CoW was left at step 1 (`docs/design/evm-cheaper-buys.md`, 4.6).

## Decision

1. **The engine writes the order; nothing a service sends is signed.** Sell order, exact amount, not partially fillable, `feeAmount` 0, plain ERC-20 balances, one pinned `appData`, the wallet or the
   address-book recipient as receiver, and a domain and settlement contract pinned per chain.
2. **The minimum comes from our own price** and the strategy's limits. Without a current price there is no order.
3. **It lives five minutes at most.** One open order per wallet and coin; it claims its input like a sent transaction.
4. **Stored before it is posted, posted again, never signed again** until the old one is proven dead: the chain's time past its expiry at confirmation depth, and the contract's filled amount for its id zero. Filled is
   proven by the contract's own event for that id and what arrived at the receiver.
5. **Approvals as today**: a transaction, exact, to CoW's pinned vault relayer.
6. **An owner switch of its own**, off by default, beside live trading. The emergency stop ends new orders at once and says until when one already posted can still be filled; cancelling it on chain is offered.
7. **A refusal is a status.** CoW answers 403 to addresses on its deny list (seen for an exchange's wallet, 2026-12-28). It is shown and the next permitted route is tried.
8. **It starts only on proof** for the chosen chain: 20 settled buys of poolless stock names read from the chain, or one small order the owner places by hand on CoW's own page and that fills.

## Consequences

- A buy without gas in the wallet, after the first approval of a coin.
- For up to five minutes the engine doesn't hold the last word over that input. This is what the owner is asked to accept.
- Vault wallets can't use it (they would need a contract signature).
- A new state (posted, open) in the execution's life, modelled on the Solana order venue's.

## Alternatives considered

- **UniswapX, 1inch Fusion, 0x**: a key each, and minimums or approvals by their makers (design, section 10).
- **Orders placed by a transaction** (`setPreSignature`): the emergency stop would hold until it lands, but it costs gas per order, which is what small buys can't pay on Ethereum. Possible on BNB Chain; worth a look when this is built.
- **Not at all**: thin names stay on Solana only. Reasonable if phase 2 covers what the owner wants.

## Open for the owner

Whether point 6 is acceptable; which chain first. Recommended: accept, after ADR 0032 is built and real fills are recorded; let one $5 order by hand on BNB Chain decide the chain.
