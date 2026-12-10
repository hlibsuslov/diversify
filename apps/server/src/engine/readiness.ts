import type { Config } from "../config.ts";
import type { Store } from "../db/store.ts";
import type { ChainSync, DepositMonitor } from "./monitor.ts";

/** Nothing open for this long means the scheduler (every 5 s) and executor (every 1.5 s) have had their say. */
export const IDLE_SETTLE_MS = 12_000;

export interface ReadinessReport {
  mode: Config["mode"];
  /** Every chain that has deposit wallets is scanned up to its safe height: deposits made while the engine was off are in. */
  ready: boolean;
  /** Ready, and no unfinished trade for IDLE_SETTLE_MS: the work of this run is done and the engine can be stopped. */
  idle: boolean;
  idleForSec: number;
  uptimeSec: number;
  activeExecutions: number;
  chains: ChainSync[];
}

/**
 * What an on-demand run waits for. "Ready" is a property of the scan positions (all caught up), "idle" adds that no trade
 * is in flight; stopping while idle loses nothing, and stopping earlier is safe too (signed transactions are stored first).
 * report() has to be polled: idleness is measured between calls.
 */
export class Readiness {
  private startedAt: number | null = null;
  private idleSince: number | null = null;
  private store: Store;
  private monitor: DepositMonitor;
  private mode: Config["mode"];

  constructor(deps: { store: Store; monitor: DepositMonitor; mode: Config["mode"] }) {
    this.store = deps.store;
    this.monitor = deps.monitor;
    this.mode = deps.mode;
  }

  markStarted(): void {
    this.startedAt = Date.now();
  }

  report(): ReadinessReport {
    const now = Date.now();
    const chains = this.monitor.syncStatus();
    const ready = this.startedAt !== null && chains.every((c) => c.state === "no_wallets" || c.state === "caught_up");
    const activeExecutions = this.store.activeExecutionCount();
    if (ready && activeExecutions === 0) this.idleSince ??= now;
    else this.idleSince = null;
    const idleForMs = this.idleSince === null ? 0 : now - this.idleSince;
    return {
      mode: this.mode,
      ready,
      idle: idleForMs >= IDLE_SETTLE_MS,
      idleForSec: Math.floor(idleForMs / 1000),
      uptimeSec: this.startedAt === null ? 0 : Math.floor((now - this.startedAt) / 1000),
      activeExecutions,
      chains,
    };
  }
}
