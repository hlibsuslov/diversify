import { z } from "zod";
import { BaseUnits, FundingSource } from "./api.ts";
import { ChainKey } from "./chains.ts";
import { StrategyReadiness } from "./diagnostics.ts";

/**
 * One-time runs: one batch of a strategy's basket, bought with money already on its wallet, without switching the strategy on.
 * Three separate steps: prepare (a plan with its bounds and a hash), confirm (the owner's intent for exactly that plan, once),
 * execute (only within the confirmed bounds; anything material that changed needs a new plan and a new confirmation).
 */

/** Something that stops a run, with what to do about it. */
export const Blocker = z.object({ code: z.string(), message: z.string(), nextAction: z.string() });
export type Blocker = z.infer<typeof Blocker>;

/** Everything an agent needs to know before planning a run, in one answer. */
export const Preflight = z.object({
  strategyId: z.string(),
  chain: ChainKey,
  tradingMode: z.enum(["paper", "live"]),
  /** Buys of this run would be signed: "live" on a real chain, always on the simulator. */
  signs: z.boolean(),
  killSwitch: z.boolean(),
  vaultUnlocked: z.boolean(),
  chainHealthy: z.boolean(),
  chainError: z.string().nullable(),
  wallet: z.object({ id: z.string(), address: z.string() }),
  /** What the wallet holds that no pot or open trade claims, per asset. */
  funding: z.array(FundingSource),
  readiness: StrategyReadiness,
  blockers: z.array(Blocker),
});
export type Preflight = z.infer<typeof Preflight>;

export const RunPrepareRequest = z.strictObject({
  strategyId: z.string().min(1),
  /** What pays: an asset of the wallet (address, or "native"). */
  asset: z.string().min(1),
  /** Base units, or "max" for everything of it that is free on the wallet. */
  amount: z.union([BaseUnits, z.literal("max")]),
});

/** The limits a confirmation covers. Executing outside any of them needs a new plan and a new confirmation. */
export const RunBounds = z.object({
  asset: z.string(),
  amount: BaseUnits,
  /** The only tokens the run may buy. */
  tokens: z.array(z.string()),
  /** The most the run's network fees may come to, USD (null: no price to bound them; each buy still holds maxFeePct). */
  maxFeesUsd: z.number().nullable(),
  mode: z.enum(["paper", "live"]),
  expiresAt: z.string(),
});
export type RunBounds = z.infer<typeof RunBounds>;

export const RunPlanLeg = z.object({
  token: z.string(),
  symbol: z.string().nullable(),
  amountIn: BaseUnits,
  usdValue: z.number().nullable(),
  /** buy: bought in this run. kept: its share stays in the strategy's pot for the token (it can't be bought now). */
  action: z.enum(["buy", "kept"]),
  reason: z.string().nullable(),
  expectedOut: BaseUnits.nullable(),
  priceImpactBps: z.number().nullable(),
});

export const RunReportLeg = z.object({
  executionId: z.string(),
  token: z.string().nullable(),
  symbol: z.string().nullable(),
  status: z.string(),
  amountIn: BaseUnits,
  actualOut: BaseUnits.nullable(),
  txHash: z.string().nullable(),
  feeUsd: z.number().nullable(),
  error: z.string().nullable(),
});

export const RunReport = z.object({
  /** Every buy settled (confirmed, skipped, failed or cancelled). */
  done: z.boolean(),
  legs: z.array(RunReportLeg),
  confirmed: z.number().int(),
  spent: BaseUnits,
  /** What came back to the strategy's pot from buys that didn't go through, or were smaller. */
  returnedToPot: BaseUnits,
  /** What open buys still hold. */
  inFlight: BaseUnits,
  feesUsd: z.number(),
});

export const RunStatus = z.enum(["planned", "confirmed", "executing", "done", "expired", "superseded"]);

export const Run = z.object({
  id: z.string(),
  strategyId: z.string(),
  status: RunStatus,
  planHash: z.string(),
  bounds: RunBounds,
  legs: z.array(RunPlanLeg),
  feeEstimateUsd: z.number().nullable(),
  preflight: Preflight,
  batchId: z.string().nullable(),
  error: z.string().nullable(),
  report: RunReport.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Run = z.infer<typeof Run>;

export const RunConfirmRequest = z.strictObject({
  /** The hash of the plan the owner agreed to, as prepare returned it. */
  planHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** Required when the plan's mode is "live": the owner knows real funds move. */
  acknowledgeLive: z.boolean().optional(),
});
