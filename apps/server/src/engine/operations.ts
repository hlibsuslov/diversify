import { randomUUID } from "node:crypto";
import type { Operation } from "@diversify/shared";
import type { Store } from "../db/store.ts";
import { errorMessage } from "../chains/registry.ts";

/**
 * Long tasks (many quotes at a provider's rate limit) run in the background and are read by id, so no API or MCP call waits past a
 * client's timeout. State is kept in the database: a result survives a restart, and a task the restart cut short reads
 * "interrupted" instead of "running" for ever. Bounded: at most MAX_RUNNING at once, finished ones kept for a day.
 */
const MAX_RUNNING = 3;
const KEEP_MS = 24 * 3_600_000;
const key = (id: string) => `op:${id}`;

export class Operations {
  private store: Store;
  /** id -> kind of what runs now. */
  private running = new Map<string, string>();

  constructor(store: Store) {
    this.store = store;
    // Anything still "running" in the database was cut short by a stop.
    for (const row of this.store.db.prepare("SELECT key, value FROM settings WHERE key LIKE 'op:%'").all() as { key: string; value: string }[]) {
      const op = JSON.parse(row.value) as Operation;
      if (op.status === "running") this.save({ ...op, status: "interrupted", error: "The server restarted while it ran; start it again" });
      else if (Date.now() - Date.parse(op.updatedAt) > KEEP_MS) this.store.db.prepare("DELETE FROM settings WHERE key = ?").run(row.key);
    }
  }

  get(id: string): Operation | null {
    return this.store.getKv<Operation>(key(id));
  }

  /**
   * Starts `run` in the background and returns its operation at once. `run` reports progress through `step`. `maxOfKind`
   * bounds how many of this kind run at once (quoting shares the provider's rate limit with real buys).
   */
  start(kind: string, total: number, run: (step: (done: number) => void) => Promise<unknown>, opts: { maxOfKind?: number } = {}): Operation {
    if (this.running.size >= MAX_RUNNING) throw new Error(`${MAX_RUNNING} operations are already running; wait for one to finish`);
    this.prune();
    const same = [...this.running.values()].filter((k) => k === kind).length;
    if (opts.maxOfKind !== undefined && same >= opts.maxOfKind) throw new Error(`A ${kind} operation is already running; wait for it to finish`);
    const now = new Date().toISOString();
    const op: Operation = {
      id: randomUUID(),
      kind,
      status: "running",
      progress: { done: 0, total },
      result: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    this.save(op);
    this.running.set(op.id, kind);
    const step = (done: number) => {
      const cur = this.get(op.id);
      if (cur?.status === "running") this.save({ ...cur, progress: { done, total }, updatedAt: new Date().toISOString() });
    };
    void run(step)
      .then((result) => {
        const cur = this.get(op.id) ?? op;
        this.save({ ...cur, status: "done", progress: { done: total, total }, result: result ?? null, updatedAt: new Date().toISOString() });
      })
      .catch((err: unknown) => {
        const cur = this.get(op.id) ?? op;
        this.save({ ...cur, status: "failed", error: errorMessage(err), updatedAt: new Date().toISOString() });
      })
      .finally(() => this.running.delete(op.id));
    return op;
  }

  /** Finished operations older than a day go. */
  private prune(): void {
    const cutoff = new Date(Date.now() - KEEP_MS).toISOString();
    this.store.db
      .prepare("DELETE FROM settings WHERE key LIKE 'op:%' AND json_extract(value, '$.status') != 'running' AND json_extract(value, '$.updatedAt') < ?")
      .run(cutoff);
  }

  private save(op: Operation): void {
    try {
      this.store.setKv(key(op.id), op);
    } catch {
      // The database closed under a running task (shutdown): the task is marked interrupted at the next start.
    }
  }
}
