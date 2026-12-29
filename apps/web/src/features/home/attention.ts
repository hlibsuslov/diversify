import type { KeyValueStorage } from "@diversify/shared";

/** When the owner last looked at the failed buys (the newest failure they saw), kept in this browser. */
const SEEN_KEY = "diversify-failures-seen";
export const DAY_MS = 86_400_000;

/** Whether one failure is new to the owner: newer than the last one they saw, and from the last 24 hours. */
export function isUnseen(createdAt: string, seenAt: number, now: number): boolean {
  const at = Date.parse(createdAt);
  return Number.isFinite(at) && at > seenAt && at >= now - DAY_MS;
}

/**
 * The failed buys the owner has not seen yet: newer than the last one they looked at, and from the last 24 hours (the
 * window Home counts failures in). `latest` is what to remember once they look.
 */
export function unseenFailures(items: readonly { createdAt: string }[], seenAt: number, now: number): { count: number; latest: number } {
  let count = 0;
  let latest = seenAt;
  for (const item of items) {
    if (!isUnseen(item.createdAt, seenAt, now)) continue;
    const at = Date.parse(item.createdAt);
    count++;
    latest = Math.max(latest, at);
  }
  return { count, latest };
}

export function readSeen(storage: KeyValueStorage): number {
  try {
    const value = Number(storage.getItem(SEEN_KEY));
    return Number.isFinite(value) ? value : 0;
  } catch {
    // Storage blocked: every failure counts as new.
    return 0;
  }
}

export function writeSeen(storage: KeyValueStorage, at: number): void {
  try {
    storage.setItem(SEEN_KEY, String(at));
  } catch {
    // Storage blocked: the notice comes back on the next visit.
  }
}
