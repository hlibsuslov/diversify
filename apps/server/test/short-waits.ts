import { vi } from "vitest";

/**
 * Pauses between 0.1 and 1 s (retry delays) take no time; longer timers (request timeouts, step limits) keep theirs, because they guard
 * requests over real sockets. For tests against fake nodes on localhost, where a simulated clock would time those requests out.
 */
export function shortWaits(): void {
  const real = setTimeout;
  vi.stubGlobal("setTimeout", (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    real(fn, ms !== undefined && ms >= 100 && ms <= 1_000 ? 0 : ms, ...args),
  );
}
