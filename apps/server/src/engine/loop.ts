import { errorMessage } from "../chains/registry.ts";
import type { EventBus } from "../db/events.ts";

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
  /** When the last run settled, epoch ms; 0: none has yet. */
  endedAt = 0;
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

/** How a loop is doing: when its last round ended and since when its oldest step is open, epoch ms. */
export interface Pulse {
  lastTickAt: number | null;
  openSince: number | null;
}

/** A step of a loop is waited for this long. Far longer than a round of requests takes: one still open then hangs. */
const STEP_LIMIT_MS = 5 * 60_000;

/**
 * The steps of a loop, one per key (a wallet, a strategy), taken one after another. One that does not return stops holding up the others
 * after STEP_LIMIT_MS, and is not started again while it is still open: it may yet do its work, and must not do it twice at once.
 */
export class Steps {
  private readonly open = new Map<string, number>();

  /** Undefined: this step or an earlier one of the key is still open. */
  async take<T>(key: string, step: () => Promise<T>): Promise<T | undefined> {
    if (this.open.has(key)) return undefined;
    this.open.set(key, Date.now());
    const run = step().finally(() => this.open.delete(key));
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), STEP_LIMIT_MS);
    });
    try {
      return await Promise.race([run, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** When the oldest open step began (of the keys that start with `prefix`), epoch ms. */
  oldest(prefix = ""): number | null {
    return oldestOf(new Map([...this.open].filter(([key]) => key.startsWith(prefix))));
  }
}

export const oldestOf = (began: ReadonlyMap<string, number>): number | null => (began.size > 0 ? Math.min(...began.values()) : null);

/**
 * For what no loop catches (a route's `void tick()`, a timer's promise): logged, where Node would end the process, and with it every
 * buy in progress. Only rejections: after an exception thrown outside a promise the state is unknown, and the restart is right.
 */
export function onUnhandledRejection(bus: Pick<EventBus, "logThrottled">): (err: unknown) => void {
  return (err) => {
    try {
      bus.logThrottled("unhandled", 60_000, "error", "engine.unhandled", `A background task failed, the engine goes on: ${errorMessage(err)}`);
    } catch {
      console.error(`[error] engine.unhandled: ${errorMessage(err)}`);
    }
  };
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
