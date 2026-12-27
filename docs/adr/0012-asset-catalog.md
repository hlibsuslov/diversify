# ADR 0012: The asset catalog: what a token follows, and what is not offered

- Status: accepted (2026-12-22)
- Date: 2026-12-22
- Scope: `packages/shared/src` (`asset-catalog.ts`, `asset-rows.ts`, `funds.ts`, `share-identity.ts`, `placement.ts`),
  `apps/server/src/tokens` (`funds.ts`, `providers/xstocks.ts`), `apps/server/src/engine/asset-catalog.ts`

## Context

The owner asked for a section of asset types (crypto, stocks, ETFs, metals and more) with current contracts on Ethereum, BNB Chain and
Solana. The catalog could not carry it: shares were matched by ticker alone, funds came from a hand-written list, nothing said what a
fund holds, and Ondo tokens on Solana could not be proven liquid.

## Evidence (read 2026-12-22)

- xStocks' API glues an exchange letter to foreign tickers: Air Liquide in Paris (AI.FRx) carries `AIP`, the US ticker of Arteris. Of
  1,554 assets 323 are listed outside the US. 10 tokens allow no issuance any more. The old bTSLA has 9 decimals on Solana, not 8.
- [Nasdaq Trader's directory](https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt): 13,308 US securities, 5,886 marked as ETFs.
- [Paxos](https://www.paxos.com/blog/bringing-paxg-to-solana) issues PAXG on Solana itself.
- [Matrixdock](https://www.matrixdock.com/xaum) lists XAUm on the three chains; CoinGecko (`matrixdock-gold`) has the same addresses.
- Jupiter's `/swap/v2/order` with a wallet answers "Ondo swaps have a minimum size of $1 USD" below $1; without one it still shows a price.
  From $1 up the price is the same with and without a wallet. Ordinary pool routes have no minimum (USOon at $0.35).

## Decision

1. **The kinds stay four**: crypto, stock, etf, commodity. Bonds are a theme of ETFs, since every bond token offered is a fund share. A
   commodity's fund is listed under both ETFs and its metal; the order kind, asset, optional issuer doesn't change. A kind decides how
   an asset is grouped and shown, never whether or how much is bought.
2. **One share is told by its ISIN** where both tokens have one, else by ticker, and a share listed outside the US keeps its own name
   with its country (`AI.FR`). Never by a glued ticker.
3. **A share listed outside the US is held back** (check `listing`, reason `foreign_listing`): the engine knows US hours only. It can't
   be added to a basket; one already in a basket is bought as before.
4. **Funds come from the directory**, read once a day. A file that is cut, 10% smaller, or turns more than 5 known tickers around is
   refused and the last good one stays; a snapshot in the code serves a start without the network. A missing ticker keeps its class.
5. **Every row says what it holds**: the metal, futures (which drift from the spot price when rolled), or miners. Leveraged and inverse
   funds are listed only under their own theme.
6. **Metal tokens are pinned by address**, each confirmed at its issuer and at a second source, with a market at $1 to $10. Known
   look-alikes are refused by address, whatever a list says about them: in a basket (as an item or an alternative, a saved one included:
   the basket can't be saved until the owner takes it out), a new strategy, a manual buy, a conversion, suggestions and the catalog.
7. **A venue's smallest order is data** (`minBuyOf`: value, venue, source, date). A buy under it fails (`below_minimum`) only when that
   venue is on and the only one that fills the size: a pool route has no minimum. Until something is measured the option is unknown.
8. **Ondo on Solana is measured by the order venue's price without a wallet**, from $1 up, only while the owner has that venue on, and only
   where the pool route has none or costs more than a placement accepts (the pool's own answer stays readable beside it). xStocks are not: their quotes without a wallet are refused with one.
9. **`GET /api/assets/catalog`** reads stored measurements and ranks with `rankPlacements`. A page queues at most 5 measurements (ADR 0007's
   budget and places); what isn't measured says so. A ranked page is kept 30 seconds. Looks and pages stop at 60% of a day's budget; the
   rest is for baskets and tokens about to be bought. *2026-12-26:* a page queues nothing: looking through a list is not asking about its
   assets (ADR 0007, point 1). An asset is measured when it is opened. *2026-12-27:* the catalog searches, filters and sorts over the whole list; a question about costs ranks
   every asset it names. What is kept is a buy's ranked rows, not pages: orders, filters and requests at the same time share them. A row that is
   shown is at most 30 seconds old, the order it stands in two minutes. On 1,500 assets with 4,500 tokens and 75 in the queue the first such
   question takes 0.95 s on a desktop and the next ones 5 ms (2026-12-27; the Raspberry Pi is slower, not measured).
10. **A stock's alternative is a token of the same share.** A new one that isn't is refused (`other_share`). One saved before stays in the
    basket, but the engine doesn't buy it when its ISIN, or its ticker and company, are known to be others, and the owner is warned.
    What can't be told apart is bought as before.
11. **An issuer's list describes its own tokens and changes nobody else's.** It never changes the class or issuer of a token known as
    something else. A second address for one symbol on a chain waits for a second source (a curated list), and so
    does a new symbol for a share the issuer already has a token of. A ranked token becomes a stock only when CoinGecko's id names that
    issuer. An entry without its ticker, ISIN or halt changes none of them, and its list counts as cut. More than 20 tokens newly
    "only taken back" in one read are not believed; the issuer's own halt always is. Words not known halt nothing and lift nothing.
    Each source is read again a day after its own full answer, or 6 hours after a try that failed or was cut.
    A new symbol for the same address in the issuer's own list renames the token. A token missing from two whole reads an hour or
    more apart is marked "not on the issuer's list any more" and the owner is told once, with the address the list has now if there
    is one; it blocks no buy, and the new address is never taken by itself (2026-12-22).

## Consequences

- Gold on Solana and BNB Chain has native options now (PAXG, XAUm), so a gold placement can recommend them without allowing bridged tokens.
- Tokens that can only be redeemed read as halted: a strategy that holds one stops buying it, with the issuer's halt as the reason.
- Ondo tokens on Solana get measured depth, so ADR 0004 can cut a buy larger than it. Before, there was nothing to cut by.
- Not offered, left to the owner: WTIC, STT, USDM1, closed or permissioned funds, and tokens whose address no issuer page confirms.
