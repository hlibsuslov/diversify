# ADR 0027: Backpack Securities' stocks on Solana are listed, and never the engine's choice

- Status: accepted. The owner left the decision to the team on 2026-12-25 ("decide yourself"); it was taken the same day
- Date: 2026-12-25
- Scope: `packages/shared/src/{api,placement}.ts`, `apps/server/src/tokens/{catalog,search}.ts`, `tokens/providers/{backpack,coingecko}.ts`,
  `chains/solana/{mint-controls,driver}.ts`, `engine/{buy-checks,placement}.ts`, the panel's issuer names, MCP
- Keeps: the placement rules, `TRUSTED_STOCK_PROVIDERS`, every token already in a basket, the premium check (ADR 0010), trusted prices (ADR 0017)
- Evidence: `docs/research/2026-12-24-chains-for-stocks.md`, "Measured: Backpack Securities on Solana"; fixtures in `apps/server/test/fixtures/backpack`

## Context

Backpack Securities, a brokerage, issues tokenized US stocks and ETFs on Solana; Sunrise lists them and makes their market. They were the second
deepest stock tokens on Solana on 2026-12-24 ($17.5M in pools against xStocks' $23.8M) and the cheapest way to buy some shares (MU, AMD, SKHY).

## What is known (read 2026-12-25)

- **On chain, 78 of 78 mints CoinGecko lists** (`getMultipleAccounts`, api.mainnet-beta.solana.com, slot 485737602): Token-2022, 6 decimals. One key,
  `2cVYpagTt7ZGc3mmTXBa7fAznUtx5DUu6aCq8uVDaf4a`, is freeze authority, permanent delegate, pause authority and metadata update authority of all of
  them: it can freeze an account, move or burn any holder's tokens, and pause every transfer of a mint. None was paused. No transfer hook
  runs; new accounts start usable. The mint's symbol is the bare ticker ("TSLA") and equals CoinGecko's for all 78.
- **The multiplier is shares per token**, as with Ondo and bStocks: 1 for 54, up to 1.02 for 22, **8.0 for SNDK and 0.1 for CYPH**. $10 bought
  0.014272 SNDK ($700.67 a token, $87.58 a share) and 7.4268 CYPH ($1.35 a token, $13.46 a share): Jupiter lite-api, same hour.
- **Native**: issued on Solana, no other chain to be a copy of (Sunrise, "Listed assets").
- **Lists**: the official one (Sunrise's API) needs a key. CoinGecko lists 78 contracts under ids ending `-backpack-securities`. Jupiter's verified
  list tags 98 mints `backpack`, 31 of them not on CoinGecko.

## What is not known

- **The issuer's own terms were not read**: its site was not reachable. Sunrise says "only available to eligible users in supported
  jurisdictions". Whether holding a token bought on a DEX gives its holder any right against the issuer is not known.
- No ISIN and no listing without Sunrise's key: a share is told by ticker and company name, and every token is taken as US-listed.
- An authority proves little alone: anyone can create a mint and name that key as its freeze authority.

## Decision

1. **Backpack is an issuer (`backpack`), on Solana only, and not a trusted one**: not in `TRUSTED_STOCK_PROVIDERS`, as bStocks. Its controls show at
   their full weight (freeze and permanent delegate as dangers), and its tokens are outside the trusted universe.
2. **A mint is taken only when two sources agree** (placement rule 1): CoinGecko lists it as the Solana contract of a `-backpack-securities` coin,
   **and** the chain says it is a Token-2022 mint under the pinned key that calls itself by the same ticker. A mint another key may move or
   pause is refused. Jupiter's tag lists nothing: it is not a source rule 1 names. Neither source alone adds a token, and with either one
   unreadable the sync takes nothing new and forgets nothing (ADR 0012, rule 11).
3. **Paused is halted.** The pause switch is read at the daily sync and again before every buy of such a token, so a pause holds a buy back in the
   same run. A paused mint is also flagged as a danger; a mint that can be paused, as a warning, for every issuer.
4. **Shares per token is the mint's multiplier, read with every price check**, by the rules Ondo's tokens follow (ADR 0010): unreadable counts as
   one share or the known part of one, a change waits two hours, a split a day. The check runs after the quote and before anything is signed.
5. **The engine never chooses this issuer; the owner may** (`OWNER_PICKED_STOCK_PROVIDERS`). A placement ranks and checks a Backpack token like
   any other and never recommends it, however cheap; the answer says so (`ownerPicked`). It is bought only as a basket's own item or listed
   fallback, which the owner puts there by hand: the basket editor's one-click fallbacks and "same company on your chain" offer, the fallbacks the server suggests for a
   basket (`GET /api/baskets/:id/alternatives`, MCP `analyze_basket`) and the cross-chain preview of "this share" leave
   it out (the preview compares it only when the token itself is named). It is never in the trusted universe, whatever CoinGecko ranks it (SPCX was 802nd): the rank sync
   gives a contract with the issuer's CoinGecko id no rank, so it is no trusted coin before the stock sync takes it, or when that refuses it.
6. **Nothing in a basket changes.** A basket names its tokens and its fallbacks by address; a new issuer adds a line to the comparison, marked as
   the owner's pick, nothing else.
7. **The share price comes from the sources there are** (ADR 0017): the xStocks API's price of the same ticker, and Pyth with a key. A ticker
   none of them prices has no reference, and a buy under a premium limit waits, as for any stock.

## Consequences

- bStocks stay as they were: untrusted, and still recommended by a placement when cheapest. Whether they should follow point 5 is the owner's to say.
- 13 tickers no other issuer has (DKNG among them) can be put in a basket by hand.
- One more read of CoinGecko's coin list (4 MB) a day, and one RPC read per buy of a Backpack token for the pause.
- Direct delivery refuses these mints, as it does xStocks: a buy lands in the strategy's wallet first.

## Alternatives considered

- **Jupiter's tag plus the pinned key** (98 mints): the footing Ondo's Solana mints have. Not taken: both facts can be made by a stranger
  (a tag is Jupiter's word, a key is anyone's to name), and rule 1 would need a new source.
- **A trusted issuer**: needs the terms read and the owner's word.
- **Waiting for Sunrise's key**: closes the ISIN and the list; it can replace CoinGecko as the first source later without changing the rest.
