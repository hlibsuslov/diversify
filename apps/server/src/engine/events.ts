import { EventEmitter } from "node:events";
import { envValue, type EventEntry, type StreamEvent } from "@diversify/shared";
import type { Store } from "../db/store.ts";

/** Persistent audit log + in-process fan-out to SSE clients. */
export class EventBus {
  private emitter = new EventEmitter();
  private store: Store;
  private lastByKey = new Map<string, number>();

  constructor(store: Store) {
    this.store = store;
    this.emitter.setMaxListeners(100);
  }

  log(level: EventEntry["level"], type: string, message: string, data: Record<string, unknown> | null = null): void {
    const entry = this.store.insertEvent(level, type, message, data);
    this.publish({ type: "event", event: entry });
    const line = `[${level}] ${type}: ${message}`;
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else if (envValue(process.env, "DIVERSIFY_LOG_LEVEL") === "debug" || level === "info") console.log(line);
  }

  /** Same as log, but at most once per `windowMs` for a key (noisy RPC errors). */
  /** Returns whether it was logged, or held back. */
  logThrottled(key: string, windowMs: number, level: EventEntry["level"], type: string, message: string, data: Record<string, unknown> | null = null): boolean {
    const last = this.lastByKey.get(key) ?? 0;
    if (Date.now() - last < windowMs) return false;
    this.lastByKey.set(key, Date.now());
    this.log(level, type, message, data);
    return true;
  }

  publish(e: StreamEvent): void {
    this.emitter.emit("stream", e);
  }

  subscribe(fn: (e: StreamEvent) => void): () => void {
    this.emitter.on("stream", fn);
    return () => this.emitter.off("stream", fn);
  }
}
