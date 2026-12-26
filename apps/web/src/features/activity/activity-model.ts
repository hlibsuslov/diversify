import { CHAINS, type ActivityTrace, type AddressBookEntry, type ChainKey, type DestinationIcon, type HistoryNames } from "@diversify/shared";

/**
 * Pure rules of the Activity feed: who an address belongs to, and which day an entry falls on. Kept apart from the rows so
 * they can be tested without rendering.
 */

/** The other side of a movement, named from the owner's own data only: never a guessed name. */
export type Party =
  | { kind: "destination"; label: string; icon: DestinationIcon | null; address: string }
  | { kind: "wallet"; label: string; walletId: string; address: string }
  | { kind: "unknown"; address: string };

/** A wallet as the history names it: it may be removed. */
type NamedWallet = HistoryNames["wallets"][number];

export interface PartyBook {
  addressBook: readonly AddressBookEntry[];
  wallets: readonly NamedWallet[];
}

/** EVM addresses are case-insensitive (checksum casing is cosmetic); Solana's base58 is not, so it must match exactly. */
export function sameAddress(chain: ChainKey, a: string, b: string): boolean {
  return CHAINS[chain].kind === "solana" ? a === b : a.toLowerCase() === b.toLowerCase();
}

/**
 * Names an address on a chain: the owner's address-book entry first (the name and mark chosen for it as a destination, even
 * when it is also watched as a wallet), then one of the owner's wallets, else the bare address. An entry saved for another
 * network is not used: the same hex string can be someone else's contract there.
 */
export function resolveParty(chain: ChainKey, address: string, book: PartyBook): Party {
  const entry = book.addressBook.find((e) => e.chain === chain && sameAddress(chain, e.address, address));
  if (entry) return { kind: "destination", label: entry.label, icon: entry.icon ?? null, address: entry.address };
  const wallet = book.wallets.find((w) => w.chain === chain && sameAddress(chain, w.address, address));
  if (wallet) return { kind: "wallet", label: wallet.label, walletId: wallet.id, address: wallet.address };
  return { kind: "unknown", address };
}

/** Names for the ids and addresses a feed entry carries. */
export interface Lookups {
  wallet: (id: string | null) => NamedWallet | undefined;
  /** A strategy's name; one whose history was erased reads as deleted. */
  strategy: (id: string | null) => string | undefined;
  party: (chain: ChainKey, address: string) => Party;
}

// ---------------------------------------------------------------- technical details

/** One on-chain transaction behind an entry, for the collapsed technical part of the details. */
export interface TxRef {
  key: string;
  kind: "deposit" | "buy" | "gas" | "transfer";
  chain: ChainKey;
  hash: string;
  /** The token it is about (bought, deposited or sent), to name the line. */
  asset: string | null;
}

/** Every transaction of a batch in the order money moved: deposits, then each buy followed by its transfer. Test deposits have none. */
export function traceTransactions(trace: ActivityTrace): TxRef[] {
  const refs: TxRef[] = [];
  const seen = new Set<string>();
  const add = (ref: TxRef) => {
    if (seen.has(ref.hash)) return;
    seen.add(ref.hash);
    refs.push(ref);
  };
  for (const s of trace.sources) {
    const d = s.deposit;
    if (d && !d.simulated) add({ key: `d:${d.id}`, kind: "deposit", chain: d.chain, hash: d.txHash, asset: d.asset });
  }
  for (const leg of trace.legs) {
    const ex = leg.execution;
    if (ex.txHash) add({ key: `x:${ex.id}`, kind: ex.kind === "gas_topup" ? "gas" : "buy", chain: ex.chain, hash: ex.txHash, asset: ex.assetOut });
    const fwd = leg.delivery.execution;
    if (fwd?.txHash) add({ key: `x:${fwd.id}`, kind: "transfer", chain: fwd.chain, hash: fwd.txHash, asset: fwd.assetIn });
  }
  return refs;
}

// ---------------------------------------------------------------- days

/** The calendar day of a moment in a time zone, as YYYY-MM-DD. */
export function dayKey(iso: string, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Whole days from `a` to `b` (both YYYY-MM-DD), so "yesterday" holds across a daylight-saving change. */
function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export type DayName = { kind: "today" } | { kind: "yesterday" } | { kind: "date"; withYear: boolean };

/** How a day header names its day: Today, Yesterday, or the date (with the year once it is not this year). */
export function dayName(key: string, now: Date, timeZone?: string): DayName {
  const today = dayKey(now.toISOString(), timeZone);
  const diff = daysBetween(key, today);
  if (diff === 0) return { kind: "today" };
  if (diff === 1) return { kind: "yesterday" };
  return { kind: "date", withYear: key.slice(0, 4) !== today.slice(0, 4) };
}

export interface DayGroup<T> {
  key: string;
  items: T[];
}

/** Splits a newest-first list into days, in the order the days first appear, keeping the list's order inside each day. */
export function groupByDay<T>(items: readonly T[], at: (item: T) => string, timeZone?: string): DayGroup<T>[] {
  const groups = new Map<string, DayGroup<T>>();
  for (const item of items) {
    const key = dayKey(at(item), timeZone);
    const group = groups.get(key);
    if (group) group.items.push(item);
    else groups.set(key, { key, items: [item] });
  }
  return [...groups.values()];
}
