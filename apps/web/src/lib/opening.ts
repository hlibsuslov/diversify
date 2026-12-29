import type { QueryClient } from "@tanstack/react-query";
import { pageFilesLoading } from "./page-file";

/** The mascot stays long enough to be seen, and never hides a slow page for longer than this. From the start of the page. */
const MIN_MS = 2_000;
const MAX_MS = 6_000;
const LOOK_EVERY_MS = 100;

/** Whether what is on screen still waits for its first data. A failure is something to show: nothing is waited for then. */
function waits(client: QueryClient): boolean {
  const shown = client.getQueryCache().findAll({ type: "active" });
  if (shown.some(({ state }) => state.status === "error" || state.fetchFailureCount > 0)) return false;
  return pageFilesLoading() > 0 || shown.some(({ state }) => state.status === "pending" && state.fetchStatus === "fetching");
}

/** Settles when the opening picture may leave: the page has its data, something failed, or it took too long. */
export function openingOver(client: QueryClient): Promise<void> {
  return new Promise((resolve) => {
    // Twice in a row: between an answer and what it makes the page ask for next, nothing is on its way for a moment.
    let quiet = 0;
    const look = () => {
      const now = performance.now();
      quiet = waits(client) ? 0 : quiet + 1;
      if (now >= MAX_MS || (now >= MIN_MS && quiet >= 2)) resolve();
      else setTimeout(look, LOOK_EVERY_MS);
    };
    look();
  });
}
