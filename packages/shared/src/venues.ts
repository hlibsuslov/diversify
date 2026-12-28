/**
 * Venues whose price is only read: no setting makes the engine buy through them, because it has no way to (docs/design/liquidity-providers.md,
 * phase 1). A venue the owner can turn on (KyberSwap, Jupiter's orders, the Uniswap API) is not one of them, whether it is on or off.
 *
 * What follows from it, everywhere: such a price is never `executable`, never decides a size's status, never makes a token "available", and
 * its outage says nothing about a token, because nobody could have bought there anyway.
 */
export const COW_VENUE = "cow";

export const PRICE_ONLY_VENUES: Readonly<Record<string, { name: string }>> = {
  [COW_VENUE]: { name: "CoW Protocol" },
};

export const isPriceOnly = (venue: string): boolean => Object.hasOwn(PRICE_ONLY_VENUES, venue);
