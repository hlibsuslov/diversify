import { createHash, randomUUID } from "node:crypto";
import { BRIDGE_TERMINAL, BRIDGE_TRANSITIONS, type BridgeOp, type BridgePlan, type BridgeState, type ChainKey } from "@diversify/shared";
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
  /** What the destination received in this transaction, measured from its receipt (the mint). */
  amountOut?: string | null;
}

export interface BridgeOpRow {
  id: string;
  state: BridgeState;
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
}

export type BridgeOpPatch = Partial<
  Omit<
    BridgeOpRow,
    | "id"
    | "state"
    | "adapter"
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
  const id = randomUUID();
  const t = now();
  store.db
    .prepare(
      `INSERT INTO bridge_ops (id, state, adapter, source_chain, dest_chain, source_wallet_id, dest_wallet_id, recipient, source_asset, dest_asset, amount, plan, plan_hash, created_by, created_at, updated_at)
       VALUES (?, 'PLANNED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      n.adapter,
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

export function listBridgeOps(store: Store, opts: { states?: readonly BridgeState[]; limit?: number } = {}): BridgeOpRow[] {
  const where = opts.states?.length ? `WHERE state IN (${opts.states.map(() => "?").join(",")})` : "";
  return (store.db.prepare(`SELECT * FROM bridge_ops ${where} ORDER BY created_at DESC LIMIT ?`).all(...(opts.states ?? []), opts.limit ?? 200) as Row[]).map(
    bridgeRow,
  );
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

/** Operations whose wallets must not take part in anything else: a transaction of theirs may be in a node's hands. */
export function bridgeHeldWallets(store: Store): Set<string> {
  const held = new Set<string>();
  for (const op of listBridgeOps(store, { states: ["SOURCE_SUBMITTED", "BRIDGE_PENDING"] })) {
    if (op.sourceTxs.some((t) => t.state === "signed" || t.state === "submitted")) held.add(op.sourceWalletId);
    if (op.destTxs.some((t) => t.state === "signed" || t.state === "submitted")) held.add(op.destWalletId);
  }
  return held;
}

/**
 * Moves an operation (or only updates it, when the patch has no state) while it is still in one of `from`; null when something else
 * moved it first. The check and the write are one statement, and a move that is not in BRIDGE_TRANSITIONS is refused: the state
 * machine is enforced here, not trusted to every caller.
 */
export function transitionBridgeOp(store: Store, id: string, from: readonly BridgeState[], patch: BridgeOpPatch): BridgeOpRow | null {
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
  const res = store.db
    .prepare(`UPDATE bridge_ops SET ${sets.join(", ")} WHERE id = ? AND state IN (${from.map(() => "?").join(",")})`)
    .run(...args, id, ...from);
  return res.changes === 0 ? null : getBridgeOp(store, id);
}

export function publicBridgeOp(op: BridgeOpRow): BridgeOp {
  const tx = (t: BridgeTxRecord) => ({ label: t.label, hash: t.signed.hash, state: t.state });
  return {
    id: op.id,
    state: op.state,
    adapter: op.adapter,
    sourceChain: op.sourceChain,
    destChain: op.destChain,
    sourceWalletId: op.sourceWalletId,
    destWalletId: op.destWalletId,
    recipient: op.recipient,
    sourceAsset: op.sourceAsset,
    destAsset: op.destAsset,
    amount: op.amount,
    plan: op.plan,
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
    note: op.note,
    error: op.error,
    resumeState: op.resumeState,
    createdBy: op.createdBy,
    approvedBy: op.approvedBy,
    createdAt: op.createdAt,
    updatedAt: op.updatedAt,
  };
}
