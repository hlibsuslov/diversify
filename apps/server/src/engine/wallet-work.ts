import type { ExecutionRow } from "../db/store.ts";

/**
 * What a wallet may do next (ADR 0015, ADR 0035). Pure: the executor gathers the rows, this decides which steps start.
 *
 * Work that may share the wallet belongs to one batch: its token-paid buys, and the transactions that forward several of the bought tokens
 * at once; or the assets of one send the owner asked for. Everything else runs alone: it starts only when nothing of
 * the wallet is running or may be on the chain, and nothing starts beside it.
 */
export type SharedWork = {
  batchId: string;
} & (
  | { kind: "leg"; spends: string }
  /** `group`: which transaction it is part of, once there is one. `send`: of the owner's send, not of a batch of buys. */
  | { kind: "forward"; group: string | null; send?: true }
  /** An asset of the owner's send in a transaction of its own, on the nonce after the one before it. `nonce`: once it is signed. */
  | { kind: "transfer"; nonce: number | null }
);

/** Forwards wait this long for others to share their transaction while the batch still buys. */
const SWEEP_WAIT_MS = 5_000;
/** Shared transactions in flight at a time: of a batch, and of the owner's send, which has the wallet to itself. */
const MAX_SWEEPS = 2;
const MAX_SEND_SWEEPS = 4;
/** Transfers of a send that are prepared and signed at a time: each asks the node about seven questions. */
const MAX_PREPARING = 4;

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
  /** Transfers of a send that may be in flight on consecutive nonces. */
  maxTransfers: number;
  now: number;
}

export interface WalletStep {
  /** More than one: forwards that share a transaction. */
  rows: ExecutionRow[];
  /** Null: the wallet's only step. */
  shared: SharedWork | null;
}

/** Work of the batch at hand that is not running. */
interface Next {
  row: ExecutionRow;
  shared: SharedWork;
}

const IN_FLIGHT = ["signed", "submitted"];

/** Assets the owner sent together from one wallet (queueWithdrawal marks them): not what a key, a closing strategy or a request sends. */
export const isOwnersSend = (e: ExecutionRow): boolean => e.kind === "withdraw" && e.params.ownersSend === true;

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
  const queue: ExecutionRow[] = [];
  for (const e of v.due) {
    if (!IN_FLIGHT.includes(e.status) || v.running.has(e.id)) continue;
    const shared = active.get(e.id);
    if (shared?.kind === "transfer") queue.push(e);
    else if (shared) follow(e, shared);
  }
  const following = [...v.running.values()].some((w) => w.kind === "transfer" && w.nonce !== null);
  if (queue[0] && !following) steps.push(followTransfers(queue, active));

  // Shared work that is signed and was never sent goes first: what it claims is taken until it is sent or its time is over, so older work
  // short of that money would wait for it for ever. One a switch still holds is not due for a while after each look: others run meanwhile.
  const parked = (e: ExecutionRow) => IN_FLIGHT.includes(e.status) && v.sharedWork(e) !== null;
  const queued = v.due.filter((e) => !active.has(e.id));
  // Then what the owner sent: buys planned before it have their money set apart already.
  const place = (e: ExecutionRow) => (parked(e) ? 0 : isOwnersSend(e) ? 1 : 2);
  const waiting = [0, 1, 2].flatMap((n) => queued.filter((e) => place(e) === n));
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
  const next = waiting.flatMap((row): Next[] => {
    const shared = v.sharedWork(row);
    return shared && shared.batchId === batchId ? [{ row, shared }] : [];
  });

  let running = [...active.values()].filter((w) => w.kind === "leg").length;
  for (const { row, shared } of next) {
    if (shared.kind !== "leg" || running >= v.maxLegs) continue;
    running++;
    steps.push({ rows: [row], shared });
  }

  steps.push(...nextTransfers(v, active, next));
  steps.push(...nextSweeps(v, active, next, looked));
  return steps;
}

/** The shared transactions that start or go on now. */
function nextSweeps(v: WalletView, active: ReadonlyMap<string, SharedWork>, next: readonly Next[], looked: Set<string>): WalletStep[] {
  const steps: WalletStep[] = [];
  const all = [...active.values(), ...next.map((n) => n.shared)];
  const legs = all.flatMap((w) => (w.kind === "leg" ? [w] : []));
  const sends = all.some((w) => w.kind === "forward" && w.send);
  const maxSweeps = sends ? MAX_SEND_SWEEPS : MAX_SWEEPS;
  let sweeps = new Set([...active].flatMap(([id, w]) => (w.kind === "forward" ? [w.group ?? id] : []))).size;
  for (const { row, shared } of next) {
    if (shared.kind !== "forward" || !shared.group || sweeps >= maxSweeps) continue;
    if (looked.has(shared.group)) continue;
    looked.add(shared.group);
    sweeps++;
    steps.push({ rows: [row], shared });
  }
  // A token the batch still pays with stays: a buy measures its balance.
  const spent = new Set(legs.map((w) => w.spends));
  let ready = next.flatMap(({ row, shared }) => (shared.kind === "forward" && !shared.group && !spent.has(row.assetIn) ? [row] : []));
  while (sweeps < maxSweeps && ready[0]) {
    const [oldest] = ready;
    const rows: ExecutionRow[] = [];
    for (const e of ready) if (rows.length < v.maxSweep && e.toAddress === oldest.toAddress && !rows.some((r) => r.assetIn === e.assetIn)) rows.push(e);
    if (rows.length < v.maxSweep && legs.length > 0 && v.now - Date.parse(oldest.createdAt) < SWEEP_WAIT_MS) break;
    sweeps++;
    steps.push({ rows, shared: { batchId: next[0]!.shared.batchId, kind: "forward", group: oldest.id, ...(sends ? { send: true } : {}) } }); // `oldest` is of `next`
    ready = ready.filter((e) => !rows.includes(e));
  }
  return steps;
}

/** One step for all of them, the lowest nonce first: until it lands none of the others can. */
function followTransfers(rows: ExecutionRow[], active: ReadonlyMap<string, SharedWork>): WalletStep {
  const nonceOf = (e: ExecutionRow) => {
    const shared = active.get(e.id);
    return shared?.kind === "transfer" ? (shared.nonce ?? 0) : 0;
  };
  const sorted = [...rows].sort((a, b) => nonceOf(a) - nonceOf(b));
  return { rows: sorted, shared: active.get(sorted[0]!.id) ?? null }; // called with at least one row
}

/** The transfers of a send that start now, each on the nonce after the one before it. */
function nextTransfers(v: WalletView, active: ReadonlyMap<string, SharedWork>, next: readonly Next[]): WalletStep[] {
  const transfers = next.filter((n) => n.shared.kind === "transfer");
  // Signed and never sent: its nonce is the next free one, so it goes first and by itself, or a new signature would take the same nonce.
  const unsent = transfers.find((n) => IN_FLIGHT.includes(n.row.status));
  if (unsent) return active.size === 0 ? [{ rows: [unsent.row], shared: unsent.shared }] : [];
  const mine = [...active].filter(([, w]) => w.kind === "transfer");
  const sent = new Set(v.inFlight.map((e) => e.id));
  const preparing = mine.filter(([id]) => !sent.has(id)).length;
  const room = Math.min(v.maxTransfers - mine.length, MAX_PREPARING - preparing);
  return transfers.slice(0, Math.max(0, room)).map(({ row, shared }) => ({ rows: [row], shared }));
}
