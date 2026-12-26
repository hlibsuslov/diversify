import { currentRpcPriority } from "../../lib/rpc-priority.ts";

/**
 * When the next request to Jupiter may start, by the limits Jupiter itself names in every answer: `x-ratelimit-current` and
 * `x-ratelimit-remaining` of a window that ends at `x-ratelimit-reset` (Unix seconds). Measured without a key on 2026-12-22, windows of
 * about 10 s, one budget per group of endpoints: /swap/v1/quote 100, /swap/v2/order 20, and 5 for /swap/v1/swap, the token search and
 * the venue labels together. So quotes never wait, and swaps come in bursts of five.
 *
 * An answer without those headers (another host, a plan that sends none) puts its group back on a fixed gap between requests.
 */

export type JupiterGroup = "quote" | "order" | "other";

/** Of each window, what background work (measuring, the catalog) leaves for buys: 2 swaps of 5, 40 quotes of 100. */
const KEPT_FOR_BUYS = 0.4;
/** A window further ahead than this is not believed (a wrong clock, seconds where milliseconds were meant). */
const MAX_WINDOW_MS = 60_000;
/** After a 429 that says nothing of its window: this long, doubling with each one in a row. */
const BACKOFF_BASE_MS = 2_000;
const BACKOFF_CAP_MS = 30_000;

interface Budget {
  /** Requests a window takes; null: not told, the fixed gap applies. */
  limit: number | null;
  left: number;
  resetAt: number;
  /** When its last request started: each group keeps its own gap, or frequent quotes would never let the others start. */
  lastStart: number;
  /** Sent and not answered yet: the last answer may not have counted them. */
  out: number;
  /** Refused with 429: nothing starts before this. */
  pausedUntil: number;
  refusals: number;
}

interface Waiter {
  group: JupiterGroup;
  background: boolean;
  /** 0: a trade's swap build, 1: anything else a buy or a person waits for, 2: a person's look at a token (RPC priority 2), 3: background work. */
  rank: 0 | 1 | 2 | 3;
  go: () => void;
}

const wholeNumber = (v: string | null): number | null => (v !== null && /^\d{1,12}$/.test(v.trim()) ? Number(v) : null);

export class JupiterPace {
  /** The gap between two requests while a group's limit is not known; 0: no pacing at all. */
  private readonly gapMs: number;
  private readonly budgets: Record<JupiterGroup, Budget>;
  /** Requests waiting for their turn, in the order they came. */
  private readonly waiters: Waiter[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(gapMs: number) {
    this.gapMs = gapMs;
    const budget = (): Budget => ({ limit: null, left: 0, resetAt: 0, lastStart: 0, out: 0, pausedUntil: 0, refusals: 0 });
    this.budgets = { quote: budget(), order: budget(), other: budget() };
  }

  /**
   * Resolves when a request of this group may start; each one ends with `answered`. First come, first served, except that a swap build (`build`)
   * goes before the searches and labels it shares a budget with, a check a person asked for (RPC priority 2) after what a buy asks, and background
   * work (priority 3) after every other request that can go: a buy never waits behind measuring (ADR 0007).
   */
  turn(group: JupiterGroup, build = false): Promise<void> {
    if (this.gapMs <= 0) return Promise.resolve();
    return new Promise<void>((go) => {
      const priority = currentRpcPriority();
      this.waiters.push({ group, background: priority >= 3, rank: priority >= 2 ? priority : build ? 0 : 1, go });
      this.pump();
    });
  }

  /** What Jupiter answered (null: nothing, a network failure). Returns how long to wait before asking again after a 429, else null. */
  answered(group: JupiterGroup, res: Pick<Response, "status" | "ok" | "headers"> | null): number | null {
    if (this.gapMs <= 0) return null;
    const b = this.budgets[group];
    b.out = Math.max(0, b.out - 1);
    const now = Date.now();
    let pause: number | null = null;
    if (res) {
      const window = windowOf(res.headers, now);
      if (window) {
        b.limit = Math.max(1, window.current === null ? Math.max(b.limit ?? 0, window.remaining + 1) : window.current + window.remaining);
        b.left = Math.max(0, window.remaining - b.out);
        b.resetAt = window.resetAt;
      } else if (res.ok) b.limit = null;
      if (res.status === 429) {
        const said = window ? window.resetAt - now : (wholeNumber(res.headers.get("retry-after")) ?? 0) * 1_000;
        const own = Math.min(BACKOFF_BASE_MS * 2 ** b.refusals, BACKOFF_CAP_MS);
        // The window's end is enough the first time; refused again after it, the limit is not what it says.
        pause = said > 0 && b.refusals === 0 ? said : Math.max(said, own);
        b.refusals++;
        b.left = 0;
        b.pausedUntil = Math.max(b.pausedUntil, now + pause);
      } else if (res.ok) b.refusals = 0;
    }
    this.pump();
    return pause;
  }

  private readyAt(w: Waiter, now: number): number {
    const b = this.budgets[w.group];
    if (b.pausedUntil > now) return b.pausedUntil;
    if (b.limit === null) return b.lastStart + this.gapMs;
    if (now >= b.resetAt) {
      b.left = Math.max(0, b.limit - b.out);
      // Until an answer names the new window's end, it is taken to be as long as the fixed gap makes of the limit.
      b.resetAt = now + Math.min(MAX_WINDOW_MS, b.limit * this.gapMs);
    }
    const kept = w.background ? Math.min(b.limit - 1, Math.ceil(b.limit * KEPT_FOR_BUYS)) : 0;
    return b.left > kept ? now : b.resetAt;
  }

  private pump(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (;;) {
      const now = Date.now();
      let soonest = Infinity;
      let next: Waiter | undefined;
      for (const w of [...this.waiters].sort((a, b) => a.rank - b.rank)) {
        const at = this.readyAt(w, now);
        if (at <= now) {
          next = w;
          break;
        }
        soonest = Math.min(soonest, at);
      }
      if (!next) {
        if (soonest < Infinity) this.timer = setTimeout(() => this.pump(), soonest - now);
        return;
      }
      this.waiters.splice(this.waiters.indexOf(next), 1);
      const b = this.budgets[next.group];
      b.left--;
      b.out++;
      b.lastStart = now;
      next.go();
    }
  }
}

/** The window an answer describes, its end on our own clock (read against the answer's Date: the two clocks may differ); null: it names none. */
function windowOf(headers: Headers, now: number): { current: number | null; remaining: number; resetAt: number } | null {
  const remaining = wholeNumber(headers.get("x-ratelimit-remaining"));
  const reset = wholeNumber(headers.get("x-ratelimit-reset"));
  if (remaining === null || reset === null) return null;
  const theirs = Date.parse(headers.get("date") ?? "");
  const inMs = reset * 1_000 - (Number.isFinite(theirs) ? theirs : now);
  if (inMs > MAX_WINDOW_MS) return null;
  // Both stamps are whole seconds: a second more is certain to be past the end.
  return { current: wholeNumber(headers.get("x-ratelimit-current")), remaining, resetAt: now + Math.max(0, inMs) + 1_000 };
}
