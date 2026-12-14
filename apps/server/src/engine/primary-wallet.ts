import { CHAINS, normalizeAsset, type ChainKey } from "@diversify/shared";
import type { Store } from "../db/store.ts";
import { addressBook, inAddressBook, isOwnWallet } from "./address-book.ts";

/**
 * The owner's primary wallet per chain: where money goes back when a strategy is closed with "return", and the first choice
 * when sending. Set only by the owner (a wallet of this installation or an address of the address book); never assumed from
 * a derivation index. Changing it changes no plan made before: a withdrawal keeps the recipient it was created with.
 *
 * Kept in settings (primary:<chain>): { kind, walletId | address, setAt }.
 */

export interface PrimaryWallet {
  chain: ChainKey;
  kind: "wallet" | "address";
  walletId: string | null;
  address: string;
  label: string | null;
  setAt: string;
}

/**
 * Addresses nothing should be sent to in an ordinary withdrawal: the zero address, well-known burn addresses, and Solana's
 * system and token programs (a transfer there is lost or refused). Compared after normalization.
 */
const BLOCKED: Record<"evm" | "solana", string[]> = {
  evm: [
    "0x0000000000000000000000000000000000000000",
    "0x000000000000000000000000000000000000dead",
    "0xdead000000000000000042069420694206942069",
    "0x0000000000000000000000000000000000000001",
  ],
  solana: [
    "11111111111111111111111111111111",
    "1nc1nerator11111111111111111111111111111111",
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    "So11111111111111111111111111111111111111112",
    "ComputeBudget111111111111111111111111111111",
    "SysvarRent111111111111111111111111111111111",
  ],
};

export function isBlockedAddress(chain: ChainKey, address: string): boolean {
  // The simulator chain uses EVM-style addresses: it is checked like one.
  const list = CHAINS[chain].kind === "solana" ? BLOCKED.solana : BLOCKED.evm;
  const a = normalizeAsset(chain, address);
  return list.some((b) => normalizeAsset(chain, b) === a);
}

const key = (chain: ChainKey) => `primary:${chain}`;

export function getPrimary(store: Store, chain: ChainKey): PrimaryWallet | null {
  const p = store.getKv<Omit<PrimaryWallet, "chain" | "label">>(key(chain));
  if (!p) return null;
  const wallet = p.walletId ? store.getWallet(p.walletId) : null;
  // A wallet that was removed since leaves the setting pointing at its address: still shown, marked as an address.
  const label = wallet?.label ?? addressBook(store).find((e) => e.chain === chain && e.address === normalizeAsset(chain, p.address))?.label ?? null;
  return { chain, ...p, kind: wallet ? "wallet" : "address", walletId: wallet ? wallet.id : null, label };
}

export class PrimaryError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Sets the primary of a chain to one of this installation's wallets or an address-book address. Owner only (the route checks). */
export function setPrimary(store: Store, chain: ChainKey, target: { walletId: string } | { address: string }): PrimaryWallet {
  let walletId: string | null = null;
  let address: string;
  if ("walletId" in target) {
    const w = store.getWallet(target.walletId);
    if (!w || w.chain !== chain) throw new PrimaryError("bad_wallet", `No wallet with this id on ${CHAINS[chain].name}`);
    walletId = w.id;
    address = w.address;
  } else {
    address = normalizeAsset(chain, target.address);
    if (!inAddressBook(store, chain, address) && !isOwnWallet(store, chain, address)) {
      throw new PrimaryError("not_in_address_book", "Add the address to the address book first: the primary wallet is one you have confirmed");
    }
  }
  if (isBlockedAddress(chain, address)) throw new PrimaryError("blocked_address", "That is a zero, burn or system address");
  store.setKv(key(chain), { kind: walletId ? "wallet" : "address", walletId, address, setAt: new Date().toISOString() });
  return getPrimary(store, chain)!;
}

export function clearPrimary(store: Store, chain: ChainKey): void {
  store.db.prepare("DELETE FROM settings WHERE key = ?").run(key(chain));
}

/**
 * For a chain without a primary: the likeliest wallet, to be confirmed by the owner (never set by itself). A wallet with its key
 * here that no strategy runs on comes first (the first account of the recovery phrase before others); then the oldest one.
 */
export function suggestPrimary(store: Store, chain: ChainKey): { walletId: string; address: string; label: string; reason: string } | null {
  if (getPrimary(store, chain)) return null;
  const used = new Set(store.listStrategies().map((s) => s.walletId));
  const keyed = store.listWallets().filter((w) => w.chain === chain && w.enabled && w.secret !== null && w.role !== "vault");
  if (!keyed.length) return null;
  const free = keyed.filter((w) => !used.has(w.id));
  const pick = free[0] ?? keyed[0]!;
  return {
    walletId: pick.id,
    address: pick.address,
    label: pick.label,
    reason: used.has(pick.id) ? "the oldest wallet with its key here" : "a wallet with its key here that no strategy runs on",
  };
}
