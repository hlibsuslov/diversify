import { isPriceOnly, type VenueQuote } from "@diversify/shared";
import { UNBELIEVABLE_DISCOUNT_PCT } from "./buy-checks.ts";

/**
 * What a quote nothing is bought at may count as (docs/design/liquidity-providers.md, phase 1). It is shown beside the route the engine has,
 * so it must not look like a market where there is none: in the same minutes of 2026-12-28 such quotes for tokenized stocks lay between 0.3%
 * and 97% under the share's price (docs/research/2026-12-28-stock-routes.md).
 *
 * The answer is the quote, or the same line without its amount and with why: it pays further below our own price than a buy may
 * (`maxImpactBps`), or so far above it that one token can't be what we think. Without a price of ours a venue the owner can turn on keeps
 * its line, as before; a price-only venue's counts for nothing then, because no buy will ever test it.
 */
export function heldToOurPrice(quote: VenueQuote, usdIn: number, worthUsd: number | null, maxImpactBps: number): VenueQuote {
  if (quote.amountOut === null) return quote;
  const without = (error: string): VenueQuote => ({ ...quote, amountOut: null, priceImpactBps: null, error });
  if (worthUsd === null || !(usdIn > 0))
    return isPriceOnly(quote.source) ? without("a price only, and there is no price of ours to hold it against: not counted as a route") : quote;
  const costPct = (1 - worthUsd / usdIn) * 100;
  if (costPct > maxImpactBps / 100) return without(`pays ${costPct.toFixed(1)}% less than our own price of the token: not counted as a route`);
  if (costPct < UNBELIEVABLE_DISCOUNT_PCT) return without(`pays ${(-costPct).toFixed(1)}% more than our own price of the token, which can't be right`);
  return quote;
}

/** In a sentence about a token the engine's own route has nothing for: what another venue's quote is good for. */
export function quotesItHow(quote: VenueQuote): string {
  if (isPriceOnly(quote.source))
    return quote.verified === false
      ? "a price only, not verified by the venue: nothing can be bought there from here"
      : "a price only: nothing can be bought there from here";
  return quote.executable ? "executable with the venue on, when the wallet is funded" : "not executable here";
}
