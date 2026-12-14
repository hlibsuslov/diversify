import type { SwapQuote } from "./types.ts";

/**
 * Execution venues beyond a chain's pinned route (Jupiter's /order on Solana, the Uniswap Trading API on Ethereum and BNB Chain): the
 * owner's setting for one, where a venue says why it was not used, and how its quote is weighed against the pinned route's.
 */

export interface VenueSetting {
  enabled: boolean;
  /** How much more the venue must pay than the pinned route (basis points of the pinned route's output) to be used. */
  minAdvantageBps: number;
}
export type VenueLog = (level: "info" | "warn", code: string, message: string, data?: Record<string, unknown>) => void;

export const VENUE_OFF: VenueSetting = { enabled: false, minAdvantageBps: 0 };

/** `candidate` pays more than `base` by at least `marginBps` of `base` (never equal output, even at a margin of zero). */
export function beatsBy(candidate: bigint, base: bigint, marginBps: number): boolean {
  return candidate > base && candidate * 10_000n >= base * BigInt(10_000 + marginBps);
}

/**
 * The quote to buy through when a venue was asked alongside the pinned route. The venue's quote needs the margin; when the pinned route
 * could not quote at all (an Ondo token Metis cannot route) any quote of the venue will do; when neither can, the pinned route's own error
 * is the one to raise, since that is what every other caller of the pinned route would have seen.
 */
export function chooseQuote(pinned: PromiseSettledResult<SwapQuote>, venue: PromiseSettledResult<SwapQuote | null>, marginBps: number): SwapQuote {
  const alternative = venue.status === "fulfilled" ? venue.value : null;
  if (pinned.status === "rejected") {
    if (!alternative) throw pinned.reason;
    return alternative;
  }
  return alternative && beatsBy(alternative.expectedOut, pinned.value.expectedOut, marginBps) ? alternative : pinned.value;
}
