import { errorMessage } from "../chains/registry.ts";
import type { EventBus } from "./events.ts";

/** The least time between the end of one run and the next, however often the loop is woken: a wake can never turn it into a busy loop. */
const MIN_GAP_MS = 50;

export interface LoopOptions {
  /** One run. The next one starts only after it settled, so runs never overlap. */
  run: () => unknown;
  /** The wait before the next run when nothing wakes the loop (the safety net), in ms; asked after every run. */
  every: number | (() => number);
  /** A run that threw: the loop goes on. */
  onError: (err: unknown) => void;
}

/**
 * A background loop that runs on a timer, and sooner when what it waits for has happened (`wake`). A wake during a run is kept and gives
 * another run after it, so nothing that arrived meanwhile waits out the timer.
 */
export class Loop {
  private readonly o: LoopOptions;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private running = false;
  private endedAt = 0;
  /** When the next run is due, epoch ms; while one runs, only what a wake asked for. */
  private nextAt = Infinity;

  constructor(options: LoopOptions) {
    this.o = options;
  }

  start(firstInMs = this.wait()): void {
    this.stopped = false;
    this.nextAt = Date.now() + firstInMs;
    this.arm();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Brings the next run forward to `inMs` from now; never puts it off. Nothing happens while the loop is stopped. */
  wake(inMs = 0): void {
    if (this.stopped) return;
    const at = Math.max(Date.now() + inMs, this.endedAt + MIN_GAP_MS);
    if (at >= this.nextAt) return;
    this.nextAt = at;
    if (!this.running) this.arm();
  }

  private wait(): number {
    return typeof this.o.every === "number" ? this.o.every : this.o.every();
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.runOnce(), Math.max(0, this.nextAt - Date.now()));
  }

  private async runOnce(): Promise<void> {
    this.running = true;
    this.nextAt = Infinity;
    try {
      await this.o.run();
    } catch (err) {
      this.o.onError(err);
    } finally {
      this.running = false;
      this.endedAt = Date.now();
      if (!this.stopped) {
        this.nextAt = Math.min(Math.max(this.nextAt, this.endedAt + MIN_GAP_MS), this.endedAt + Math.max(MIN_GAP_MS, this.wait()));
        this.arm();
      }
    }
  }
}

/** Says that a loop's run failed, once a minute, and never throws itself: the database it logs to may be what failed. */
export function loopFailed(bus: Pick<EventBus, "logThrottled">, name: string): (err: unknown) => void {
  return (err) => {
    try {
      bus.logThrottled(
        `loop:${name}`,
        60_000,
        "error",
        "engine.loop",
        `The ${name} stopped in the middle of a round and goes on with the next: ${errorMessage(err)}`,
        {
          loop: name,
        },
      );
    } catch {
      console.error(`[error] engine.loop: ${name}: ${errorMessage(err)}`);
    }
  };
}
