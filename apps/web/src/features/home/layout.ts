import { useSyncExternalStore } from "react";
import { readStored } from "@diversify/shared";
import { readLayout, type HomeLayout, type LayoutItem } from "./layout-model";

/**
 * Home's layout lives in this browser's localStorage and never touches the server. The rules of the layout itself are in
 * layout-model.ts. (The watchlist is the server's: hooks/use-watchlist.ts.)
 */

export * from "./layout-model";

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

const layoutStore = createStore<HomeLayout>("diversify-home-layout", readLayout);

// ---------- layout ----------

export function useHomeLayoutState(): HomeLayout {
  return useSyncExternalStore(layoutStore.subscribe, layoutStore.get);
}

export function useHomeLayout(): LayoutItem[] {
  return useHomeLayoutState().items;
}

/** Saves the layout; false when the browser would not store it (it still applies until the page is closed). */
export const saveLayout = (layout: HomeLayout): boolean => layoutStore.set(layout);
