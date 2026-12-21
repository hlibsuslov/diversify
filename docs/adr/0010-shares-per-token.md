# ADR 0010: A stock token counts as the shares its issuer's multiplier says

- Status: accepted
- Date: 2026-12-22
- Scope: `apps/server/src/tokens/catalog.ts` (`stockReference`), `chains/solana/driver.ts` (`getUiMultiplier`), `engine/buy-checks.ts`,
  `apps/web/src/lib/stocks.ts`
- Decided by the team; the owner delegated the question

## Context

The premium check divides a token's price by the shares it stands for. An Ondo token counted as 1 share and a bStock as at most 1, so
reinvested dividends read as a premium and held good buys back, and a token after a forward split could never be bought. The other
way round it was unsafe: after a reverse split one share is too many, and an overpriced token looked cheap (SOXSon is 0.10 of a share).

## Evidence (2026-12-21 23:30 to 2026-12-22 UTC)

- **Ondo's docs**: "The shares multiplier is the number of shares represented per token"; share price = raw price ÷ multiplier; on
  Solana the display multiplier doesn't change the on-chain balance ([guide](https://docs.ondo.finance/developer-guides/shares-multiplier-integration-guide.md),
  [pricing](https://docs.ondo.finance/ondo-stocks/token-and-quote-pricing.md)).
- **bStocks**: Binance says dividends and splits are applied through the multiplier and the tokens use Scaled UI Amount
  ([page](https://www.binance.com/en/learn/bstocks)); that standard keeps `balanceOf` raw ([BNB Chain](https://docs.bnbchain.org/developer-kit/scaled-ui-amount/)).
- **Chains**: all 487 Ondo mints carry `scaledUiAmountConfig`, from 0.0042 (ENLVon) to 10.04 (KLACon), 217 of them at 1, none with a
  change pending. `uiMultiplier()` of all 120 bStocks equals Binance's list.
- **Prices**: middle of a $100 buy and selling it back, in raw units, over the share price of the xStocks API:

| Token | Multiplier | Price / share price | Per share |
| --- | --- | --- | --- |
| SPYon (Solana) | 1.0118 | 1.0116 | 0.9999 |
| TLTon | 1.0609 | 1.0607 | 0.9997 |
| PFEon | 1.0718 | 1.0715 | 0.9997 |
| EWYon | 1.0934 | 1.0934 | 1.0000 |
| SOXXon | 3.0056 | 3.0049 | 0.9998 |
| KLACon | 10.0366 | 10.0027 | 0.9966 |
| SOXSon | 0.1017 | 0.1018 | 1.0014 |
| TSLAon (control) | 1 | 0.9998 | 0.9998 |
| EWTB (bStock) | 1.0869 | 1.0867 | 0.9999 |
| EWYB (bStock) | 1.1019 | 1.1042 | 1.0021 |
| SNDKB (bStock) | 8 | 8.0032 | 1.0004 |

All 20 Ondo tokens on Solana with a share price came out between 0.9966 and 1.0018 per share. Among bStocks, the 14 with a spread under
1% came out between 0.9981 and 1.0038; the others were too thin to tell.

## Decision

1. **Ondo on Solana** counts as the mint's multiplier, read with every check, so no stale figure is used when a change applies.
2. **bStocks** count as the multiplier of Binance's list, without the cap at 1.
3. **Ondo on EVM stays at 1.** Liquid tokens there follow the same ratio (TLTon on BNB Chain 1.0608), but the contracts have no
   `uiMultiplier()` and no documented source we can read without a key. After a reverse split (SOXSon, ETHAon, ENLVon) 1 is too many
   there; under a premium limit point 4 refuses those buys.
4. **A wrong ratio must not pass an overpriced buy.** Unreadable: one share, or the known part of a share. Above 20: one share. No floor,
   because a low ratio only holds back. A buy that comes out over 10% under the share price (or the last close, where that is the guard)
   is taken for a wrong share count, whatever the ratio: it is refused as a corporate action under every policy, and no other ratio is
   tried instead. So a forward split waits too until the share's price source follows, and so does a real drop of over 10% since the
   last close.
5. **Changes wait.** Buys stop from 2 hours before a known change to 2 hours after it; for 24 hours after a move over 5% (Ondo's guide
   accepts moves up to 5% unattended). A change counts from the mint's own time, or from when it is seen if nothing dates it. A last
   close older than a change that applied is not used. An announced change waits beside a running one and is dropped when cancelled.
   Binance's list is read every 5 minutes, so there a change can go unseen that long.

Premium limits, token amounts and the books are untouched: the ratio is used only to compare prices.
