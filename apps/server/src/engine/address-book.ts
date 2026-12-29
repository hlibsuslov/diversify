import { normalizeAsset, type AddressBookEntry, type ChainKey } from "@diversify/shared";
import type { ExecutionRow, Store } from "../db/store.ts";
import { settleUnspent } from "./settlement.ts";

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

/**
 * Takes an address out of the book and cancels the withdrawals to it that are not signed yet, their money settled like any cancelled one's:
 * the executor would refuse them later anyway, one by one. One that never needed the book stays: to an own wallet, or confirmed with the
 * master password for that send alone (`confirmedTo`). Answers the cancelled ones.
 */
export function removeFromBook(store: Store, entry: AddressBookEntry): ExecutionRow[] {
  const { chain, address } = entry;
  return store.transaction(() => {
    store.setKv(
      BOOK_KEY,
      addressBook(store).filter((e) => e.id !== entry.id),
    );
    if (isAllowedTransferDestination(store, chain, address)) return [];
    const cancelled: ExecutionRow[] = [];
    for (const e of store.executionsByStatus(["pending", "held", "quoted"])) {
      if (e.kind !== "withdraw" || e.chain !== chain || !e.toAddress || normalizeAsset(chain, e.toAddress) !== address) continue;
      if (e.params.confirmedTo === e.toAddress) continue;
      const moved = store.transitionExecution(e.id, [e.status], {
        status: "cancelled",
        error: "Cancelled: the recipient was removed from the address book",
        nextAttemptAt: 0,
      });
      if (!moved) continue;
      settleUnspent(store, moved, "cancelled: the recipient was removed from the address book");
      cancelled.push(moved);
    }
    return cancelled;
  });
}
