import { useSyncExternalStore } from "react";
import { CHAINS, readStored, type ChainKey } from "@diversify/shared";

/**
 * What the Home screen shows, in which order and how wide. It lives in this browser's localStorage, so a layout
 * follows the person who set it up and never touches the server.
 */

export type WidgetSize = "compact" | "wide";

/** Sizes each block supports. The first one is what the block gets when it is added. */
export const WIDGET_SIZES = {
  status: ["wide"],
  deposits: ["compact", "wide"],
  holdings: ["compact", "wide"],
  strategies: ["compact", "wide"],
  recent: ["compact", "wide"],
  network: ["wide", "compact"],
  gas: ["compact", "wide"],
  watchlist: ["compact", "wide"],
  buysChart: ["compact", "wide"],
  pots: ["compact", "wide"],
  nextBuys: ["compact", "wide"],
  feeSpend: ["compact", "wide"],
  movers: ["compact", "wide"],
} as const satisfies Record<string, readonly WidgetSize[]>;

export type WidgetId = keyof typeof WIDGET_SIZES;
export const WIDGET_IDS = Object.keys(WIDGET_SIZES) as WidgetId[];

export const sizesOf = (id: WidgetId): readonly WidgetSize[] => WIDGET_SIZES[id];
const defaultSize = (id: WidgetId): WidgetSize => sizesOf(id)[0] ?? "compact";

export interface LayoutItem {
  id: WidgetId;
  size: WidgetSize;
}
export interface HomeLayout {
  v: 1;
  items: LayoutItem[];
}

/** Today's Home: the numbers, then two columns that alternate left and right, then the network line. */
export const DEFAULT_LAYOUT: HomeLayout = {
  v: 1,
  items: [
    { id: "status", size: "wide" },
    { id: "deposits", size: "compact" },
    { id: "holdings", size: "compact" },
    { id: "strategies", size: "compact" },
    { id: "recent", size: "compact" },
    { id: "network", size: "wide" },
  ],
};

export interface WatchToken {
  chain: ChainKey;
  address: string;
}
export interface Watchlist {
  v: 1;
  tokens: WatchToken[];
}
export const MAX_WATCHED = 12;

// ---------- storage ----------

function createStore<T>(key: string, fallback: T, parse: (raw: unknown) => T | null) {
  let value: T | undefined;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());

  function load(): T {
    try {
      const raw = readStored(localStorage, key);
      if (raw !== null) return parse(JSON.parse(raw)) ?? fallback;
    } catch {
      /* storage blocked or the saved text is damaged: start from the default */
    }
    return fallback;
  }

  return {
    get: (): T => (value ??= load()),
    set(next: T) {
      value = next;
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* storage blocked: the choice still applies until the page is closed */
      }
      notify();
    },
    reset() {
      value = fallback;
      try {
        localStorage.removeItem(key);
      } catch {
        /* nothing saved, nothing to remove */
      }
      notify();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      // Another tab changed it: read it again.
      const onStorage = (e: StorageEvent) => {
        if (e.key !== key && e.key !== null) return;
        value = undefined;
        listener();
      };
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", onStorage);
      };
    },
  };
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;

/** Unknown blocks are dropped and repeated ones kept once, so an old or hand-edited value never breaks Home. */
function parseLayout(raw: unknown): HomeLayout | null {
  if (!isRecord(raw) || raw.v !== 1 || !Array.isArray(raw.items)) return null;
  const seen = new Set<WidgetId>();
  const items: LayoutItem[] = [];
  for (const entry of raw.items as unknown[]) {
    if (!isRecord(entry) || typeof entry.id !== "string" || !(entry.id in WIDGET_SIZES)) continue;
    const id = entry.id as WidgetId;
    if (seen.has(id)) continue;
    seen.add(id);
    const sizes = sizesOf(id);
    items.push({ id, size: sizes.find((s) => s === entry.size) ?? defaultSize(id) });
  }
  return { v: 1, items };
}

function parseWatchlist(raw: unknown): Watchlist | null {
  if (!isRecord(raw) || raw.v !== 1 || !Array.isArray(raw.tokens)) return null;
  const seen = new Set<string>();
  const tokens: WatchToken[] = [];
  for (const entry of raw.tokens as unknown[]) {
    if (!isRecord(entry) || typeof entry.chain !== "string" || typeof entry.address !== "string") continue;
    if (!(entry.chain in CHAINS) || entry.address.length < 20) continue;
    const id = `${entry.chain}:${entry.address.toLowerCase()}`;
    if (seen.has(id) || tokens.length >= MAX_WATCHED) continue;
    seen.add(id);
    tokens.push({ chain: entry.chain as ChainKey, address: entry.address });
  }
  return { v: 1, tokens };
}

const layoutStore = createStore<HomeLayout>("diversify-home-layout", DEFAULT_LAYOUT, parseLayout);
const watchStore = createStore<Watchlist>("diversify-home-watchlist", { v: 1, tokens: [] }, parseWatchlist);

// ---------- layout ----------

export function useHomeLayout(): LayoutItem[] {
  return useSyncExternalStore(layoutStore.subscribe, layoutStore.get).items;
}

const edit = (change: (items: LayoutItem[]) => LayoutItem[]) => layoutStore.set({ v: 1, items: change(layoutStore.get().items) });

export function moveWidget(id: WidgetId, by: -1 | 1): void {
  edit((items) => {
    const from = items.findIndex((x) => x.id === id);
    const to = from + by;
    const a = items[from];
    const b = items[to];
    if (!a || !b) return items;
    const next = [...items];
    next[from] = b;
    next[to] = a;
    return next;
  });
}

/** A new block joins the other compact ones, so the network line stays at the bottom. */
export function addWidget(id: WidgetId): void {
  edit((items) => {
    if (items.some((x) => x.id === id)) return items;
    const item: LayoutItem = { id, size: defaultSize(id) };
    if (item.size === "wide") return [...items, item];
    const lastCompact = items.findLastIndex((x) => x.size === "compact");
    return lastCompact < 0 ? [...items, item] : [...items.slice(0, lastCompact + 1), item, ...items.slice(lastCompact + 1)];
  });
}

export const removeWidget = (id: WidgetId): void => edit((items) => items.filter((x) => x.id !== id));

export const resizeWidget = (id: WidgetId, size: WidgetSize): void =>
  edit((items) => items.map((x) => (x.id === id && sizesOf(id).includes(size) ? { ...x, size } : x)));

export const resetLayout = (): void => layoutStore.reset();

export const isDefaultLayout = (items: LayoutItem[]): boolean =>
  items.length === DEFAULT_LAYOUT.items.length && items.every((x, i) => x.id === DEFAULT_LAYOUT.items[i]?.id && x.size === DEFAULT_LAYOUT.items[i]?.size);

// ---------- arrangement ----------

export type Placement = "left" | "right" | "full";

export type Block = { kind: "full"; item: LayoutItem } | { kind: "columns"; left: LayoutItem[]; right: LayoutItem[] };

/**
 * Wide blocks take the full width. A run of compact blocks between them is dealt out left, right, left, right,
 * so the list order reads like the page. A compact block with nobody beside it also takes the full width.
 */
export function arrange(items: LayoutItem[]): Block[] {
  const blocks: Block[] = [];
  let run: LayoutItem[] = [];
  const flush = () => {
    const [only] = run;
    if (run.length === 1 && only) blocks.push({ kind: "full", item: only });
    else if (run.length > 1) blocks.push({ kind: "columns", left: run.filter((_, i) => i % 2 === 0), right: run.filter((_, i) => i % 2 === 1) });
    run = [];
  };
  for (const item of items) {
    if (item.size === "wide") {
      flush();
      blocks.push({ kind: "full", item });
    } else run.push(item);
  }
  flush();
  return blocks;
}

export function placements(items: LayoutItem[]): Map<WidgetId, Placement> {
  const map = new Map<WidgetId, Placement>();
  for (const block of arrange(items)) {
    if (block.kind === "full") map.set(block.item.id, "full");
    else {
      for (const x of block.left) map.set(x.id, "left");
      for (const x of block.right) map.set(x.id, "right");
    }
  }
  return map;
}

// ---------- watchlist ----------

export function useWatchlist(): WatchToken[] {
  return useSyncExternalStore(watchStore.subscribe, watchStore.get).tokens;
}

const sameToken = (a: WatchToken, b: WatchToken) => a.chain === b.chain && a.address.toLowerCase() === b.address.toLowerCase();

export function watchToken(token: WatchToken): void {
  const { tokens } = watchStore.get();
  if (tokens.length >= MAX_WATCHED || tokens.some((x) => sameToken(x, token))) return;
  watchStore.set({ v: 1, tokens: [...tokens, token] });
}

export const unwatchToken = (token: WatchToken): void => watchStore.set({ v: 1, tokens: watchStore.get().tokens.filter((x) => !sameToken(x, token)) });
