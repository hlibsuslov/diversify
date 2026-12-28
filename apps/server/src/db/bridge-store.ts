import { createHash, randomUUID } from "node:crypto";
import {
  BRIDGE_TERMINAL,
  BRIDGE_TRANSITIONS,
  type BridgeKind,
  type BridgeOp,
  type BridgePlan,
  type BridgeState,
  type ChainKey,
  type CrossChainSettings,
  laneSwitchOff,
  transferErrorCode,
  redactSecrets,
} from "@diversify/shared";
import type { SignedTx } from "../chains/types.ts";
import type { Store } from "./store.ts";

type Row = Record<string, unknown>;
const now = () => new Date().toISOString();
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/** One transaction of an operation, kept whole (raw bytes included): a restart re-broadcasts it and never signs the step again. */
export interface BridgeTxRecord {
  label: string;
  signed: SignedTx;
  state: "signed" | "submitted" | "confirmed" | "failed" | "expired";
  /** Set before the first send is tried: from then on a node may hold the transaction, whatever the call answered. */
  sentAt?: number;
  lastBroadcastAt?: number;
  expiredChecks?: number;
  lastExpiredCheckAt?: number;
  fee?: string;
  /** When this engine first saw it mined. */
  minedSeenAt?: number;
  /** The block of its receipt: the transaction that depends on it is simulated and signed at that block or later. */
  block?: string;
  /** What the destination received in this transaction, measured from its receipt (the mint). */
  amountOut?: string | null;
  /** It failed before the owner resumed the operation: not counted against the next tries. */
  beforeResume?: true;
}

export interface BridgeOpRow {
  id: string;
  state: BridgeState;
  adapter: string;
  /** manual: the owner's bridge. lane: the engine moving a strategy's money between its own chains. */
  kind: BridgeKind;
  /** Lane transfers: the strategy whose money moves; the credits it consumed are those with batch_id `lane:<id>`. */
  strategyId: string | null;
  provider: string | null;
  /** Lane transfers: the hash of the policy (switches and caps) it was started under, in place of an owner's plan-hash approval. */
  policyHash: string | null;
  /** Lane transfers: what moves, USD (the stablecoins' face value), the figure the caps count. */
  usdValue: number | null;
  /** paper: a lane transfer made on paper; nothing was signed or sent and no real balance was touched. */
  mode: "live" | "paper";
  sourceChain: ChainKey;
  destChain: ChainKey;
  sourceWalletId: string;
  destWalletId: string;
  recipient: string;
  sourceAsset: string;
  destAsset: string;
  amount: string;
  plan: BridgePlan;
  planHash: string;
  receivedAmount: string | null;
  sourceTxs: BridgeTxRecord[];
  destTxs: BridgeTxRecord[];
  sourceTxHash: string | null;
  /** As the source chain emitted it (nonce and fee still empty). */
  message: string | null;
  /** As Circle attested it (nonce, finality, fee and expiry filled in), verified against the burn before it is stored. */
  attestedMessage: string | null;
  attestation: string | null;
  messageHash: string | null;
  nonce: string | null;
  destTxHash: string | null;
  buyExecutionId: string | null;
  deadlineAt: string | null;
  note: string | null;
  error: string | null;
  resumeState: BridgeState | null;
  attempts: number;
  nextCheckAt: number;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewBridgeOp {
  /** Chosen by the caller when other rows must name it in the same transaction (a lane transfer's credits). */
  id?: string;
  /** PLANNED unless a lane transfer of paper mode is recorded as already delivered. */
  state?: "PLANNED" | "DELIVERED";
  kind?: BridgeKind;
  strategyId?: string | null;
  provider?: string | null;
  policyHash?: string | null;
  usdValue?: number | null;
  mode?: "live" | "paper";
  adapter: string;
  sourceChain: ChainKey;
  destChain: ChainKey;
  sourceWalletId: string;
  destWalletId: string;
  recipient: string;
  sourceAsset: string;
  destAsset: string;
  amount: string;
  plan: BridgePlan;
  createdBy: string;
  /** Defaults to now; a caller with a clock of its own passes it, so the row's day is the day it decided on. */
  createdAt?: string;
}

export type BridgeOpPatch = Partial<
  Omit<
    BridgeOpRow,
    | "id"
    | "state"
    | "adapter"
    | "kind"
    | "strategyId"
    | "provider"
    | "policyHash"
    | "usdValue"
    | "mode"
    | "sourceChain"
    | "destChain"
    | "sourceWalletId"
    | "destWalletId"
    | "recipient"
    | "sourceAsset"
    | "destAsset"
    | "amount"
    | "plan"
    | "planHash"
    | "createdBy"
    | "createdAt"
    | "updatedAt"
  >
> & { state?: BridgeState };

const COLUMNS: Record<keyof BridgeOpPatch, string> = {
  state: "state",
  receivedAmount: "received_amount",
  sourceTxs: "source_txs",
  destTxs: "dest_txs",
  sourceTxHash: "source_tx_hash",
  message: "message",
  attestedMessage: "attested_message",
  attestation: "attestation",
  messageHash: "message_hash",
  nonce: "nonce",
  destTxHash: "dest_tx_hash",
  buyExecutionId: "buy_execution_id",
  deadlineAt: "deadline_at",
  note: "note",
  error: "error",
  resumeState: "resume_state",
  attempts: "attempts",
  nextCheckAt: "next_check_at",
  approvedBy: "approved_by",
  approvedAt: "approved_at",
};

const JSON_COLUMNS = new Set<keyof BridgeOpPatch>(["sourceTxs", "destTxs"]);

/** The hash an approval names: the plan and the exact money it moves, so a changed plan can't ride on an old approval. */
export function planHashOf(op: {
  sourceChain: string;
  destChain: string;
  sourceWalletId: string;
  destWalletId: string;
  recipient: string;
  amount: string;
  plan: BridgePlan;
}): string {
  const { sourceChain, destChain, sourceWalletId, destWalletId, recipient, amount, plan } = op;
  return createHash("sha256").update(JSON.stringify({ sourceChain, destChain, sourceWalletId, destWalletId, recipient, amount, plan })).digest("hex");
}

function parse<T>(v: unknown, fallback: T): T {
  return typeof v === "string" && v ? (JSON.parse(v) as T) : fallback;
}

function bridgeRow(r: Row): BridgeOpRow {
  return {
    id: String(r.id),
    state: String(r.state) as BridgeState,
    adapter: String(r.adapter),
    kind: r.kind === "lane" ? "lane" : "manual",
    strategyId: str(r.strategy_id),
    provider: str(r.provider),
    policyHash: str(r.policy_hash),
    usdValue: r.usd_value === null || r.usd_value === undefined ? null : Number(r.usd_value),
    mode: r.mode === "paper" ? "paper" : "live",
    sourceChain: String(r.source_chain) as ChainKey,
    destChain: String(r.dest_chain) as ChainKey,
    sourceWalletId: String(r.source_wallet_id),
    destWalletId: String(r.dest_wallet_id),
    recipient: String(r.recipient),
    sourceAsset: String(r.source_asset),
    destAsset: String(r.dest_asset),
    amount: String(r.amount),
    plan: parse<BridgePlan>(r.plan, {} as BridgePlan),
    planHash: String(r.plan_hash),
    receivedAmount: str(r.received_amount),
    sourceTxs: parse<BridgeTxRecord[]>(r.source_txs, []),
    destTxs: parse<BridgeTxRecord[]>(r.dest_txs, []),
    sourceTxHash: str(r.source_tx_hash),
    message: str(r.message),
    attestedMessage: str(r.attested_message),
    attestation: str(r.attestation),
    messageHash: str(r.message_hash),
    nonce: str(r.nonce),
    destTxHash: str(r.dest_tx_hash),
    buyExecutionId: str(r.buy_execution_id),
    deadlineAt: str(r.deadline_at),
    note: str(r.note),
    error: str(r.error),
    resumeState: (str(r.resume_state) as BridgeState | null) ?? null,
    attempts: Number(r.attempts),
    nextCheckAt: Number(r.next_check_at),
    createdBy: String(r.created_by),
    approvedBy: str(r.approved_by),
    approvedAt: str(r.approved_at),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export function insertBridgeOp(store: Store, n: NewBridgeOp): BridgeOpRow {
  store.assertNotRemoved(n.sourceWalletId, n.destWalletId);
  const id = n.id ?? randomUUID();
  const t = n.createdAt ?? now();
  store.db
    .prepare(
      `INSERT INTO bridge_ops (id, state, adapter, kind, strategy_id, provider, policy_hash, usd_value, mode, source_chain, dest_chain, source_wallet_id, dest_wallet_id, recipient, source_asset, dest_asset, amount, plan, plan_hash, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      n.state ?? "PLANNED",
      n.adapter,
      n.kind ?? "manual",
      n.strategyId ?? null,
      n.provider ?? null,
      n.policyHash ?? null,
      n.usdValue ?? null,
      n.mode ?? "live",
      n.sourceChain,
      n.destChain,
      n.sourceWalletId,
      n.destWalletId,
      n.recipient,
      n.sourceAsset,
      n.destAsset,
      n.amount,
      JSON.stringify(n.plan),
      planHashOf(n),
      n.createdBy,
      t,
      t,
    );
  return getBridgeOp(store, id)!;
}

export function getBridgeOp(store: Store, id: string): BridgeOpRow | null {
  const row = store.db.prepare("SELECT * FROM bridge_ops WHERE id = ?").get(id) as Row | undefined;
  return row ? bridgeRow(row) : null;
}

export function listBridgeOps(
  store: Store,
  opts: { states?: readonly BridgeState[]; strategyId?: string; updatedSince?: string; limit?: number } = {},
): BridgeOpRow[] {
  const where: string[] = [];
  const args: string[] = [];
  if (opts.states?.length) {
    where.push(`state IN (${opts.states.map(() => "?").join(",")})`);
    args.push(...opts.states);
  }
  if (opts.strategyId !== undefined) {
    where.push("strategy_id = ?");
    args.push(opts.strategyId);
  }
  if (opts.updatedSince !== undefined) {
    where.push("updated_at >= ?");
    args.push(opts.updatedSince);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  return (store.db.prepare(`SELECT * FROM bridge_ops ${clause} ORDER BY created_at DESC LIMIT ?`).all(...args, opts.limit ?? 200) as Row[]).map(bridgeRow);
}

/** Operations the stepper may act on now: not finished, not waiting for a person, and due. */
export function dueBridgeOps(store: Store, nowMs: number): BridgeOpRow[] {
  const skip = [...BRIDGE_TERMINAL, "PLANNED", "REQUOTE_REQUIRED", "RECOVERY_REQUIRED"];
  return (
    store.db
      .prepare(`SELECT * FROM bridge_ops WHERE state NOT IN (${skip.map(() => "?").join(",")}) AND next_check_at <= ? ORDER BY created_at LIMIT 50`)
      .all(...skip, nowMs) as Row[]
  ).map(bridgeRow);
}

/**
 * Makes the lane transfers that wait for a payment on this wallet (a fill on their destination, a refund on their source) due now
 * instead of at their next poll. How many there were.
 */
export function hastenAwaited(store: Store, walletId: string): number {
  const res = store.db
    .prepare(
      "UPDATE bridge_ops SET next_check_at = 0 WHERE kind = 'lane' AND state = 'BRIDGE_PENDING' AND next_check_at > 0 AND (dest_wallet_id = ? OR source_wallet_id = ?)",
    )
    .run(walletId, walletId);
  return Number(res.changes);
}

/** Operations whose wallets must not take part in anything else: a transaction of theirs may be in a node's hands. */
export function bridgeHeldWallets(store: Store): Set<string> {
  const held = new Set<string>();
  for (const op of listBridgeOps(store, { states: ["SOURCE_SUBMITTED", "BRIDGE_PENDING"] })) {
    if (hasInFlight(op.sourceTxs)) held.add(op.sourceWalletId);
    if (hasInFlight(op.destTxs)) held.add(op.destWalletId);
  }
  return held;
}

/**
 * Another operation's transaction that holds this wallet's nonce: signed or sent, not known to be mined, by an operation under way.
 * A transaction signed meanwhile would take the number the node reports, and a node that doesn't hold the first one (a balanced public
 * endpoint) reports the same one: one of the two is then dropped. A transaction without a nonce (Solana's) holds nothing. One that
 * waits for the owner (RECOVERY_REQUIRED) doesn't either, as for the executor (bridgeHeldWallets): it would hold the wallet until they come.
 */
export function nonceHolder(store: Store, walletId: string, exceptOpId: string | null): { opId: string; tx: BridgeTxRecord } | null {
  for (const op of listBridgeOps(store, { states: ["SOURCE_SUBMITTED", "BRIDGE_PENDING"] })) {
    if (op.id === exceptOpId) continue;
    const txs = [...(op.sourceWalletId === walletId ? op.sourceTxs : []), ...(op.destWalletId === walletId ? op.destTxs : [])];
    const tx = txs.find((t) => inFlight(t) && t.signed.validity.nonce !== undefined);
    if (tx) return { opId: op.id, tx };
  }
  return null;
}

const liveApproval = (op: BridgeOpRow): boolean => op.sourceTxs.some((t) => t.label === "approve" && t.state !== "failed" && t.state !== "expired");

/**
 * Another operation whose approval for the same coin, wallet and adapter (so the same spender) is out and whose money has not left yet.
 * An ERC-20 approval is one number per spender: a second transfer's approval replaces it, or its deposit spends it, and the first then
 * finds no allowance for its own deposit. So from an approval's signature until its operation leaves SOURCE_SUBMITTED (the deposit is
 * mined, or the operation ends: it always does, at its order's deadline at the latest, whatever switch holds it back) nothing else
 * of that coin and spender is signed from the wallet. Another coin or another adapter's spender is not held: the nonce rule orders those.
 *
 * No circle: an operation that is held signs nothing, so it never has an approval of its own to hold the other with. Two that both
 * have one (rows from before this rule) are ordered by age: the older goes on.
 */
export function approvalHolder(store: Store, op: BridgeOpRow): BridgeOpRow | null {
  const mine = liveApproval(op);
  const rows = store.db
    .prepare(
      `SELECT id, rowid < (SELECT rowid FROM bridge_ops WHERE id = ?) older FROM bridge_ops
       WHERE state = 'SOURCE_SUBMITTED' AND id != ? AND source_wallet_id = ? AND source_asset = ? AND adapter = ? ORDER BY rowid`,
    )
    .all(op.id, op.id, op.sourceWalletId, op.sourceAsset, op.adapter) as { id: string; older: number }[];
  for (const r of rows) {
    const other = getBridgeOp(store, r.id);
    if (other && liveApproval(other) && (!mine || r.older === 1)) return other;
  }
  return null;
}

/** What a step may write without another step's decision being any less true: where the operation stands in its waiting. */
const PROGRESS = new Set(["note", "error", "attempts", "nextCheckAt", "updatedAt"]);
const factsOf = (op: BridgeOpRow): string => JSON.stringify(op, (key, value: unknown) => (PROGRESS.has(key) ? undefined : value));

const inFlight = (t: BridgeTxRecord): boolean => t.state === "signed" || t.state === "submitted";
/** A source transaction that may take the money, or has: with one of these the transfer can't end as "nothing was sent". */
const mayHaveLeft = (t: BridgeTxRecord): boolean => inFlight(t) || (t.state === "confirmed" && t.label !== "approve");
export const hasInFlight = (txs: readonly BridgeTxRecord[]): boolean => txs.some(inFlight);

/**
 * Moves an operation (or only updates it, when the patch has no state) while it is still in one of `from`; null when something else
 * moved it first. The check and the write are one statement, and a move that is not in BRIDGE_TRANSITIONS is refused: the state
 * machine is enforced here, not trusted to every caller.
 *
 * `seen`: the row the caller decided on. Its state alone doesn't show that another process (one that froze past its lock and woke up)
 * signed, sent or credited something since, so everything but PROGRESS must still be the same. And whatever the caller saw, FAILED,
 * which gives the money back to the pot, is refused while a source transaction may still take it or has taken it.
 */
export function transitionBridgeOp(store: Store, id: string, from: readonly BridgeState[], patch: BridgeOpPatch, seen?: BridgeOpRow): BridgeOpRow | null {
  if (patch.state) {
    for (const f of from) {
      if (f !== patch.state && !BRIDGE_TRANSITIONS[f].includes(patch.state)) throw new Error(`Bridge operation can't move from ${f} to ${patch.state}`);
    }
  }
  const sets: string[] = ["updated_at = ?"];
  const args: (string | number | null)[] = [now()];
  for (const key of Object.keys(patch) as (keyof BridgeOpPatch)[]) {
    const value = patch[key];
    if (value === undefined) continue;
    sets.push(`${COLUMNS[key]} = ?`);
    args.push(JSON_COLUMNS.has(key) ? JSON.stringify(value) : (value as string | number | null));
  }
  // A lane transfer that ends FAILED sent nothing the pot can't get back: the credits it consumed are open again, in the same write.
  return store.transaction(() => {
    const current = getBridgeOp(store, id);
    if (!current || (seen && factsOf(seen) !== factsOf(current))) return null;
    if (patch.state === "FAILED" && (patch.sourceTxs ?? current.sourceTxs).some(mayHaveLeft)) return null;
    const res = store.db
      .prepare(`UPDATE bridge_ops SET ${sets.join(", ")} WHERE id = ? AND state IN (${from.map(() => "?").join(",")})`)
      .run(...args, id, ...from);
    if (res.changes === 0) return null;
    if (patch.state === "FAILED") {
      store.db.prepare("UPDATE credits SET batch_id = NULL WHERE batch_id = ?").run(laneBatchId(id));
      // Owed to another lane again only while the strategy moves money between chains (ADR 0011).
      const off = store.db
        .prepare("SELECT s.id FROM bridge_ops b JOIN strategies s ON s.id = b.strategy_id WHERE b.id = ? AND b.kind = 'lane' AND s.lane_transfers = 0")
        .get(id) as { id: string } | undefined;
      if (off) store.releaseLaneReservations(off.id, []);
    }
    return getBridgeOp(store, id);
  });
}

/** The hash stored in place of an owner's approval: what the owner had allowed when the transfer was made. */
export function policyHashOf(cc: CrossChainSettings, mode: "live" | "paper"): string {
  const { enabled, autoLanes, maxBridgeFeePct, maxInTransitUsd, dailyTransferUsd } = cc;
  return createHash("sha256").update(JSON.stringify({ enabled, autoLanes, maxBridgeFeePct, maxInTransitUsd, dailyTransferUsd, mode })).digest("hex");
}

/**
 * Approvals of another policy than the current one are dropped (Store.updateSettings): one made under P1 never revives when the
 * limits go P1 -> P2 -> P1, the owner is asked again.
 */
export function dropStaleLaneApprovals(store: Pick<Store, "db">, cc: CrossChainSettings): void {
  store.db.prepare("DELETE FROM lane_approvals WHERE policy_hash != ?").run(policyHashOf(cc, "live"));
}

/** The strategy's lane set changed: its approvals of any other set go (ADR 0005), so an old one never revives. Null: a lane was added, so all of them go. */
export function dropOtherLaneSets(store: Pick<Store, "db">, strategyId: string, lanesHash: string | null): void {
  store.db.prepare("DELETE FROM lane_approvals WHERE strategy_id = ? AND lanes_hash IS NOT ?").run(strategyId, lanesHash);
}

/**
 * A strategy's set of lanes as an approval names it (ADR 0005): its chains, sorted, and those of them it only takes deposits on (ADR 0031). A
 * chain added or removed asks the owner again, and so does one that starts to buy: money was only ever moved away from it.
 */
export function lanesHashOf(chains: readonly ChainKey[], notBuying: readonly ChainKey[] = []): string {
  const sorted = (list: readonly ChainKey[]) => [...new Set(list)].sort();
  return createHash("sha256")
    .update(JSON.stringify(notBuying.length > 0 ? { chains: sorted(chains), notBuying: sorted(notBuying) } : sorted(chains)))
    .digest("hex");
}

/** Whether the owner approved this strategy's lane transfers for this set of lanes and this policy (ADR 0005). */
export function hasLaneApproval(store: Store, strategyId: string, lanesHash: string | undefined, policyHash: string): boolean {
  if (!lanesHash) return false;
  return (
    store.db.prepare("SELECT 1 FROM lane_approvals WHERE strategy_id = ? AND lanes_hash = ? AND policy_hash = ?").get(strategyId, lanesHash, policyHash) !==
    undefined
  );
}

/** Records the owner's approval of a strategy's lanes and policy, the only one it holds: an older one never revives. */
export function insertLaneApproval(
  store: Store,
  a: { strategyId: string; lanesHash: string; policyHash: string; opId: string; approvedBy: string; approvedAt: string },
): void {
  store.db
    .prepare("DELETE FROM lane_approvals WHERE strategy_id = ? AND NOT (lanes_hash = ? AND policy_hash = ?)")
    .run(a.strategyId, a.lanesHash, a.policyHash);
  store.db
    .prepare(
      "INSERT INTO lane_approvals (strategy_id, lanes_hash, policy_hash, op_id, approved_by, approved_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
    )
    .run(a.strategyId, a.lanesHash, a.policyHash, a.opId, a.approvedBy, a.approvedAt);
}

/** What a lane transfer writes into `credits.batch_id` of the credits it consumes: the way back from FAILED, and the sum its amount is checked against. */
export const laneBatchId = (opId: string): string => `lane:${opId}`;
/** The note of the credit the stepper writes for what a lane transfer paid (a fill, or a refund). One the owner settled says so after it. */
export const laneCreditNote = (opId: string, byOwner = false): string => (byOwner ? `lane:${opId}:owner` : `lane:${opId}`);

/** How long the last live lane transfers of a route took from approval to arrival, median seconds; null when none has arrived. */
export function usualTransferSec(store: Store, from: ChainKey, to: ChainKey): number | null {
  const rows = store.db
    .prepare(
      `SELECT (julianday(c.created_at) - julianday(b.approved_at)) * 86400 sec FROM bridge_ops b
       JOIN credits c ON c.transferred_from = b.id AND c.wallet_id = b.dest_wallet_id
       WHERE b.kind = 'lane' AND b.mode = 'live' AND b.source_chain = ? AND b.dest_chain = ? AND b.approved_at IS NOT NULL
       ORDER BY c.created_at DESC LIMIT 20`,
    )
    .all(from, to) as { sec: number }[];
  const sorted = rows.map((r) => r.sec).sort((a, b) => a - b);
  return sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)]!) : null;
}

/** Ended by a person or a switch: no failure of the lane. */
const STOPPED = /^(Cancelled by the owner|Moves between chains were turned off|The source wallet was disabled|Settled by )/;
/** This many failures in a row on one lane are said as errors, whatever they are. */
const RETRIES_SHOWN_AS_ERROR = 3;

type MovedPair = readonly [strategyId: string, sourceWalletId: string, sourceAsset: string, destChain: string];

/**
 * The live transfers of one lane that came to nothing in a row, newest first, back from `upTo` (or the last one): how many, how many of
 * them Relay refunded, and when the newest ended. A refund counts as a failure does: its money is owed again and the next transfer pays
 * the origin's fees again. A refunded transfer is one whose credit (transferred_from) is on its source wallet, written by the
 * stepper (laneCreditNote); one the owner settled by hand ends the row like any other they stopped, and its credit's note says so for
 * good (the transfer's own note is written over when it goes on to DELIVERED).
 */
export function failedMovesInARow(store: Store, pair: MovedPair, upTo?: string): { count: number; refunded: number; endedAt: string | null } {
  const rows = store.db
    .prepare(
      `SELECT b.state, b.error, b.note, b.updated_at,
         EXISTS (SELECT 1 FROM credits c WHERE c.transferred_from = b.id AND c.wallet_id = b.source_wallet_id AND c.note = 'lane:' || b.id) refunded
       FROM bridge_ops b WHERE b.kind = 'lane' AND b.mode = 'live' AND b.strategy_id = ? AND b.source_wallet_id = ? AND b.source_asset = ? AND b.dest_chain = ?
       AND b.approved_by IS NOT NULL ${upTo ? "AND b.rowid <= (SELECT rowid FROM bridge_ops WHERE id = ?)" : ""} ORDER BY b.rowid DESC LIMIT 20`,
    )
    .all(...pair, ...(upTo ? [upTo] : [])) as { state: string; error: string | null; note: string | null; updated_at: string; refunded: number }[];
  const refund = (r: (typeof rows)[number]) => (r.state === "SETTLED" || r.state === "DELIVERED") && r.refunded === 1 && !STOPPED.test(r.note ?? "");
  const end = rows.findIndex((r) => !refund(r) && (r.state !== "FAILED" || STOPPED.test(r.error ?? "")));
  const row = end < 0 ? rows : rows.slice(0, end);
  return { count: row.length, refunded: row.filter(refund).length, endedAt: rows[0]?.updated_at ?? null };
}

/**
 * Whether a lane transfer that ended with its money still in the pot is only tried again (BridgeOp.retry), not failed: its deposit is
 * proven never to have landed (the one way a lane's deposit is stored as expired, engine/bridge.ts), it is not the third failure in a row,
 * and the switches let the funder start another. Every other failure is an error at once.
 */
export function moveRetry(store: Store, op: BridgeOpRow): "pending" | "done" | null {
  if (op.kind !== "lane" || op.mode !== "live" || op.state !== "FAILED" || op.approvedBy === null || op.strategyId === null) return null;
  const last = op.sourceTxs.at(-1);
  if (last?.label !== "deposit" || last.state !== "expired" || STOPPED.test(op.error ?? "")) return null;
  const pair = [op.strategyId, op.sourceWalletId, op.sourceAsset, op.destChain] as const;
  if (failedMovesInARow(store, pair, op.id).count >= RETRIES_SHOWN_AS_ERROR) return null;
  const next = store.db
    .prepare(
      `SELECT 1 FROM bridge_ops WHERE kind = 'lane' AND mode = 'live' AND strategy_id = ? AND source_wallet_id = ? AND source_asset = ? AND dest_chain = ?
       AND rowid > (SELECT rowid FROM bridge_ops WHERE id = ?) AND approved_by IS NOT NULL LIMIT 1`,
    )
    .get(...pair, op.id);
  if (next) return "done";
  const s = store.getStrategy(op.strategyId);
  // The switches the store knows: the server's own one for live trading and the vault are not its to read.
  const off = laneSwitchOff(store.getSettings(), { paper: false, allowLive: true, vaultUnlocked: true });
  if (s?.lifecycle !== "active" || !s.laneTransfers || off) return null;
  const owed = store.db
    .prepare(
      "SELECT 1 FROM credits WHERE strategy_id = ? AND wallet_id = ? AND asset = ? AND reserved_for_lane = ? AND batch_id IS NULL AND simulated = 0 LIMIT 1",
    )
    .get(...pair);
  return owed ? "pending" : null;
}

/** The failed transfers nobody has to look at: only tried again (moveRetry). The feed's "failed" leaves them out, as the panel shows them. */
export function retriedMoveIds(store: Store): string[] {
  const failed = store.db
    .prepare(
      "SELECT id FROM bridge_ops WHERE kind = 'lane' AND mode = 'live' AND state = 'FAILED' AND approved_by IS NOT NULL AND json_extract(source_txs, '$[#-1].state') = 'expired'",
    )
    .all() as { id: string }[];
  return failed.flatMap(({ id }) => {
    const op = getBridgeOp(store, id);
    return op && moveRetry(store, op) ? [id] : [];
  });
}

export function publicBridgeOp(store: Store, op: BridgeOpRow): BridgeOp {
  const tx = (t: BridgeTxRecord) => ({ label: t.label, hash: t.signed.hash, state: t.state });
  return {
    id: op.id,
    state: op.state,
    adapter: op.adapter,
    kind: op.kind,
    strategyId: op.strategyId,
    mode: op.mode,
    sourceChain: op.sourceChain,
    destChain: op.destChain,
    sourceWalletId: op.sourceWalletId,
    destWalletId: op.destWalletId,
    recipient: op.recipient,
    sourceAsset: op.sourceAsset,
    destAsset: op.destAsset,
    amount: op.amount,
    // The provider's whole quote (calldata and all) stays in the database: the panel needs its figures, not the transaction.
    plan: op.plan.lane ? { ...op.plan, lane: { ...op.plan.lane, quote: { ...op.plan.lane.quote, raw: null } } } : op.plan,
    planHash: op.planHash,
    receivedAmount: op.receivedAmount,
    sourceTxs: op.sourceTxs.map(tx),
    destTxs: op.destTxs.map(tx),
    sourceTxHash: op.sourceTxHash,
    messageHash: op.messageHash,
    nonce: op.nonce,
    destTxHash: op.destTxHash,
    buyExecutionId: op.buyExecutionId,
    deadlineAt: op.deadlineAt,
    note: op.note === null ? null : redactSecrets(op.note),
    error: op.error === null ? null : redactSecrets(op.error),
    retry: moveRetry(store, op),
    dvfCode: transferErrorCode(op),
    resumeState: op.resumeState,
    createdBy: op.createdBy,
    approvedBy: op.approvedBy,
    createdAt: op.createdAt,
    updatedAt: op.updatedAt,
  };
}
