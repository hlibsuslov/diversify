const KEY = "diversify.reloadedAt";
const AGAIN_AFTER_MS = 60_000;

/** True when the page may reload itself now: not twice in a minute, so a file that stays missing never makes a loop. */
export function reloadOnce(storage: Pick<Storage, "getItem" | "setItem">, now: number): boolean {
  try {
    if (now - Number(storage.getItem(KEY) ?? 0) < AGAIN_AFTER_MS) return false;
    storage.setItem(KEY, String(now));
    return true;
  } catch {
    return false; // No storage, no way to know: the page says what happened instead.
  }
}
