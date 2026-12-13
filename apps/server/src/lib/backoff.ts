import { redactSecrets } from "./redact.ts";

/** Exponential backoff with ±jitter: base × 2^(n−1), at most `cap`. `random` is injectable for tests. */
export function backoffMs(base: number, attempt: number, cap: number, jitter = 0.2, random: () => number = Math.random): number {
  const raw = Math.min(cap, base * 2 ** Math.max(0, attempt - 1));
  return Math.max(0, Math.round(raw * (1 + jitter * (2 * random() - 1))));
}

export type BreakerState = "healthy" | "degraded" | "open";

/**
 * One outside endpoint's health: `threshold` failures in a row open the circuit for a growing, jittered wait (skipped meanwhile);
 * a success closes it. Callers decide what to do when every endpoint is open (usually: try anyway, oldest first).
 */
export class Breaker {
  failures = 0;
  openUntil = 0;
  lastError: string | null = null;
  lastSuccessAt: number | null = null;
  private random: () => number;
  private opts: { threshold: number; baseMs: number; capMs: number };
  constructor(opts: { threshold?: number; baseMs?: number; capMs?: number; random?: () => number } = {}) {
    this.random = opts.random ?? Math.random;
    this.opts = { threshold: opts.threshold ?? 3, baseMs: opts.baseMs ?? 30_000, capMs: opts.capMs ?? 15 * 60_000 };
  }
  canTry(now = Date.now()): boolean {
    return now >= this.openUntil;
  }
  success(now = Date.now()): void {
    this.failures = 0;
    this.openUntil = 0;
    this.lastError = null;
    this.lastSuccessAt = now;
  }
  failure(error: string, now = Date.now()): void {
    this.failures++;
    this.lastError = redactSecrets(error);
    if (this.failures >= this.opts.threshold) {
      this.openUntil = now + backoffMs(this.opts.baseMs, this.failures - this.opts.threshold + 1, this.opts.capMs, 0.2, this.random);
    }
  }
  state(now = Date.now()): BreakerState {
    if (now < this.openUntil) return "open";
    return this.failures > 0 ? "degraded" : "healthy";
  }
}
