import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Who is told about waits, carried with a piece of work (async context) down to the DEX clients and RPC pools: the executor
 * measures where a buy's time goes (engine/step-timing.ts). Reporting only; a wait is the same with or without a listener.
 */
export type WaitKind = "pacing" | "rpcWait";
const store = new AsyncLocalStorage<(kind: WaitKind, ms: number) => void>();

export function withWaitMeter<T>(listener: (kind: WaitKind, ms: number) => void, fn: () => Promise<T>): Promise<T> {
  return store.run(listener, fn);
}

export function noteWait(kind: WaitKind, ms: number): void {
  if (ms > 0) store.getStore()?.(kind, ms);
}
