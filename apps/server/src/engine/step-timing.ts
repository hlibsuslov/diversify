import type { StepTiming } from "@diversify/shared";
import type { WaitKind } from "../lib/wait-meter.ts";

/** An execution ended outside a step (a cancel) is never finished here: the oldest are forgotten past this many. */
const MAX_OPEN = 1_000;

/** The parts of a step the executor times around one call each. */
export type TimedPhase = "quote" | "simulate" | "sign" | "send" | "confirm";

interface Open {
  firstStart: number;
  lastEnd: number | null;
  t: Omit<StepTiming, "other" | "total">;
}

/** What a step of an execution needs to know about it: who it is, whose wallet, when it was due. */
export interface ClockRow {
  id: string;
  walletId: string;
  createdAt: string;
  /** Epoch ms; 0 when due at once. */
  nextAttemptAt: number;
}

/**
 * Where an execution's time goes, from its first step to its end (shared/buy-timing.ts). In memory: an execution that ends after a
 * restart is not measured. Reading the clock is all this does; it never decides anything.
 */
export class StepClock {
  private open = new Map<string, Open>();
  /** When a step of each wallet last ended: the executor starts one step per wallet at a time. */
  private walletFreedAt = new Map<string, number>();

  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** A step of `e` starts: the wait before it is a handoff (its first step), a retry's pause, or the loop's tick. */
  start(e: ClockRow): void {
    const now = this.now();
    const o = this.open.get(e.id);
    if (!o) {
      const freed = this.walletFreedAt.get(e.walletId);
      const ready = Math.max(freed ?? now, Date.parse(e.createdAt) || 0, e.nextAttemptAt);
      const t = { handoff: Math.max(0, now - ready), quote: 0, pacing: 0, rpcWait: 0, simulate: 0, sign: 0, send: 0, confirm: 0, tick: 0, retry: 0 };
      this.open.set(e.id, { firstStart: now, lastEnd: null, t });
      if (this.open.size > MAX_OPEN) this.open.delete(this.open.keys().next().value!); // size > 0, so there is a first key
      return;
    }
    if (o.lastEnd === null) return;
    const gap = Math.max(0, now - o.lastEnd);
    const retry = Math.min(gap, Math.max(0, e.nextAttemptAt - o.lastEnd));
    o.t.retry += retry;
    o.t.tick += gap - retry;
  }

  add(id: string, phase: TimedPhase | WaitKind, ms: number): void {
    const o = this.open.get(id);
    if (o && ms > 0) o.t[phase] += ms;
  }

  /** A step of `e` ended (it may go on in a later one). */
  stop(e: Pick<ClockRow, "id" | "walletId">): void {
    const now = this.now();
    this.walletFreedAt.set(e.walletId, now);
    const o = this.open.get(e.id);
    if (o) o.lastEnd = now;
  }

  /** The execution ended: its timing, and it is forgotten. Null when none of its steps was seen. */
  finish(id: string): StepTiming | null {
    const o = this.open.get(id);
    this.open.delete(id);
    if (!o || o.lastEnd === null) return null;
    const total = o.lastEnd - o.firstStart;
    const { quote, simulate, sign, send, confirm, tick, retry } = o.t;
    return { ...o.t, other: Math.max(0, total - (quote + simulate + sign + send + confirm + tick + retry)), total };
  }
}
