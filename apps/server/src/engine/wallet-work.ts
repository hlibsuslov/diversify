import type { ExecutionRow } from "../db/store.ts";

/**
 * What a wallet may do next (ADR 0015). Pure: the executor gathers the rows, this decides which steps start.
 *
 * Work that may share the wallet belongs to one batch: its token-paid buys, and the transactions that forward several of the bought tokens
 * at once. Everything else runs alone: it starts only when nothing of
 * the wallet is running or may be on the chain, and nothing starts beside it.
 */
export type SharedWork = {
  batchId: string;
} & (
  | { kind: "leg"; spends: string }
  /** `group`: which transaction it is part of, once there is one. */
  | { kind: "forward"; group: string | null }
);

/** Forwards wait this long for others to share their transaction while the batch still buys. */
const SWEEP_WAIT_MS = 5_000;
/** Shared transactions in flight at a time. */
const MAX_SWEEPS = 2;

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
  /** Tokens one transaction may forward. */
  maxSweep: number;
  now: number;
}

export interface WalletStep {
  /** More than one: forwards that share a transaction. */
  rows: ExecutionRow[];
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
  const looked = new Set([...v.running.values()].flatMap((w) => (w.kind === "forward" && w.group ? [w.group] : [])));
  /** One step per transaction: its first row stands for all of them. */
  const follow = (e: ExecutionRow, shared: SharedWork) => {
    if (shared.kind === "forward" && shared.group) {
      if (looked.has(shared.group)) return;
      looked.add(shared.group);
    }
    steps.push({ rows: [e], shared });
  };
  // Following what was sent never waits for anything else: its bytes are resent and its expiry counted on time.
  for (const e of v.due) {
    if (!IN_FLIGHT.includes(e.status) || v.running.has(e.id)) continue;
    const shared = active.get(e.id);
    if (shared) follow(e, shared);
  }

  // Shared work that is signed and was never sent goes first: what it claims is taken until it is sent or its time is over, so older work
  // short of that money would wait for it for ever. One a switch still holds is not due for a while after each look: others run meanwhile.
  const parked = (e: ExecutionRow) => IN_FLIGHT.includes(e.status) && v.sharedWork(e) !== null;
  const queued = v.due.filter((e) => !active.has(e.id));
  const waiting = [...queued.filter(parked), ...queued.filter((e) => !parked(e))];
  // A transaction that has the wallet to itself, sent or signed and not sent: before anything new, once the batch in flight is over.
  const alone = waiting.find((e) => IN_FLIGHT.includes(e.status) && v.sharedWork(e) === null);
  if (alone) return active.size > 0 ? steps : [{ rows: [alone], shared: null }];
  // Not even shared work that is signed and not sent: following it would send it, beside another's transaction.
  if (v.heldByOthers || v.inFlight.some((e) => v.sharedWork(e) === null && v.mayBeSent(e))) return steps;

  const first = waiting[0];
  if (active.size === 0) {
    if (!first) return steps;
    if (v.sharedWork(first) === null) return [{ rows: [first], shared: null }];
  }
  const batchId = [...active.values()][0]?.batchId ?? v.sharedWork(first!)?.batchId; // no active work: `first` exists (above)
  const next = waiting.flatMap((row): { row: ExecutionRow; shared: SharedWork }[] => {
    const shared = v.sharedWork(row);
    return shared && shared.batchId === batchId ? [{ row, shared }] : [];
  });

  const legs = [...active.values(), ...next.map((n) => n.shared)].flatMap((w) => (w.kind === "leg" ? [w] : []));
  let running = [...active.values()].filter((w) => w.kind === "leg").length;
  for (const { row, shared } of next) {
    if (shared.kind !== "leg" || running >= v.maxLegs) continue;
    running++;
    steps.push({ rows: [row], shared });
  }

  let sweeps = new Set([...active].flatMap(([id, w]) => (w.kind === "forward" ? [w.group ?? id] : []))).size;
  for (const { row, shared } of next) {
    if (shared.kind !== "forward" || !shared.group || sweeps >= MAX_SWEEPS) continue;
    if (!looked.has(shared.group)) sweeps++;
    follow(row, shared);
  }
  // A token the batch still pays with stays: a buy measures its balance.
  const spent = new Set(legs.map((w) => w.spends));
  let ready = next.flatMap(({ row, shared }) => (shared.kind === "forward" && !shared.group && !spent.has(row.assetIn) ? [row] : []));
  while (sweeps < MAX_SWEEPS && ready[0]) {
    const [oldest] = ready;
    const rows: ExecutionRow[] = [];
    for (const e of ready) if (rows.length < v.maxSweep && e.toAddress === oldest.toAddress && !rows.some((r) => r.assetIn === e.assetIn)) rows.push(e);
    if (rows.length < v.maxSweep && legs.length > 0 && v.now - Date.parse(oldest.createdAt) < SWEEP_WAIT_MS) break;
    sweeps++;
    steps.push({ rows, shared: { batchId: batchId!, kind: "forward", group: oldest.id } }); // `next` is not empty, so the batch is known
    ready = ready.filter((e) => !rows.includes(e));
  }
  return steps;
}
