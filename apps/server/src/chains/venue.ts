import type { SwapQuote } from "./types.ts";

/**
 * Execution venues beyond a chain's pinned route (Jupiter's /order on Solana, the Uniswap Trading API and KyberSwap on Ethereum and BNB
 * Chain): the owner's setting for one, where a venue says why it was not used, and how its quote is weighed against the pinned route's.
 */

export interface VenueSetting {
  enabled: boolean;
  /** How much more the venue must pay than the pinned route (basis points of the pinned route's output) to be used. */
  minAdvantageBps: number;
}
export type VenueLog = (level: "info" | "warn", code: string, message: string, data?: Record<string, unknown>) => void;

export const VENUE_OFF: VenueSetting = { enabled: false, minAdvantageBps: 0 };

/**
 * A venue could not answer (an outage, a timeout, a rate limit): not a statement about the token. When the pinned route has nothing either,
 * this is what the buy fails with, so it is retried later and a measurement reads "not measured" instead of "no route".
 */
export class VenueUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "VenueUnavailableError";
  }
}

/** `candidate` pays more than `base` by at least `marginBps` of `base` (never equal output, even at a margin of zero). */
export function beatsBy(candidate: bigint, base: bigint, marginBps: number): boolean {
  return candidate > base && candidate * 10_000n >= base * BigInt(10_000 + marginBps);
}

/**
 * What a quote leaves after its network fee, in the output's base units. `outPerNative` (SwapQuoteRequest) prices the fee; without it, or
 * for a quote that doesn't know its fee, the output alone.
 */
export function netOut(q: Pick<SwapQuote, "expectedOut" | "gasEstimate">, outPerNative: number | undefined): bigint {
  return q.gasEstimate === null ? q.expectedOut : q.expectedOut - feeInOut(q.gasEstimate, outPerNative);
}
export function feeInOut(fee: bigint, outPerNative: number | undefined): bigint {
  return outPerNative === undefined || !Number.isFinite(outPerNative) ? 0n : BigInt(Math.round(Number(fee) * outPerNative));
}

/** The name `excludeVenues` leaves a quote's source out by. */
export const venueOf = (q: Pick<SwapQuote, "dex" | "venue">): string => q.venue ?? q.dex;

/**
 * The quote to buy through when venues were asked alongside the pinned route. A venue's quote needs its margin; when the pinned route could
 * not quote at all (an Ondo token Metis cannot route) any quote of a venue will do; among the venues' quotes that qualify the one paying most
 * wins (the earlier venue on a tie). When nothing qualifies the pinned route's own error is the one to raise, since that is what every other
 * caller of the pinned route would have seen, unless a venue was merely unavailable: then that is the error, because the token may well be
 * buyable and nothing has proved otherwise.
 */
export function chooseAmong(
  pinned: PromiseSettledResult<SwapQuote>,
  venues: { result: PromiseSettledResult<SwapQuote | null>; marginBps: number }[],
  outPerNative?: number,
): SwapQuote {
  // Fees count only when every quote compared knows its own: one unknown fee must not make its quote look cheaper.
  const known = [
    ...(pinned.status === "fulfilled" ? [pinned.value] : []),
    ...venues.flatMap((v) => (v.result.status === "fulfilled" && v.result.value ? [v.result.value] : [])),
  ].every((q) => q.gasEstimate !== null);
  const net = (q: SwapQuote) => (known ? netOut(q, outPerNative) : q.expectedOut);
  const quotes = venues.flatMap((v) => (v.result.status === "fulfilled" && v.result.value ? [{ quote: v.result.value, marginBps: v.marginBps }] : []));
  if (pinned.status === "rejected") {
    const best = quotes.reduce<SwapQuote | null>((b, q) => (b === null || net(q.quote) > net(b) ? q.quote : b), null);
    if (best) return best;
    const unavailable = venues.find((v) => v.result.status === "rejected" && v.result.reason instanceof VenueUnavailableError);
    throw unavailable && unavailable.result.status === "rejected" ? unavailable.result.reason : pinned.reason;
  }
  let best = pinned.value;
  for (const { quote, marginBps } of quotes) if (beatsBy(net(quote), net(pinned.value), marginBps) && net(quote) > net(best)) best = quote;
  return best;
}

/** One venue beside the pinned route: see chooseAmong. */
export function chooseQuote(pinned: PromiseSettledResult<SwapQuote>, venue: PromiseSettledResult<SwapQuote | null>, marginBps: number): SwapQuote {
  return chooseAmong(pinned, [{ result: venue, marginBps }]);
}
