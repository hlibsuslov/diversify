import { useSyncExternalStore } from "react";
import { ChainKey, normalizeAsset, readStored } from "@diversify/shared";
import { readLayout, type HomeLayout, type LayoutItem } from "./layout-model";

/**
 * Home's layout and price watchlist live in this browser's localStorage, so they follow the person who set them up and
 * never touch the server. The rules of the layout itself are in layout-model.ts.
 */

export * from "./layout-model";

export interface WatchToken {
  chain: ChainKey;
  address: string;
}
export const watchTokenKey = (token: WatchToken): string => `${token.chain}:${normalizeAsset(token.chain, token.address)}`;
export interface Watchlist {
  v: 1;
  tokens: WatchToken[];
}
export const MAX_WATCHED = 12;

// ---------- storage ----------

function createStore<T>(key: string, read: (text: string | null) => T) {
  let value: T | undefined;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());

  function load(): T {
    try {
      return read(readStored(localStorage, key));
    } catch {
      /* storage blocked: start from the default */
      return read(null);
    }
  }

  return {
    get: (): T => (value ??= load()),
    /** False when the browser refused to store it: the value still applies until the page is closed. */
    set(next: T): boolean {
      value = next;
      let stored = true;
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        stored = false;
      }
      notify();
      return stored;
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

function parseWatchlist(raw: unknown): Watchlist | null {
  if (!isRecord(raw) || raw.v !== 1 || !Array.isArray(raw.tokens)) return null;
  const seen = new Set<string>();
  const tokens: WatchToken[] = [];
  for (const entry of raw.tokens as unknown[]) {
    if (!isRecord(entry) || typeof entry.chain !== "string" || typeof entry.address !== "string") continue;
    const chain = ChainKey.safeParse(entry.chain);
    if (!chain.success || entry.address.length < 20) continue;
    const token = { chain: chain.data, address: entry.address };
    const id = watchTokenKey(token);
    if (seen.has(id) || tokens.length >= MAX_WATCHED) continue;
    seen.add(id);
    tokens.push(token);
  }
  return { v: 1, tokens };
}

const EMPTY_WATCHLIST: Watchlist = { v: 1, tokens: [] };
function readWatchlist(text: string | null): Watchlist {
  if (text === null) return EMPTY_WATCHLIST;
  try {
    return parseWatchlist(JSON.parse(text)) ?? EMPTY_WATCHLIST;
  } catch {
    return EMPTY_WATCHLIST;
  }
}

const layoutStore = createStore<HomeLayout>("diversify-home-layout", readLayout);
const watchStore = createStore<Watchlist>("diversify-home-watchlist", readWatchlist);

// ---------- layout ----------

export function useHomeLayoutState(): HomeLayout {
  return useSyncExternalStore(layoutStore.subscribe, layoutStore.get);
}

export function useHomeLayout(): LayoutItem[] {
  return useHomeLayoutState().items;
}

/** Saves the layout; false when the browser would not store it (it still applies until the page is closed). */
export const saveLayout = (layout: HomeLayout): boolean => layoutStore.set(layout);

// ---------- watchlist ----------

export function useWatchlist(): WatchToken[] {
  return useSyncExternalStore(watchStore.subscribe, watchStore.get).tokens;
}

export function watchToken(token: WatchToken): void {
  const { tokens } = watchStore.get();
  const key = watchTokenKey(token);
  if (tokens.length >= MAX_WATCHED || tokens.some((x) => watchTokenKey(x) === key)) return;
  watchStore.set({ v: 1, tokens: [...tokens, token] });
}

export function unwatchToken(token: WatchToken): void {
  const key = watchTokenKey(token);
  watchStore.set({ v: 1, tokens: watchStore.get().tokens.filter((x) => watchTokenKey(x) !== key) });
}
