import { AsyncLocalStorage } from "node:async_hooks";

/**
 * How urgent the RPC requests of a piece of work are, carried with it (async context) down to the RPC pools.
 * 0: confirming a sent transaction, settling an uncertain one, a withdrawal. 1: what a person or a buy waits for (the default).
 * 2: background scans (deposits, strategy state). 3: catalog and history.
 */
export type RpcPriority = 0 | 1 | 2 | 3;
const store = new AsyncLocalStorage<RpcPriority>();

export function withRpcPriority<T>(priority: RpcPriority, fn: () => Promise<T>): Promise<T> {
  return store.run(priority, fn);
}

export function currentRpcPriority(): RpcPriority {
  return store.getStore() ?? 1;
}

const scans = new AsyncLocalStorage<true>();

/** A deposit scan's requests: the pool never refuses them for its budget, the scans themselves start less often (ChainDriver.scanPauseMs). */
export function asScan<T>(fn: () => Promise<T>): Promise<T> {
  return scans.run(true, () => withRpcPriority(2, fn));
}

export function inScan(): boolean {
  return scans.getStore() === true;
}
