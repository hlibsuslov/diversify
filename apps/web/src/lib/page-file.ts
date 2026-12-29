import { hasUnsavedChanges } from "@/features/settings/leave-guard";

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

const serverAnswers = () =>
  fetch("/api/health").then(
    (r) => r.ok,
    () => false,
  );

let loading = 0;
/** Files of pages and blocks on their way: the opening picture waits for them (opening.ts). */
export const pageFilesLoading = (): number => loading;

/**
 * Loads a page's file. A tab opened before an upgrade asks for one that is gone: the server is there, the file isn't, and a reload brings
 * the new names. With the server away a reload would lose the page that is open: the error is shown in its place (PageBoundary).
 */
export async function pageFile<T>(load: () => Promise<T>): Promise<T> {
  loading++;
  try {
    return await load();
  } catch (error) {
    if (!(await serverAnswers()) || hasUnsavedChanges() || !reloadOnce(window.sessionStorage, Date.now())) throw error;
    window.location.reload();
    return new Promise<T>(() => undefined); // The old page stays until the new one is there.
  } finally {
    loading--;
  }
}
