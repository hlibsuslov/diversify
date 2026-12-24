import { useSyncExternalStore } from "react";

/**
 * When a group of settings was last saved in this visit, by the group's key. In memory only: after a reload nothing claims to
 * have been saved, because the panel did not see it. A form that remounts after its save reads the mark back from here.
 */
const marks = new Map<string, number>();
const listeners = new Set<() => void>();

export function markSaved(key: string, at = Date.now()): void {
  marks.set(key, at);
  for (const fn of listeners) fn();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** The time of the last save of `key` in this visit, or undefined. */
export function useSavedAt(key: string | undefined): number | undefined {
  return useSyncExternalStore(
    subscribe,
    () => (key ? marks.get(key) : undefined),
    () => undefined,
  );
}
