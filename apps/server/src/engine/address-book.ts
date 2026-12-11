import { normalizeAsset, type AddressBookEntry, type ChainKey } from "@diversify/shared";
import type { Store } from "../db/store.ts";

export const BOOK_KEY = "addressBook";

/** The owner-managed allowlist of addresses that funds may be sent to (forwards, withdrawals). */
export function addressBook(store: Store): AddressBookEntry[] {
  return store.getKv<AddressBookEntry[]>(BOOK_KEY) ?? [];
}

export function inAddressBook(store: Store, chain: ChainKey, address: string): boolean {
  const a = normalizeAsset(chain, address);
  return addressBook(store).some((e) => e.chain === chain && e.address === a);
}

/**
 * Another wallet of this server on the same chain whose key the vault holds. Watch-only wallets do NOT count: they
 * can be added without the master password, so treating them as "own" would let a stolen session route funds out.
 */
export function isOwnWallet(store: Store, chain: ChainKey, address: string): boolean {
  const a = normalizeAsset(chain, address);
  return store
    .listWallets()
    .some((w) => w.chain === chain && w.enabled && w.secret !== null && w.keySource !== "watch" && normalizeAsset(chain, w.address) === a);
}

/** Where a manual transfer may go: the owner's address book, or one of the server's own wallets. */
export function isAllowedTransferDestination(store: Store, chain: ChainKey, address: string): boolean {
  return inAddressBook(store, chain, address) || isOwnWallet(store, chain, address);
}
