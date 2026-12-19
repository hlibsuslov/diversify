/**
 * What the token picker dialog shows, as plain data: which query each quick section asks, the chain's coin shown first,
 * a stock's issuers grouped under its ticker, the selection and the tokens added recently. No React here, so it is
 * tested on its own (test/token-picker.test.ts).
 */
import {
  CHAIN_STABLES,
  CHAINS,
  COMMODITY_TOKENS,
  ETF_TICKERS,
  matchTier,
  NATIVE,
  stockCompany,
  WRAPPED_NATIVE,
  type ChainKey,
  type KeyValueStorage,
  type Token,
  type TokenQuery,
  type WrappedNative,
} from "@diversify/shared";

export const PICKER_SECTIONS = ["all", "popular", "stocks", "stablecoins", "favorites", "recent"] as const;
export type PickerSection = (typeof PICKER_SECTIONS)[number];

/** "symbol" is shown as Name: a token's symbol is the name people search and sort by. */
export const PICKER_SORTS = ["rank", "liquidity", "symbol"] as const;
export type PickerSort = (typeof PICKER_SORTS)[number];

/** EVM addresses are case-insensitive; Solana mints are not. */
export const assetKey = (chain: ChainKey, address: string): string => (CHAINS[chain].kind === "solana" ? address : address.toLowerCase());

export interface PickerTokenRef {
  chain: ChainKey;
  address: string;
}

export const tokenRefKey = ({ chain, address }: PickerTokenRef): string => `${chain}:${assetKey(chain, address)}`;

/** Ranks exist only for tokens on real chains, and never for stocks: there the list falls back to liquidity. */
export function effectiveSort(sort: PickerSort, section: PickerSection, ranked: boolean): PickerSort {
  return sort === "rank" && (!ranked || section === "stocks") ? "liquidity" : sort;
}

/** "Top N only" applies to the lists the catalog draws up, not to the ones the owner made (favorites, recent). */
export const sectionUsesTrust = (section: PickerSection): boolean => section !== "favorites" && section !== "recent";

/**
 * The catalog query behind a section, or null for Recent, which this browser keeps. Every list asks for the picker
 * order (`relevance`): the closest matches first and a stock's issuers next to each other.
 */
export function sectionQuery(
  section: PickerSection,
  opts: { chain: ChainKey; q: string; sort: PickerSort; trusted: boolean; ranked: boolean; limit: number; held?: readonly string[] },
): Omit<Partial<TokenQuery>, "offset"> | null {
  if (section === "recent") return null;
  const onlyTrusted = opts.ranked && opts.trusted && sectionUsesTrust(section);
  return {
    chain: opts.chain,
    ...(opts.q && { q: opts.q }),
    ...(section === "popular" && { assetClass: "crypto" as const, ...(opts.ranked ? { trusted: true } : { verified: true }) }),
    ...(section === "stocks" && { assetClass: "stock" as const }),
    ...(section === "stablecoins" && { stablecoin: true }),
    ...(section === "favorites" && { favorite: true }),
    ...(onlyTrusted && section !== "popular" && { trusted: true }),
    ...(opts.q && opts.held?.length && { held: [...opts.held] }),
    relevance: true,
    sort: effectiveSort(opts.sort, section, opts.ranked),
    limit: opts.limit,
  };
}

/** The chain's coin, which a basket holds as its wrapped token. */
export interface NativeMatch extends WrappedNative {
  /** "BNB", "ETH". */
  coin: string;
}

/**
 * The chain's coin when the search spells it ("bnb", "bn"): shown first and added as its wrapped token. EVM chains
 * only: on Solana the engine's swaps unwrap wSOL into SOL, so a basket can't hold SOL that way (see WRAPPED_NATIVE).
 */
export function nativeMatch(chain: ChainKey, q: string): NativeMatch | null {
  const wrapped = WRAPPED_NATIVE[chain];
  const text = q.trim().toLowerCase();
  if (!wrapped || !text) return null;
  const coin = CHAINS[chain].nativeSymbol;
  return coin.toLowerCase().startsWith(text) ? { ...wrapped, coin } : null;
}

/**
 * The chain's coin itself (NATIVE), for places that move the coin rather than buy it (send, a simulated deposit):
 * offered first with no search, or when the search spells it. Works on every chain, Solana included.
 */
export function coinMatch(chain: ChainKey, q: string): NativeMatch | null {
  const coin = CHAINS[chain].nativeSymbol;
  const text = q.trim().toLowerCase();
  return !text || coin.toLowerCase().startsWith(text) ? { address: NATIVE, symbol: coin, coin } : null;
}

export type PickerEntry =
  /** The chain's coin; `token` is its wrapped token when the catalog has it at hand. */
  | { kind: "native"; key: string; native: NativeMatch; token: Token | null }
  | { kind: "token"; key: string; token: Token }
  /** Two or more issuers of one stock, in the order the catalog gave them. */
  | { kind: "stock"; key: string; ticker: string; company: string | null; tokens: Token[] };

/** One row a person can pick: the coin or a token, in the order they are shown. */
export interface PickerOption {
  key: string;
  address: string;
  symbol: string;
  chain?: ChainKey;
}

/**
 * Turns catalog rows into what the list shows: the coin first when the search asks for it (in place of its wrapped
 * token), every stock's issuers under one heading at the place of the first of them, and each token once (offset
 * paging can repeat a row when the catalog changes between pages). `exclude` drops tokens another list already shows.
 */
export function buildEntries(
  items: readonly Token[],
  opts: { native?: NativeMatch | null; exclude?: ReadonlySet<string>; acrossChains?: boolean } = {},
): PickerEntry[] {
  const seen = new Set(opts.exclude);
  const entries: PickerEntry[] = [];
  const groups = new Map<string, Extract<PickerEntry, { kind: "stock" }>>();
  const native = opts.native ?? null;
  let wrapped: Token | null = null;
  for (const token of items) {
    const key = opts.acrossChains ? tokenRefKey(token) : assetKey(token.chain, token.address);
    if (seen.has(key)) continue;
    seen.add(key);
    if (native && key === native.address) {
      wrapped = token;
      continue;
    }
    if (token.assetClass === "stock" && token.stock) {
      const ticker = token.stock.ticker.toUpperCase();
      const groupKey = `stock:${token.chain}:${ticker}`;
      const group = groups.get(groupKey);
      if (group) group.tokens.push(token);
      else {
        const created = { kind: "stock" as const, key: groupKey, ticker, company: stockCompany(ticker), tokens: [token] };
        groups.set(groupKey, created);
        entries.push(created);
      }
      continue;
    }
    entries.push({ kind: "token", key, token });
  }
  // A stock from one issuer is a plain row.
  const shaped = entries.map(
    (e): PickerEntry =>
      e.kind === "stock" && e.tokens.length === 1
        ? { kind: "token", key: opts.acrossChains ? tokenRefKey(e.tokens[0]!) : e.tokens[0]!.address, token: e.tokens[0]! }
        : e,
  );
  if (native && !opts.exclude?.has(native.address)) shaped.unshift({ kind: "native", key: `native:${native.address}`, native, token: wrapped });
  return shaped;
}

/** The rows a person can pick, in the order shown: keyboard navigation walks this list. */
export function optionsOf(entries: readonly PickerEntry[], includeChain = false): PickerOption[] {
  return entries.flatMap((e): PickerOption[] => {
    if (e.kind === "native") return [{ key: e.key, address: e.native.address, symbol: e.native.coin }];
    if (e.kind === "token") return [{ key: e.key, address: e.token.address, symbol: e.token.symbol, ...(includeChain && { chain: e.token.chain }) }];
    return e.tokens.map((t) => ({ key: t.address, address: t.address, symbol: t.symbol, ...(includeChain && { chain: t.chain }) }));
  });
}

/** What the owner picks first (docs/ASSET_PLACEMENT.md): the list is grouped by it, in this order. */
export const PICKER_KINDS = ["crypto", "stablecoin", "stock", "etf", "commodity"] as const;
export type PickerKind = (typeof PICKER_KINDS)[number];

/**
 * A token's kind. Stablecoins as the catalog's stablecoin filter has them (the chain's own, or tagged so by a list); metals only
 * by the issuer's published address, never by symbol (look-alikes abound).
 */
export function tokenKind(token: Pick<Token, "chain" | "address" | "assetClass" | "stock" | "tags">): PickerKind {
  if (token.assetClass === "stock") return token.stock && ETF_TICKERS.has(token.stock.ticker.toUpperCase()) ? "etf" : "stock";
  const key = assetKey(token.chain, token.address);
  if (COMMODITY_TOKENS.some((c) => c.chain === token.chain && assetKey(c.chain, c.address) === key)) return "commodity";
  if (token.tags.includes("stablecoin") || CHAIN_STABLES[token.chain].some((s) => assetKey(token.chain, s.address) === key)) return "stablecoin";
  return "crypto";
}

/** Who issues the token, when that tells tokens of one asset apart: a stock's issuer, a metal's (by its published address). */
export function tokenIssuer(token: Pick<Token, "chain" | "address" | "stock">): string | null {
  if (token.stock) return token.stock.provider;
  const key = assetKey(token.chain, token.address);
  return COMMODITY_TOKENS.find((c) => c.chain === token.chain && assetKey(c.chain, c.address) === key)?.issuer ?? null;
}

const entryKind = (e: PickerEntry): PickerKind =>
  e.kind === "native" ? "crypto" : e.kind === "token" ? tokenKind(e.token) : e.tokens[0] ? tokenKind(e.tokens[0]) : "stock";

/** The list under one heading per kind, in PICKER_KINDS order; within a kind the catalog's order stays. Empty kinds are left out. */
export function groupByKind(entries: readonly PickerEntry[]): { kind: PickerKind; entries: PickerEntry[] }[] {
  const by = new Map<PickerKind, PickerEntry[]>();
  for (const e of entries) {
    const kind = entryKind(e);
    const list = by.get(kind);
    if (list) list.push(e);
    else by.set(kind, [e]);
  }
  return PICKER_KINDS.flatMap((kind) => {
    const list = by.get(kind);
    return list ? [{ kind, entries: list }] : [];
  });
}

/**
 * What the list shows under which heading. Only everything at once, with no search, is grouped by kind: a search ranks the closest
 * match first (Enter picks it), and grouping would put a looser match of another kind above it.
 */
export function pickerGroups(entries: PickerEntry[], opts: { section: PickerSection; q: string }): { kind: PickerKind | null; entries: PickerEntry[] }[] {
  return opts.section === "all" && !opts.q.trim() ? groupByKind(entries) : [{ kind: null, entries }];
}

/** Search the lists the catalog does not draw up (Recent) the way the catalog searches (matchTier in token-rank.ts). */
export function matchesText(token: Pick<Token, "chain" | "symbol" | "name" | "address" | "stock">, q: string): boolean {
  return !q.trim() || matchTier(token, q) !== null;
}

/**
 * Picks or unpicks a token. A token already in the basket can't be picked again, and no more can be picked than the
 * basket has room for. Addresses are kept as given, in the order they were picked.
 */
export function toggleSelection<T extends PickerTokenRef>(selected: readonly T[], token: T, opts: { taken: ReadonlySet<string>; room: number }): T[] {
  const key = tokenRefKey(token);
  if (opts.taken.has(key)) return [...selected];
  if (selected.some((item) => tokenRefKey(item) === key)) return selected.filter((item) => tokenRefKey(item) !== key);
  return selected.length >= opts.room ? [...selected] : [...selected, token];
}

const RECENT_KEY = "diversify-recent-tokens";
export const MAX_RECENT = 12;

function readAllRecent(storage: KeyValueStorage): Partial<Record<ChainKey, string[]>> {
  try {
    const raw = storage.getItem(RECENT_KEY);
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Partial<Record<ChainKey, string[]>>) : {};
  } catch {
    // Damaged text or storage blocked: start over.
    return {};
  }
}

/** Tokens added to baskets on this chain from this browser, newest first. */
export function readRecent(storage: KeyValueStorage, chain: ChainKey): string[] {
  const list = readAllRecent(storage)[chain];
  return Array.isArray(list) ? list.filter((a): a is string => typeof a === "string").slice(0, MAX_RECENT) : [];
}

/** Remembers tokens just added, newest first, each once, at most MAX_RECENT per chain. */
export function rememberRecent(storage: KeyValueStorage, chain: ChainKey, addresses: readonly string[]): void {
  if (addresses.length === 0) return;
  const all = readAllRecent(storage);
  const keys = new Set(addresses.map((a) => assetKey(chain, a)));
  const next = [...[...addresses].reverse(), ...readRecent(storage, chain).filter((a) => !keys.has(assetKey(chain, a)))].slice(0, MAX_RECENT);
  try {
    storage.setItem(RECENT_KEY, JSON.stringify({ ...all, [chain]: next }));
  } catch {
    // Storage blocked or full: Recent stays as it was.
  }
}
