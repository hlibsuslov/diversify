import { useSyncExternalStore } from "react";

/** How much the mascot does of its own accord. `calm`: it doesn't pass the time and has no thoughts; what it shows and how it reacts stays. */
export type MascotPace = "lively" | "calm";
export const MASCOT_PACES: readonly MascotPace[] = ["lively", "calm"];

const KEY = "diversify-mascot";
const listeners = new Set<() => void>();

function stored(): MascotPace {
  try {
    return localStorage.getItem(KEY) === "calm" ? "calm" : "lively";
  } catch {
    return "lively";
  }
}

let pace: MascotPace | undefined;
const read = (): MascotPace => (pace ??= stored());

export function setMascotPace(next: MascotPace): void {
  pace = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Storage can be blocked; it still applies for this session.
  }
  for (const listener of listeners) listener();
}

export const useMascotPace = (): MascotPace =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, read);
