# diversify: rules for agents and contributors

Self-hosted DCA engine: deposits on a strategy's address buy a basket of crypto, tokenized stocks, ETFs and commodities on DEXes.
Architecture: `docs/ARCHITECTURE.md`. Current state and next steps: `HANDOFF.md` (newest entry first).

## Before "done"

Run what the change touches, then the whole set before a PR: `pnpm ci:lint`, `pnpm -r typecheck`, `pnpm -r test`, and for the
panel `pnpm --filter @diversify/web test:e2e -- --project=mock --project=mobile` (a running `vite` dev server holds the lock the
e2e server needs: stop it first). UI changes are looked at in a browser at desktop width and at 360 px.

## Money

These hold in every change. A change that needs to break one is a question for the owner, asked before any code.

1. **Correctness over speed.** A credit is spent once, a signed transaction is stored before it is sent and re-sent, never
   re-signed. New money paths reuse the existing state machines (`engine/settlement.ts`, `engine/bridge.ts`).
2. **Live trading and moving money between chains are owner switches**, re-checked before every signature; an API key of any
   scope never turns them on. Lane transfers are on by default, but a strategy's first live transfer, and the first after a policy
   change or a new lane, waits for one owner approval of its exact quote (ADR 0005).
3. **Money moves between chains only as USDT or USDC, only between the same strategy's own wallets.** Bought assets stay on the
   chain they were bought on. Protocol: `docs/CHAIN_LANES.md`.
4. **A provider's transaction is untrusted input**: checked field by field against what was asked (pinned contracts and
   programs, exact approvals, own recipient) before signing.
5. **A withdrawal takes only a wallet's free balance**; money credited to strategies or owed to lanes needs the owner's session,
   the master password and explicit confirmation (ADR 0006).

## Asset placement

The owner chooses **what**: kind (crypto, stock, ETF, commodity), then the asset (ticker), then, optionally, the issuer. The
engine chooses **where**: the issuer's token and the chain. Every screen, API and agent tool follows this order, and shows the
chain as the engine's choice with its reason. Algorithm, data and sources: `docs/ASSET_PLACEMENT.md`; the decision:
`docs/adr/0002-asset-first-placement.md`.

The placement rules (`packages/shared/src/placement.ts`, `rankPlacements`) decide which token of an asset may be bought:

1. **Verified address**: from the issuer's own list, a pinned address in code, or a CoinGecko-matched contract. A symbol proves
   nothing.
2. **Not halted**, and the chain is enabled.
3. **Native issuance**: the issuer's own token on that chain. A bridged or wrapped copy is bought only when the owner allows it.
4. **Liquidity is proven by a quote**: an executable quote at the buy's size, from any venue. Pools are only a trust floor
   (pools against stablecoins and major coins ≥ `minLiquidityUsd`, or a market maker quoting it, or a quote within 3% of the share's
   current price: ADR 0034); pool size and volume never prove depth. ADR 0003, data in `docs/research/2026-12-17-liquidity.md`.
5. **Cost within limits**: impact and venue fees at most `maxOneWayCostPct`; the network fee within the strategy's `maxFeePct`. An
   automatic buy may pass a percent limit by at most one cent and at most half of the limit (`softLimitPct`, ADR 0034); the stock
   premium, slippage, halts and reference checks have no such slack.
6. **The money can reach the chain** within the bridge fee limit.

A token of an issuer the owner picks by name (Backpack Securities, ADR 0027) passes or fails the same rules and is never
recommended: the owner adds it by hand.

Among tokens that pass every rule the cheapest expected buy wins: impact + network fee + moving the money there. A buy's cost
is the larger of half the quoted round trip and the buy's own impact. An option with missing data is measured (looking queues
the measurement; placement queues only its two best options that break no rule), then ranked; it is never recommended on a
guess. Measuring runs on a budget per provider, by priority (about to be bought, baskets, looked at), keeps partial profiles and
refreshes by depth class (ADR 0007). A cheap option that fails a rule stays unrecommended whatever
its price. The panel shows liquidity as one profile per token (`packages/shared/src/liquidity.ts`): cost at $10 to $10k,
"comfortable up to", a grade; its advice never changes a weight. A buy larger than a token's measured depth is cut to it and
the rest bought in later slices (ADR 0004).

Rules change only with the owner's decision: a new ADR, then the code, then this list.

## Conventions

- Contracts are zod schemas in `packages/shared`; the server validates with them, the panel and MCP type against them.
- Server layers import downwards only: `api` > `engine` > `tokens`, `market`, `chains`, `vault`, `db`, `lib`. A new function has a
  complexity of at most 25 and 120 lines (a panel component 250). `apps/server/test/code-rules` checks both; its exceptions only shrink.
- A refactoring changes no behaviour: `pnpm behavior origin/main HEAD` is clean and the contracts stay as they are
  (`docs/design/refactoring.md`). A change that is meant to be seen outside runs `pnpm contracts:update` and says so.
- Pure logic (planners, rules) lives in `packages/shared` or `apps/server/src/engine` with unit tests; the server gathers data,
  the pure function decides.
- Facts about the outside world (fees, addresses, liquidity) carry their date and source, in the code comment and in the doc;
  a measured fixture backs a fitted model.
- The README's pictures are code (`scripts/diagrams`, one module each). A change to what they show (chains, key scopes, the steps and checks
  of a buy, the live switches) changes them in the same commit: `pnpm diagrams`, then look at both themes. CI fails when they are stale.
- The changelog is written for the person who runs the engine: one line per notable change, what it means for them and what to do. How it is done inside
  stays in the pull request. Anything about money, security or compatibility is always there.
- Panel copy is short (one line where one line does): the owner prefers less text and a clear hierarchy.
- No accent borders: a coloured bar on the left edge of a card, row or menu item is never used. Say "chosen" with a background or weight, "changed"
  or "wrong" with words, an icon or a badge.
- Conversation with the owner is in Russian; code, commits and docs in English.
