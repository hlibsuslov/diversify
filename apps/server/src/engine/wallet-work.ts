import type { ExecutionRow } from "../db/store.ts";

/**
 * What a wallet may do next (ADR 0015). Pure: the executor gathers the rows, this decides which steps start.
 *
 * Work that may share the wallet belongs to one batch: its token-paid buys. Everything else runs alone: it starts only when nothing of
 * the wallet is running or may be on the chain, and nothing starts beside it.
 */
export interface SharedWork {
  batchId: string;
  kind: "leg";
}

export interface WalletView {
  /** The wallet's executions that are due and may go on, oldest first. */
  due: readonly ExecutionRow[];
  /** Every signed or sent execution of the wallet, due or not. */
  inFlight: readonly ExecutionRow[];
  /** Shared steps running now, by execution. */
  running: ReadonlyMap<string, SharedWork>;
  /** A move between chains has a transaction of this wallet in flight. */
  heldByOthers: boolean;
  /** How the executor sees an execution: null runs alone. */
  sharedWork: (e: ExecutionRow) => SharedWork | null;
  /** Whether a node may hold one of its transactions. */
  mayBeSent: (e: ExecutionRow) => boolean;
  maxLegs: number;
}

export interface WalletStep {
  row: ExecutionRow;
  /** Null: the wallet's only step. */
  shared: SharedWork | null;
}

const IN_FLIGHT = ["signed", "submitted"];

export function nextSteps(v: WalletView): WalletStep[] {
  const steps: WalletStep[] = [];
  const active = new Map(v.running);
  for (const e of v.inFlight) {
    const shared = v.sharedWork(e);
    if (shared && v.mayBeSent(e)) active.set(e.id, shared);
  }
  // Following what was sent never waits for anything else: its bytes are resent and its expiry counted on time.
  for (const e of v.due) {
    if (!IN_FLIGHT.includes(e.status) || v.running.has(e.id)) continue;
    const shared = active.get(e.id);
    if (shared) steps.push({ row: e, shared });
  }

  const waiting = v.due.filter((e) => !active.has(e.id));
  // A transaction that has the wallet to itself, sent or signed and not sent: before anything new, once the batch in flight is over.
  const alone = waiting.find((e) => IN_FLIGHT.includes(e.status) && v.sharedWork(e) === null);
  if (alone) return active.size > 0 ? steps : [{ row: alone, shared: null }];
  if (v.heldByOthers || v.inFlight.some((e) => v.sharedWork(e) === null && v.mayBeSent(e))) {
    // Not even a leg that is signed and not sent: following it would send it, beside another's transaction.
    return steps;
  }

  const first = waiting[0];
  if (active.size === 0) {
    if (!first) return steps;
    if (v.sharedWork(first) === null) return [{ row: first, shared: null }];
  }
  const batchId = [...active.values()][0]?.batchId ?? v.sharedWork(first!)?.batchId; // no active work: `first` exists (above)
  let legs = [...active.values()].filter((w) => w.kind === "leg").length;
  for (const e of waiting) {
    const shared = v.sharedWork(e);
    if (shared?.batchId !== batchId || shared?.kind !== "leg") continue;
    if (legs >= v.maxLegs) break;
    legs++;
    steps.push({ row: e, shared });
  }
  return steps;
}
