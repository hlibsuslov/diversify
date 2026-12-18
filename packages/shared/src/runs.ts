import { z } from "zod";
import { BaseUnits, BatchCosts, BuyCheck, FundingSource, StrategyLane } from "./api.ts";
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
  /** The chain this preflight is for: the strategy's own, or the lane asked for (see `walletId` of the preflight query). */
  chain: ChainKey,
  tradingMode: z.enum(["paper", "live"]),
  /** Buys of this run would be signed: "live" on a real chain, always on the simulator. */
  signs: z.boolean(),
  killSwitch: z.boolean(),
  vaultUnlocked: z.boolean(),
  chainHealthy: z.boolean(),
  chainError: z.string().nullable(),
  wallet: z.object({ id: z.string(), address: z.string() }),
  /** A strategy with a basket on several chains: its wallet on each chain, the strategy's own first. A run pays from one of them. */
  lanes: z.array(StrategyLane).optional(),
  /** What the wallet holds that no pot or open trade claims, per asset. */
  funding: z.array(FundingSource),
  readiness: StrategyReadiness,
  /**
   * How many tokens a batch buys and why: the basket's size, the strategy's maxAssetsPerBuy, and what the fee limit allows for the
   * money at hand. A note says what limits it and what would change that.
   */
  allocation: z
    .object({
      basketTokens: z.number().int(),
      maxAssetsPerBuy: z.union([z.number().int(), z.literal("auto"), z.literal("all")]),
      /** The smallest buy the fee limit allows, USD; null when it can't be told. */
      smallestBuyUsd: z.number().nullable(),
      /** USD the estimate is for: the pot, else the strategy's free balance on the wallet. */
      forUsd: z.number().nullable(),
      /** Tokens one batch of forUsd can buy within the fee limit. */
      feasibleTokens: z.number().int().nullable(),
      limitedBy: z.enum(["setting", "fees", "basket", "unknown"]),
      note: z.string(),
    })
    .optional(),
  blockers: z.array(Blocker),
});
export type Preflight = z.infer<typeof Preflight>;

export const RunPrepareRequest = z.strictObject({
  strategyId: z.string().min(1),
  /** What pays: an asset of the wallet (address, or "native"). */
  asset: z.string().min(1),
  /** Base units, or "max" for everything of it that is free on the wallet. */
  amount: z.union([BaseUnits, z.literal("max")]),
  /**
   * The wallet that pays: one of the strategy's lanes (preflight.lanes), and the run buys that chain's tokens. Left out: the
   * strategy's own wallet, as before.
   */
  walletId: z.string().min(1).optional(),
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
  /** The lane's wallet the run pays from, when it is not the strategy's own. */
  walletId: z.string().optional(),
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
  /** The executor's own checks on the quote (buy-checks): ok, or what it would do instead and why. */
  check: BuyCheck.nullable().optional(),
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
  costs: BatchCosts.nullable().optional(),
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
