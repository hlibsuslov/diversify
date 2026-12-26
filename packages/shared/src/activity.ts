import { z } from "zod";
import { ChainKey, normalizeAsset } from "./chains.ts";
import { BaseUnits, Deposit, Execution, Wallet, type ExecutionStatus } from "./api.ts";
import { BatchProgress } from "./batch-progress.ts";
import { BatchTiming } from "./buy-timing.ts";
import { BridgeOp } from "./crosschain.ts";

/**
 * The path of money through diversify: what funded a batch, what the batch bought, and where each
 * purchase went afterwards. The server builds these views from its tables; the helpers at the
 * bottom are the rules that turn raw executions into plain states, shared so the panel and the
 * dev mock read them the same way.
 */

const Id = z.string().min(1);
const Iso = z.string();
const Usd = z.number().nonnegative().nullable();

// ---------- Feed ----------

/** What the timeline shows: everything grouped by batch, or one kind of event. */
export const ActivityFeedType = z.enum(["all", "deposit", "buy", "move", "forward", "withdraw", "failed"]);
export type ActivityFeedType = z.infer<typeof ActivityFeedType>;

export const ActivityFeedQuery = z.object({
  type: ActivityFeedType.default("all"),
  chain: ChainKey.optional(),
  strategyId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ActivityFeedQuery = z.infer<typeof ActivityFeedQuery>;

// ---------- Batch trace ----------

/** deposit: a share of an incoming deposit. wallet: money already on the wallet. returned: a buy was held back and its money came back to the pot. */
export const TraceSourceKind = z.enum(["deposit", "wallet", "returned"]);
export type TraceSourceKind = z.infer<typeof TraceSourceKind>;

export const TraceSource = z.object({
  /** The pot credit that carried this money into the batch. */
  id: Id,
  kind: TraceSourceKind,
  at: Iso,
  asset: z.string(),
  /** What went into this batch: the strategy's share of the deposit, not necessarily all of it. */
  amount: BaseUnits,
  usdValue: Usd,
  deposit: Deposit.nullable(),
  /** Money a move between chains brought here. */
  moveId: Id.optional(),
  /** Returned money: the buy it came back from, and why it was held back. */
  returnedFrom: Id.nullable(),
  reason: z.string().nullable(),
});
export type TraceSource = z.infer<typeof TraceSource>;

/**
 * delivered: the tokens reached the destination (the swap paid it directly, or the forward arrived). in_transit: the forward is on its way. waiting: the buy has not finished yet.
 * failed: the forward did not go through. cancelled: nothing to deliver (buy or forward cancelled or failed).
 * kept: the tokens stay on the strategy wallet. none: not applicable (gas top-ups).
 */
export const DeliveryState = z.enum(["delivered", "in_transit", "waiting", "failed", "cancelled", "kept", "none"]);
export type DeliveryState = z.infer<typeof DeliveryState>;

export const TraceDelivery = z.object({
  state: DeliveryState,
  /** direct: the swap itself paid the destination (no second transaction). forward: bought to the wallet, then sent on. hold: stays on the wallet. */
  mode: z.enum(["direct", "forward", "hold", "none"]),
  /** direct and forward: the destination. hold: the strategy wallet's address. */
  address: z.string().nullable(),
  /** The address-book label of the destination, or the strategy wallet's label when kept. */
  label: z.string().nullable(),
  /** The forward transfer, once the buy confirmed. */
  execution: Execution.nullable(),
  /** Why nothing arrived (failed or cancelled). */
  reason: z.string().nullable(),
  /**
   * Direct deliveries only. true: the receipt proved how much the destination received. false: only the transaction and its
   * guaranteed minimum are known. null: not applicable, or not finished.
   */
  measured: z.boolean().nullable().optional(),
});
export type TraceDelivery = z.infer<typeof TraceDelivery>;

export const TraceLeg = z.object({
  execution: Execution,
  /** USD per unit of the token received, at the fill. */
  priceUsd: z.number().nullable(),
  delivery: TraceDelivery,
});
export type TraceLeg = z.infer<typeof TraceLeg>;

/** completed: all done. in_progress: something is still moving. partial: some parts did not happen. failed: nothing worked. stopped: held back on purpose. */
export const BatchHealth = z.enum(["completed", "in_progress", "partial", "failed", "stopped"]);
export type BatchHealth = z.infer<typeof BatchHealth>;

export const TraceBatch = z.object({
  id: Id,
  createdAt: Iso,
  chain: ChainKey,
  strategyId: Id,
  strategyName: z.string().nullable(),
  walletId: Id.nullable(),
  walletLabel: z.string().nullable(),
  walletAddress: z.string().nullable(),
  basketId: Id.nullable(),
  basketName: z.string().nullable(),
  /** Paper-test money (a simulated deposit): never real. */
  simulated: z.boolean(),
  totalUsd: Usd,
  plan: z.object({
    /** What the batch set out to buy ("cash" = the share kept in stablecoins). */
    legs: z.array(z.object({ asset: z.string(), shareBps: z.number(), targetWeightBps: z.number() })),
    gasTopUp: BaseUnits.nullable(),
    cashKeptUsd: z.number(),
    feeEstimateUsd: Usd,
  }),
});
export type TraceBatch = z.infer<typeof TraceBatch>;

/** Network fees a batch really paid: everything it sent (approvals, failed tries, the gas refill and forwards included) against what it bought. */
export const BatchFees = z.object({
  paidUsd: z.number(),
  boughtUsd: z.number(),
  pct: z.number(),
});
export type BatchFees = z.infer<typeof BatchFees>;

export const ActivityTrace = z.object({
  batch: TraceBatch,
  sources: z.array(TraceSource),
  legs: z.array(TraceLeg),
  health: BatchHealth,
  /** Where the time of its buys and transfers went (buy-timing.ts); null before any of them was measured. Absent from older servers. */
  timing: BatchTiming.nullable().optional(),
  /** Null before a buy confirmed, and while the fee of one isn't known (a paper buy pays none). Absent from older servers. */
  fees: BatchFees.nullable().optional(),
});
export type ActivityTrace = z.infer<typeof ActivityTrace>;

// ---------- Feed items ----------

export const BatchSummary = z.object({
  id: Id,
  createdAt: Iso,
  chain: ChainKey,
  strategyId: Id,
  strategyName: z.string().nullable(),
  simulated: z.boolean(),
  totalUsd: Usd,
  health: BatchHealth,
  /** Money in, grouped by kind and asset. */
  sources: z.array(z.object({ kind: TraceSourceKind, asset: z.string(), amount: BaseUnits, count: z.number().int() })),
  /** Tokens received, in leg order. */
  tokens: z.array(z.string()),
  buys: z.object({ total: z.number().int(), confirmed: z.number().int() }),
  gasTopUp: z.boolean(),
  delivery: z.object({
    mode: z.enum(["direct", "forward", "hold", "none"]),
    address: z.string().nullable(),
    label: z.string().nullable(),
    /** Of the delivered legs, how many were paid directly by the swap. */
    direct: z.number().int().optional(),
    delivered: z.number().int(),
    inTransit: z.number().int(),
    waiting: z.number().int(),
    failed: z.number().int(),
    cancelled: z.number().int(),
    kept: z.number().int(),
  }),
  /** The first error among the batch's transactions, if any. */
  error: z.string().nullable(),
  /** Bought vs left, since when, and what it waits for now (batch-progress.ts). Absent from servers before it existed. */
  progress: BatchProgress.optional(),
});
export type BatchSummary = z.infer<typeof BatchSummary>;

export const MoveStep = z.object({ key: z.enum(["approved", "signed", "sent", "arrived", "settled", "stopped", "failed"]), at: Iso });
export type MoveStep = z.infer<typeof MoveStep>;

/** A move between chains as the feed lists it: the operation, when each step happened, and what it came from and paid for. */
export const ActivityMove = z.object({
  op: BridgeOp,
  /** Where the money was credited once it was over: on the destination, or back on the source. Null before that. */
  outcome: z.enum(["arrived", "returned", "lost"]).nullable(),
  steps: z.array(MoveStep),
  depositIds: z.array(Id),
  batchIds: z.array(Id),
});
export type ActivityMove = z.infer<typeof ActivityMove>;

export const ActivityFeedItem = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), at: Iso, move: ActivityMove }),
  z.object({ kind: z.literal("batch"), at: Iso, batch: BatchSummary }),
  z.object({ kind: z.literal("deposit"), at: Iso, deposit: Deposit }),
  z.object({ kind: z.literal("execution"), at: Iso, execution: Execution }),
]);
export type ActivityFeedItem = z.infer<typeof ActivityFeedItem>;

/** Names for the ids in the history: every wallet and strategy, an archived or removed one too (ADR 0029). An erased one has none. */
export const HistoryNames = z.object({
  wallets: z.array(Wallet.pick({ id: true, label: true, chain: true, address: true })),
  strategies: z.array(z.object({ id: Id, name: z.string() })),
});
export type HistoryNames = z.infer<typeof HistoryNames>;

export const ActivityFeedPage = z.object({ items: z.array(ActivityFeedItem), total: z.number().int() });
export type ActivityFeedPage = z.infer<typeof ActivityFeedPage>;

// ---------- Rules ----------

type StatusClass = "ok" | "active" | "bad" | "off";

const STATUS_CLASS: Record<ExecutionStatus, StatusClass> = {
  held: "active",
  pending: "active",
  quoted: "active",
  simulated: "active",
  signed: "active",
  submitted: "active",
  confirmed: "ok",
  failed: "bad",
  skipped: "off",
  cancelled: "off",
};

/** How a batch is doing, from every transaction it started (buys, gas top-up, forwards). */
export function batchHealth(executions: readonly Pick<Execution, "status">[]): BatchHealth {
  const n: Record<StatusClass, number> = { ok: 0, active: 0, bad: 0, off: 0 };
  for (const e of executions) n[STATUS_CLASS[e.status]]++;
  if (n.active > 0) return "in_progress";
  if (n.bad > 0) return n.ok > 0 ? "partial" : "failed";
  if (n.off > 0) return n.ok > 0 ? "partial" : "stopped";
  return "completed";
}

const NO_DELIVERY: TraceDelivery = { state: "none", mode: "none", address: null, label: null, execution: null, reason: null };

const DIRECT_POLICIES = ["direct_or_defer", "direct_or_forward"];

/**
 * The mode a buy has, or (before it is quoted, `leg.delivery` is still empty) the one the engine will choose: the same rules as
 * the server's chooseDelivery. Nothing to pay (no recipient, or the recipient is the wallet itself) stays on the wallet, a contract
 * vault always buys to itself and forwards, otherwise the policy decides. A forward that already exists settles it.
 */
function plannedDelivery(
  leg: Pick<Execution, "chain" | "toAddress" | "delivery" | "deliveryPolicy">,
  forward: Execution | null,
  names: { walletAddress: string | null; walletIsVault?: boolean },
): "direct" | "forward" | "none" {
  if (leg.delivery) return leg.delivery;
  if (!leg.toAddress) return "none";
  if (forward) return "forward";
  if (names.walletAddress && normalizeAsset(leg.chain, leg.toAddress) === normalizeAsset(leg.chain, names.walletAddress)) return "none";
  if (names.walletIsVault) return "forward";
  return DIRECT_POLICIES.includes(leg.deliveryPolicy ?? "") ? "direct" : "forward";
}

/**
 * Where one bought leg went. `leg.toAddress` is the destination the strategy had when the batch was
 * planned. With `leg.delivery` "direct" the swap paid it itself and there is no forward; "none" and an empty address leave
 * the tokens on the strategy wallet; otherwise (forward, or an execution from before the mode was recorded) the buy gets a
 * forward once it confirms. Before the buy is quoted the mode is not stored yet and is worked out as the engine will (plannedDelivery).
 */
export function legDelivery(
  leg: Pick<Execution, "kind" | "status" | "chain" | "toAddress" | "error" | "delivery" | "outMeasured" | "deliveryPolicy">,
  forward: Execution | null,
  names: { destination: string | null; walletLabel: string | null; walletAddress: string | null; walletIsVault?: boolean },
): TraceDelivery {
  if (leg.kind === "gas_topup") return NO_DELIVERY;
  const bought = STATUS_CLASS[leg.status];
  const nothingBought = bought === "bad" || bought === "off";
  const buyReason = leg.error;

  const mode = plannedDelivery(leg, forward, names);
  if (leg.toAddress && mode === "direct") {
    const base = { mode: "direct" as const, address: leg.toAddress, label: names.destination, execution: null };
    // A deferred buy bought nothing, so it sends nothing: its money is back in the pot (kept for the token) and a later buy delivers.
    if (nothingBought) return { ...base, state: "cancelled", reason: buyReason, measured: null };
    if (bought === "ok") return { ...base, state: "delivered", reason: null, measured: leg.outMeasured !== false };
    return { ...base, state: "waiting", reason: null, measured: null };
  }

  if (leg.toAddress && mode === "forward") {
    const base = { mode: "forward" as const, address: leg.toAddress, label: names.destination, execution: forward };
    if (forward) {
      const s = STATUS_CLASS[forward.status];
      if (s === "ok") return { ...base, state: "delivered", reason: null };
      if (s === "active") return { ...base, state: "in_transit", reason: forward.error };
      if (forward.status === "cancelled") return { ...base, state: "cancelled", reason: forward.error };
      return { ...base, state: "failed", reason: forward.error };
    }
    if (nothingBought) return { ...base, state: "cancelled", reason: buyReason };
    return { ...base, state: bought === "ok" ? "none" : "waiting", reason: null };
  }

  const base = { mode: "hold" as const, address: names.walletAddress, label: names.walletLabel, execution: null };
  if (bought === "ok") return { ...base, state: "kept", reason: null };
  if (nothingBought) return { ...base, state: "cancelled", reason: buyReason };
  return { ...base, state: "waiting", reason: null };
}

type PaidFee = Pick<Execution, "feeUsd"> & Partial<Pick<Execution, "feeNative">>;
/** See BatchFees; `forwards`: the transfers that followed the batch's buys. */
export function batchFees(
  executions: readonly (Pick<Execution, "kind" | "status" | "feeUsd" | "usdValue"> & PaidFee)[],
  forwards: readonly PaidFee[],
): BatchFees | null {
  // A fee that was paid and isn't valued is not counted as nothing.
  if ([...executions, ...forwards].some((e) => e.feeUsd === null && BigInt(e.feeNative ?? "0") > 0n)) return null;
  const buys = executions.filter((e) => e.kind === "auto_buy" && e.status === "confirmed");
  if (buys.length === 0 || buys.some((e) => e.feeUsd === null || e.usdValue === null)) return null;
  const paidUsd = [...executions, ...forwards].reduce((n, e) => n + (e.feeUsd ?? 0), 0);
  const boughtUsd = buys.reduce((n, e) => n + (e.usdValue ?? 0), 0);
  return boughtUsd > 0 ? { paidUsd, boughtUsd, pct: (100 * paidUsd) / boughtUsd } : null;
}
