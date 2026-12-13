import { z } from "zod";
import { BaseUnits } from "./api.ts";
import { ChainKey } from "./chains.ts";

/** Whether a token can be bought on its chain right now (the engine's per-token availability). */
export const AssetStatus = z.object({
  chain: ChainKey,
  asset: z.string(),
  symbol: z.string().nullable(),
  state: z.enum(["available", "unavailable"]),
  /** no_route, not_tradable, quote_rejected, low_liquidity, price_impact, independent_price, premium, halted, no_reference_price, simulation_failed, reverted */
  reasonCode: z.string().nullable(),
  reason: z.string().nullable(),
  /** transient, infrastructure, asset, market, financial, permanent */
  errorClass: z.string().nullable(),
  failures: z.number().int().nonnegative(),
  /** ISO time of the next check; null when available. */
  nextCheckAt: z.string().nullable(),
  lastFailureAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
});
export type AssetStatus = z.infer<typeof AssetStatus>;

export const LegAudit = z.object({
  executionId: z.string(),
  strategyId: z.string(),
  batchId: z.string().nullable(),
  kind: z.string(),
  status: z.string(),
  asset: z.string(),
  assetOut: z.string().nullable(),
  planned: BaseUnits,
  spent: BaseUnits,
  returned: BaseUnits,
  unbacked: BaseUnits,
  inFlight: BaseUnits,
  orphaned: BaseUnits,
  uncertain: z.string().nullable(),
  txHash: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
});
export type LegAudit = z.infer<typeof LegAudit>;

const SignedUnits = z.string().regex(/^-?\d+$/);

/** One input asset of a strategy's books: deposited = available + ignored + spent + inFlight + cashKept + unbacked + orphaned + unexplained. */
export const AssetLedger = z.object({
  asset: z.string(),
  deposited: BaseUnits,
  available: BaseUnits,
  ignored: BaseUnits,
  spent: BaseUnits,
  inFlight: BaseUnits,
  cashKept: BaseUnits,
  unbacked: BaseUnits,
  orphaned: BaseUnits,
  returned: BaseUnits,
  unexplained: SignedUnits,
});

export const StrategyReconciliation = z.object({
  strategyId: z.string(),
  name: z.string(),
  chain: ChainKey,
  walletId: z.string(),
  assets: z.array(AssetLedger),
  orphans: z.array(LegAudit),
  uncertain: z.array(LegAudit),
  balanced: z.boolean(),
});

export const WalletCheck = z.object({
  walletId: z.string(),
  chain: ChainKey,
  asset: z.string(),
  claimed: BaseUnits,
  balance: BaseUnits.nullable(),
  shortfall: BaseUnits.nullable(),
  error: z.string().nullable(),
});

export const ReconciliationReport = z.object({
  generatedAt: z.string(),
  strategies: z.array(StrategyReconciliation),
  wallets: z.array(WalletCheck),
  balanced: z.boolean(),
});
export type ReconciliationReport = z.infer<typeof ReconciliationReport>;

export const RepairItem = z.object({ executionId: z.string(), strategyId: z.string(), asset: z.string(), amount: BaseUnits, reason: z.string() });
export const RepairResult = z.object({
  dryRun: z.boolean(),
  items: z.array(RepairItem),
  skipped: z.array(z.object({ executionId: z.string(), reason: z.string() })),
  applied: z.number().int().nonnegative(),
});
export type RepairResult = z.infer<typeof RepairResult>;

/** The phrase the owner types to let a repair write credits back to the pots. */
export const REPAIR_CONFIRMATION = "RETURN TO POT";
export const RepairRequest = z.strictObject({
  /** The buys to repair, from a dry run: nothing else is touched. */
  executionIds: z.array(z.string().min(1).max(64)).min(1).max(500),
  confirm: z.literal(REPAIR_CONFIRMATION),
});

/** A source of reference prices and how it is doing. */
export const ProviderStatus = z.object({
  id: z.string(),
  kind: z.enum(["reference_price", "rpc", "aggregator"]),
  label: z.string(),
  configured: z.boolean(),
  state: z.enum(["healthy", "degraded", "open", "disabled"]),
  consecutiveFailures: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  /** ISO time until which it is skipped (circuit open), or null. */
  openUntil: z.string().nullable(),
});
export type ProviderStatus = z.infer<typeof ProviderStatus>;
