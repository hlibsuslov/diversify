import { z } from "zod";
import { BaseUnits, CrossChainSettings } from "./api.ts";
import { ChainKey } from "./chains.ts";

/**
 * Cross-chain: a read-only route planner and bridge operations for USDC (Circle CCTP). Nothing here moves money by itself:
 * the planner only compares, and a bridge operation needs the owner's flag, the owner's approval of one exact plan, and a
 * live, unlocked engine. A bridge is never atomic: the burn on the source chain and the mint on the destination are two
 * transactions, so an operation is a persisted state machine that is reconciled, never re-sent blindly.
 */

// ---------- route planner ----------

export const CrossChainRouteKind = z.enum([
  /** Buy the wanted token on the chain the money is on. */
  "local_buy",
  /** Buy another listed representation of the same underlying share on the same chain. */
  "alternative_representation",
  /** Use what a wallet already holds free of the wanted asset on another chain: nothing to buy, nothing moves. */
  "existing_balance",
  /** Bridge USDC to the chain that lists the wanted token (CCTP), then buy it there. */
  "bridge_then_buy",
  /** Do nothing yet: let the money accumulate until a purchase costs a sane share of it. */
  "accumulate",
]);
export type CrossChainRouteKind = z.infer<typeof CrossChainRouteKind>;

export const BridgeSpeed = z.enum(["standard", "fast"]);
export type BridgeSpeed = z.infer<typeof BridgeSpeed>;

export const CrossChainPreviewRequest = z
  .strictObject({
    /** The chain the money is on. */
    sourceChain: ChainKey,
    /** How much to place, in USD of the chain's stablecoin. */
    amountUsd: z.number().positive().max(1_000_000),
    /** The wanted asset: a listed token (all representations of its underlying are compared), or an underlying share by ticker. */
    target: z
      .strictObject({
        chain: ChainKey.optional(),
        token: z.string().min(1).max(100).optional(),
        underlying: z.string().min(1).max(32).optional(),
      })
      .refine((t) => (t.token !== undefined && t.chain !== undefined) !== (t.underlying !== undefined), {
        message: "Give either chain and token, or underlying",
      }),
    /** The wallet on the source chain that would pay; its free stablecoin balance is checked (never another strategy's pot). */
    walletId: z.string().min(1).max(100).optional(),
    /** CCTP transfer: standard (no protocol fee, attested at finality) or fast (a fee, attested at confirmation). Default standard. */
    speed: BridgeSpeed.optional(),
  })
  .describe("Compare routes for putting money into an asset across chains. Read-only.");
export type CrossChainPreviewRequest = z.infer<typeof CrossChainPreviewRequest>;

export const RouteCostLine = z.object({
  code: z.enum(["swap_fee", "approval_fee", "price_impact", "bridge_protocol_fee", "bridge_source_fee", "bridge_destination_fee", "idle"]),
  label: z.string(),
  /** USD for planning and comparison only; never used to build a transaction. Null when it can't be told. */
  usd: z.number().nullable(),
});

export const RouteToken = z.object({
  chain: ChainKey,
  address: z.string(),
  symbol: z.string().nullable(),
  provider: z.string().nullable(),
});

export const RouteOption = z.object({
  kind: CrossChainRouteKind,
  label: z.string(),
  /** The plan holds together: every part of it could be priced. */
  feasible: z.boolean(),
  /** This engine could carry it out today (the flag is on, both chains have an adapter). */
  executable: z.boolean(),
  /** Why it is not feasible or not executable, and what to do about it. */
  blockers: z.array(z.string()),
  /** The token the route ends with; null for accumulate. */
  token: RouteToken.nullable(),
  /** Where the purchase happens. */
  chain: ChainKey.nullable(),
  costs: z.array(RouteCostLine),
  totalCostUsd: z.number().nullable(),
  totalCostPct: z.number().nullable(),
  /** How long it takes at best and at worst. Null for routes with no time (accumulate). */
  timeSec: z.object({ min: z.number(), max: z.number() }).nullable(),
  /** Transactions to sign. */
  operations: z.number().int(),
  steps: z.array(z.string()),
  risks: z.array(z.string()),
  /** Data this route needed and did not have (run get_tradability for these, then ask again). */
  needs: z.array(z.string()),
});
export type RouteOption = z.infer<typeof RouteOption>;

export const CrossChainPreview = z.object({
  generatedAt: z.string(),
  sourceChain: ChainKey,
  amountUsd: z.number(),
  speed: BridgeSpeed,
  /** The bounds in force (Settings > cross-chain) and whether execution is on. */
  settings: CrossChainSettings,
  target: z.object({
    underlying: z.string().nullable(),
    representations: z.array(RouteToken.extend({ halted: z.boolean() })),
  }),
  /** What the wallet holds free on the source chain, USD of its stablecoin; null without a wallet or when it can't be read. */
  freeStableUsd: z.number().nullable(),
  options: z.array(RouteOption),
  recommended: z.object({ kind: CrossChainRouteKind, reason: z.string() }).nullable(),
  notes: z.array(z.string()),
});
export type CrossChainPreview = z.infer<typeof CrossChainPreview>;

// ---------- bridge operations ----------

export const BRIDGE_STATES = [
  "PLANNED",
  "APPROVED",
  "SOURCE_SUBMITTED",
  "SOURCE_CONFIRMED",
  "BRIDGE_PENDING",
  "DESTINATION_RECEIVED",
  "REQUOTE_REQUIRED",
  "DESTINATION_EXECUTION",
  "SETTLED",
  "DELIVERED",
  "RECOVERY_REQUIRED",
  "FAILED",
] as const;
export const BridgeState = z.enum(BRIDGE_STATES);
export type BridgeState = z.infer<typeof BridgeState>;

/**
 * The moves between states. FAILED is only reachable while no money has left the source wallet; once the burn is confirmed an
 * operation can only finish (DELIVERED) or wait for the owner (RECOVERY_REQUIRED, which resumes where it stopped).
 */
export const BRIDGE_TRANSITIONS: Record<BridgeState, readonly BridgeState[]> = {
  PLANNED: ["APPROVED", "FAILED"],
  APPROVED: ["SOURCE_SUBMITTED", "FAILED"],
  SOURCE_SUBMITTED: ["SOURCE_CONFIRMED", "FAILED", "RECOVERY_REQUIRED"],
  SOURCE_CONFIRMED: ["BRIDGE_PENDING", "RECOVERY_REQUIRED"],
  // BRIDGE_PENDING -> SETTLED is only a lane transfer whose money was refunded to the source wallet (engine/bridge.ts); the table can't
  // say "only" (the bridge_ops CHECK on states couldn't change without rebuilding the table), the stepper does.
  BRIDGE_PENDING: ["DESTINATION_RECEIVED", "SETTLED", "RECOVERY_REQUIRED"],
  DESTINATION_RECEIVED: ["REQUOTE_REQUIRED", "DESTINATION_EXECUTION", "SETTLED"],
  REQUOTE_REQUIRED: ["DESTINATION_EXECUTION", "SETTLED"],
  DESTINATION_EXECUTION: ["SETTLED", "REQUOTE_REQUIRED", "RECOVERY_REQUIRED"],
  SETTLED: ["DELIVERED"],
  DELIVERED: [],
  // RECOVERY_REQUIRED -> SETTLED is only a lane transfer the owner settled by hand (BridgeEngine.resolveLane), whatever came of the money.
  RECOVERY_REQUIRED: ["SOURCE_SUBMITTED", "SOURCE_CONFIRMED", "BRIDGE_PENDING", "DESTINATION_EXECUTION", "SETTLED"],
  FAILED: [],
};
export const BRIDGE_TERMINAL: readonly BridgeState[] = ["DELIVERED", "FAILED"];
/** States where the stepper has nothing to do until a person acts. */
export const BRIDGE_WAITING_FOR_OWNER: readonly BridgeState[] = ["PLANNED", "REQUOTE_REQUIRED", "RECOVERY_REQUIRED"];

/**
 * What a lane transfer (money between one strategy's own chains, chosen by the engine, never by a person) adds to its plan: the
 * provider's quote as it was read and verified, and the policy it was started under. The raw quote is kept whole: it is verified
 * again, against the operation alone, before every signature (nothing in it is believed twice).
 */
export const BridgeLanePlan = z.object({
  provider: z.string(),
  strategyId: z.string(),
  policyHash: z.string(),
  /** The strategy's set of lanes the transfer was made for (ADR 0005); absent from transfers made before the owner's approval existed. */
  lanesHash: z.string().optional(),
  quote: z.object({
    requestId: z.string(),
    /** What the quote says arrives, and the least the order guarantees (destination base units). */
    outAmount: BaseUnits,
    minOut: BaseUnits,
    /** Unix seconds: the order's own deadline. */
    expiresAt: z.number().int(),
    /** Unix ms by our clock when the quote arrived (a quote has no timestamp of its own). */
    quotedAt: z.number().int(),
    /** The origin network fee counted against the owner's limit, USD (ADR 0011); absent from transfers made before it was counted. */
    networkFeeUsd: z.number().optional(),
    /** What the move costs in all, that fee included, USD and % of the amount: the figure held against the owner's limit. Absent like it. */
    costUsd: z.number().optional(),
    costPct: z.number().optional(),
    raw: z.unknown(),
  }),
});
export type BridgeLanePlan = z.infer<typeof BridgeLanePlan>;

export const BridgePlan = z.object({
  /** The route's adapter ("cctp-v2", "relay"). */
  adapter: z.string(),
  speed: BridgeSpeed,
  /** CCTP finality threshold the burn asks for: 1000 fast, 2000 standard. */
  minFinalityThreshold: z.number().int(),
  /** Fee ceiling put in the burn (USDC base units): a fast transfer whose fee rises above it degrades to a standard one, never costs more. */
  maxFee: BaseUnits,
  /** The least the destination gets: the amount less the ceiling. */
  minReceive: BaseUnits,
  /** After the money arrives: buy this token with all of it, on the destination wallet. Null: bridge only. */
  buy: z.object({ token: z.string(), maxPriceImpactBps: z.number().int().min(1).max(2_000), slippageBps: z.number().int().min(1).max(1_000) }).nullable(),
  /** Past this many seconds between approval and arrival the buy is re-quoted by the owner instead of run on a stale plan. */
  maxWaitSec: z.number().int(),
  /** Lane transfers only. */
  lane: BridgeLanePlan.optional(),
});
export type BridgePlan = z.infer<typeof BridgePlan>;

export const BridgeTx = z.object({
  label: z.string(),
  hash: z.string(),
  state: z.enum(["signed", "submitted", "confirmed", "failed", "expired"]),
});

/** manual: the owner's own bridge. lane: the engine moving a strategy's money between its own chains (docs/CHAIN_LANES.md). */
export const BridgeKind = z.enum(["manual", "lane"]);
export type BridgeKind = z.infer<typeof BridgeKind>;

export const BridgeOp = z.object({
  id: z.string(),
  state: BridgeState,
  adapter: z.string(),
  kind: BridgeKind.optional(),
  /** Lane transfers: the strategy whose money moves. */
  strategyId: z.string().nullable().optional(),
  /** paper: a lane transfer made on paper, nothing was signed or sent. */
  mode: z.enum(["live", "paper"]).optional(),
  sourceChain: ChainKey,
  destChain: ChainKey,
  sourceWalletId: z.string(),
  destWalletId: z.string(),
  /** Who is minted the USDC on the destination (its address on that chain). */
  recipient: z.string(),
  sourceAsset: z.string(),
  destAsset: z.string(),
  /** Exactly what is burned on the source chain. */
  amount: BaseUnits,
  plan: BridgePlan,
  planHash: z.string(),
  /** What the destination actually received (measured), null until it did. */
  receivedAmount: BaseUnits.nullable(),
  sourceTxs: z.array(BridgeTx),
  destTxs: z.array(BridgeTx),
  /** The burn transaction, and the CCTP message it produced (nonce and hash identify it across both chains). */
  sourceTxHash: z.string().nullable(),
  messageHash: z.string().nullable(),
  nonce: z.string().nullable(),
  destTxHash: z.string().nullable(),
  buyExecutionId: z.string().nullable(),
  /** After this the operation asks for recovery instead of waiting for the attestation (ISO). */
  deadlineAt: z.string().nullable(),
  /** What the operation waits for, or why it stopped. */
  note: z.string().nullable(),
  error: z.string().nullable(),
  /**
   * A lane transfer that ended before any money left, with nothing lost: `pending`, the engine starts another for the same money;
   * `done`, it did. Null: nobody retries it, or it didn't end that way. Absent from older servers.
   */
  retry: z.enum(["pending", "done"]).nullable().optional(),
  /** The error's public code (DVF-BRG-001, …; see ERROR_CODES); null when there is no error. */
  dvfCode: z.string().nullable().optional(),
  /** The state a recovery resumes into. */
  resumeState: BridgeState.nullable(),
  createdBy: z.string(),
  approvedBy: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Lane transfers, in the list: how long this route's last ones took, median seconds. Left out until one has arrived. */
  usualSec: z.number().int().optional(),
});
export type BridgeOp = z.infer<typeof BridgeOp>;

export const BridgeOpCreate = z.strictObject({
  /** Pays and signs the burn: one of the owner's own wallets on the source chain (not a vault contract). */
  sourceWalletId: z.string().min(1).max(100),
  /** Receives the USDC: one of the owner's own wallets on the destination chain. With `buy` it also pays the purchase. */
  destWalletId: z.string().min(1).max(100),
  /** USDC base units to burn. It must be free on the source wallet: what no strategy's pot or open trade claims. */
  amount: BaseUnits,
  speed: BridgeSpeed.optional(),
  /** Buy this token on the destination with everything that arrives (bounds below); omit to bridge only. */
  buy: z
    .strictObject({
      token: z.string().min(1).max(100),
      maxPriceImpactBps: z.number().int().min(1).max(2_000).optional(),
      slippageBps: z.number().int().min(1).max(1_000).optional(),
    })
    .optional(),
});
export type BridgeOpCreate = z.infer<typeof BridgeOpCreate>;

export const BridgeOpApprove = z.strictObject({
  /** The hash of the plan being approved: a changed plan has another hash and needs a new approval. */
  planHash: z.string().min(16).max(128),
  confirm: z.literal(true),
});

export const BridgeOpList = z.array(BridgeOp);

/** What the adapters can bridge on this installation, per pair, and what stops a pair from being executed. */
/** What the live lane transfers use of the owner's two caps, as the server counts it when it checks them. */
export const LaneCapUsage = z.object({ inTransitUsd: z.number(), todayUsd: z.number() });
export type LaneCapUsage = z.infer<typeof LaneCapUsage>;

export const BridgeCapabilities = z.object({
  enabled: z.boolean(),
  /** Absent from older servers. */
  laneUsage: LaneCapUsage.optional(),
  adapters: z.array(
    z.object({
      id: z.string(),
      asset: z.string(),
      pairs: z.array(z.object({ from: ChainKey, to: ChainKey, supported: z.boolean(), executable: z.boolean(), reason: z.string().nullable() })),
    }),
  ),
});
export type BridgeCapabilities = z.infer<typeof BridgeCapabilities>;

/**
 * The owner settles a lane transfer that stopped for them (RECOVERY_REQUIRED): what became of the money. `arrived`: it was paid to the
 * destination wallet; `refunded`: it came back to the source wallet. Both name the deposit the monitor holds for it (its transaction)
 * and the amount that deposit has, so the credit is the wallet's own record and never a number typed in. `lost`: nothing is coming back.
 * `not_sent`: the owner looked its deposit up and it never landed; the pot gets its money back. The one outcome that also ends a bridge
 * the owner started, whose burn looks expired without a proof.
 */
export const BridgeOpResolve = z.strictObject({
  confirm: z.literal(true),
  outcome: z.enum(["arrived", "refunded", "lost", "not_sent"]),
  amount: BaseUnits.optional(),
  txHash: z.string().min(1).max(128).optional(),
});
export type BridgeOpResolve = z.infer<typeof BridgeOpResolve>;

/** Re-quote after a stale or failed purchase: buy again within (new) bounds, or keep the USDC where it arrived. */
export const BridgeOpRequote = z.strictObject({
  confirm: z.literal(true),
  keep: z.boolean().optional(),
  maxPriceImpactBps: z.number().int().min(1).max(2_000).optional(),
  slippageBps: z.number().int().min(1).max(1_000).optional(),
});
