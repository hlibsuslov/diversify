import type { AddressBookEntry, ChainKey } from "@diversify/shared";

/** The forward address a saved strategy already has, and the chain it sends on. */
export interface SavedForward {
  address: string;
  chain: ChainKey | undefined;
}

/**
 * Whether purchases on `chain` may be sent to `address`: it is in the address book for that very chain, or it is the strategy's
 * own saved forward address on that same chain (kept even when the book no longer lists it). An address from another chain,
 * or any address while the chain is unknown, never passes.
 */
export function forwardAllowed(
  address: string,
  chain: ChainKey | undefined,
  book: readonly Pick<AddressBookEntry, "address" | "chain">[],
  saved?: SavedForward,
): boolean {
  const to = address.trim();
  if (!chain || !to) return false;
  if (saved && saved.chain === chain && saved.address.trim() === to) return true;
  return book.some((e) => e.chain === chain && e.address === to);
}

/** The forward address the form may keep: none once the strategy's chain is not the one it was picked on. */
export function forwardOnChain(forwardTo: string, pickedOn: ChainKey | undefined, chain: ChainKey | undefined): string {
  return forwardTo !== "" && pickedOn !== chain ? "" : forwardTo;
}
