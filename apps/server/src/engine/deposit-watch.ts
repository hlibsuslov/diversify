import { CHAINS, type ChainKey } from "@diversify/shared";
import type { ChainRegistry } from "../chains/registry.ts";
import type { Store } from "../db/store.ts";
import { withRpcPriority } from "../lib/rpc-priority.ts";
import { Loop } from "./loop.ts";
import type { DepositMonitor } from "./monitor.ts";
import { waitsForReserve } from "./coin-owed.ts";

const LOOK_MS = 2_000;
/** After a look that failed: the scan says what is wrong with the endpoint, this only stays out of its way. */
const FAILED_MS = 30_000;
/** Scans it starts are at least this far apart: dust sent again and again must not keep a node busy. */
const SCAN_GAP_MS = 5_000;

/**
 * Starts the deposit scan when a chain's cheap look says that a deposit wallet changed, instead of up to a whole idle wait later. The scan
 * decides everything else, as before, and still runs on its own timer: without this loop deposits are only found later.
 */
export class DepositWatch {
  private readonly deps: { store: Store; chains: ChainRegistry; monitor: DepositMonitor };
  private loops: Loop[] = [];

  constructor(deps: DepositWatch["deps"]) {
    this.deps = deps;
  }

  start(): void {
    for (const chain of Object.keys(CHAINS) as ChainKey[]) {
      if (!this.deps.chains.enabled(chain) || !this.deps.chains.get(chain).depositsTouched) continue;
      let next = LOOK_MS;
      let owed = false;
      let scanAt = 0;
      const loop = new Loop({
        every: () => next,
        run: async () => {
          next = FAILED_MS;
          if (await this.look(chain)) owed = true;
          next = LOOK_MS;
          // A scan already running may have read past the change: another one is owed after it.
          if (owed && Date.now() >= scanAt && this.deps.monitor.boost(chain)) {
            owed = false;
            scanAt = Date.now() + SCAN_GAP_MS;
          }
        },
        onError: () => undefined,
      });
      this.loops.push(loop);
      loop.start();
    }
  }

  stop(): void {
    for (const l of this.loops) l.stop();
    this.loops = [];
  }

  /** A wallet that is buying changes by itself, and its chain is scanned at the fast rate meanwhile: it is looked at when it is done. */
  private async look(chain: ChainKey): Promise<boolean> {
    const { store, chains } = this.deps;
    const busy = new Set(
      store
        .executionsByStatus(["pending", "quoted", "simulated", "signed", "submitted"])
        .filter((e) => !waitsForReserve(e))
        .map((e) => e.walletId),
    );
    const wallets = store.listWallets().filter((w) => w.chain === chain && w.enabled && w.role === "deposit" && !busy.has(w.id));
    if (wallets.length === 0) return false;
    return withRpcPriority(2, async () => (await chains.get(chain).depositsTouched?.(wallets.map((w) => w.address))) ?? false);
  }
}
