import { z } from "zod";
import { BaseUnits, Strategy, StrategyLifecycle } from "./api.ts";
import { ChainKey } from "./chains.ts";
import { ConvertSendPot } from "./convert.ts";

const Id = z.string().min(1);

/** What happens to a closing strategy's pot (money not yet spent). Bought tokens are never sold: they stay in the wallet. */
export const ClosePotAction = z.discriminatedUnion("action", [
  /** The money stays in the wallet, no longer set aside for any strategy: the owner can withdraw it or fund another strategy. */
  z.strictObject({ action: z.literal("release") }),
  /** Moved to another open strategy on the same wallet (nothing moves on chain: the money is already there). */
  z.strictObject({ action: z.literal("transfer"), strategyId: Id }),
  /**
   * Sent back to the chain's primary wallet: exactly this strategy's pot, per asset (never the wallet's whole balance, which other
   * strategies on a shared wallet may own). Owner only. Money that buys still settling give back later stays on the wallet.
   */
  z.strictObject({ action: z.literal("return_primary") }),
  /** Sent to an address-book address or another wallet of this installation: the strategy's pot only. Owner only. */
  z.strictObject({ action: z.literal("send"), to: z.string().min(20) }),
  /**
   * Converted into one asset the owner picks, which goes to an allowed recipient (the wallet itself, the primary wallet, another own
   * wallet, an address-book address): exactly this strategy's pot, per asset, each input a manual buy with the engine's price
   * checks. An input that fails them stays on the wallet, released. Owner only.
   */
  ConvertSendPot,
  /**
   * One last batch of the basket first (the strategy's price protection and limits as they are), then closed: what it can't buy
   * stays in the wallet, released, once its buys have settled.
   */
  z.strictObject({ action: z.literal("final_investment") }),
]);
export type ClosePotAction = z.infer<typeof ClosePotAction>;

export const CLOSE_CONFIRMATION = "CLOSE STRATEGY";

export const StrategyCloseRequest = z.strictObject({
  pot: ClosePotAction,
  /** Must be exactly CLOSE_CONFIRMATION: closing can't be undone. */
  confirm: z.string(),
});
export type StrategyCloseRequest = z.infer<typeof StrategyCloseRequest>;

export const StrategyClosePreview = z.object({
  strategyId: Id,
  name: z.string(),
  lifecycle: StrategyLifecycle,
  /** Whether it can be closed now; if not, `blockers` say why. */
  closable: z.boolean(),
  blockers: z.array(z.object({ code: z.string(), message: z.string(), nextAction: z.string() })),
  /** The pot that would be released or transferred (open credits, kept-for-token money included). */
  pot: z.array(z.object({ asset: z.string(), symbol: z.string().nullable(), amount: BaseUnits, simulated: z.boolean() })),
  /** Buys not signed yet: cancelled on close, their money back in the pot first. */
  cancellable: z.array(z.object({ executionId: Id, asset: z.string(), status: z.string() })),
  /** Buys already signed or sent: they settle on chain; what comes back follows the pot action. */
  unsettled: z.array(z.object({ executionId: Id, asset: z.string(), status: z.string(), txHash: z.string().nullable() })),
  /** Open strategies on the same wallet the pot can go to. */
  transferTargets: z.array(z.object({ strategyId: Id, name: z.string() })),
  /** One-time runs prepared or confirmed and not executed: superseded on close. */
  openRuns: z.number().int(),
  /** Tokens bought stay in the wallet; closing sells nothing. */
  note: z.string(),
});
export type StrategyClosePreview = z.infer<typeof StrategyClosePreview>;

export const StrategyCloseResult = z.object({
  strategy: Strategy,
  /** The withdrawals that send the pot out (return_primary, send): one operation, one per asset. */
  withdrawals: z
    .object({ groupId: z.string(), executionIds: z.array(z.string()) })
    .nullable()
    .optional(),
  /** The conversions that turn the pot into the chosen asset (convert_send): one buy per input, read with GET /api/convert/:groupId. */
  conversion: z
    .object({ groupId: z.string(), executionIds: z.array(z.string()) })
    .nullable()
    .optional(),
  /** Buys of a final investment, before the strategy closes. */
  finalBuys: z.number().int().optional(),
  /** Unsigned buys cancelled (their money went back to the pot first). */
  cancelled: z.number().int(),
  /** Pot credits released or transferred. */
  moved: z.number().int(),
  /** One-time runs that were prepared or confirmed and are now superseded. */
  supersededRuns: z.number().int(),
});
export type StrategyCloseResult = z.infer<typeof StrategyCloseResult>;

/** Why a strategy can't buy now, as a code an agent can act on. */
export const BlockingReason = z.enum([
  "STRATEGY_DISABLED",
  "STRATEGY_CLOSED",
  "KILL_SWITCH",
  "VAULT_LOCKED",
  "POT_EMPTY",
  "MARKET_CLOSED",
  "SCHEDULE",
  "BELOW_MINIMUM",
  "FEES_TOO_HIGH",
  "TOKENS_SET_ASIDE",
  "STALE_PLAN",
  "WAITING",
]);
export type BlockingReason = z.infer<typeof BlockingReason>;
export const PlanNextAction = z.enum([
  "NONE",
  "REPLAN",
  "RESUME_TRADING",
  "UNLOCK_VAULT",
  "ENABLE_STRATEGY",
  "FUND_STRATEGY",
  "WAIT_FOR_MARKET",
  "WAIT_FOR_SCHEDULE",
  "WAIT_FOR_DEPOSITS",
  "WAIT",
]);
export type PlanNextAction = z.infer<typeof PlanNextAction>;

/**
 * A strategy's money and plans, structured (base units per asset, USD where priced): what is free in its pot, what earlier
 * plans keep for a token, what unsigned buys hold, what is signed and still settling, whether plans of an earlier
 * configuration are left, and whether it can buy now.
 */
const StrategyPlanStateBase = z.object({
  strategyId: z.string(),
  checkedAt: z.string(),
  configurationVersion: z.number().int(),
  configFingerprint: z.string(),
  lifecycle: StrategyLifecycle,
  enabled: z.boolean(),
  funds: z.array(
    z.object({
      asset: z.string(),
      symbol: z.string().nullable(),
      decimals: z.number().int().nullable(),
      /** Everything the pot holds of it (available + reserved). */
      total: BaseUnits,
      /** Free to plan: unreserved, or reserved by a plan that no longer holds. */
      available: BaseUnits,
      /** Kept for a token by a current plan (policy "keep"). */
      reserved: BaseUnits,
      /** Of available: reserved by a plan of an earlier configuration (free for the planner; replan writes it down). */
      staleReserved: BaseUnits,
      /** Out of the pot in buys not signed yet. */
      unsignedBuys: BaseUnits,
      /** Out of the pot in buys signed or sent, still settling: not reusable until they do. */
      pendingSettlement: BaseUnits,
    }),
  ),
  totalUsd: z.number().nullable(),
  availableUsd: z.number().nullable(),
  reservedUsd: z.number().nullable(),
  pendingSettlementUsd: z.number().nullable(),
  /** Unsigned buys and reservations left by earlier configurations. */
  stalePlans: z.number().int(),
  requiresReplanning: z.boolean(),
  canExecuteNow: z.boolean(),
  blockingReasons: z.array(BlockingReason),
  waitingReason: z.string().nullable(),
  nextCheckAt: z.string().nullable(),
  nextAction: PlanNextAction,
});

/**
 * One lane of a strategy with a basket on several chains, as the strategy itself is above: its own wallet's pot, the buys it would
 * make there, and what keeps it from buying. Money owed to a lane is not in its funds until it has moved.
 */
export const LanePlanState = StrategyPlanStateBase.pick({
  funds: true,
  totalUsd: true,
  availableUsd: true,
  reservedUsd: true,
  pendingSettlementUsd: true,
  stalePlans: true,
  canExecuteNow: true,
  blockingReasons: true,
  waitingReason: true,
  nextCheckAt: true,
  nextAction: true,
}).extend({ chain: ChainKey, walletId: z.string() });
export type LanePlanState = z.infer<typeof LanePlanState>;

export const StrategyPlanState = StrategyPlanStateBase.extend({
  /** The strategy's other chains, each read on its own wallet; everything above is its own chain's lane. Absent on a single-chain strategy. */
  lanes: z.array(LanePlanState).optional(),
});
export type StrategyPlanState = z.infer<typeof StrategyPlanState>;

export const ReplanRequest = z.strictObject({
  /** Default true: report what would change, change nothing. */
  dryRun: z.boolean().default(true),
});

export const ReplanResult = z.object({
  strategyId: z.string(),
  dryRun: z.boolean(),
  configurationVersion: z.number().int(),
  configFingerprint: z.string(),
  staleBuys: z.array(z.object({ executionId: z.string(), token: z.string().nullable(), asset: z.string(), amount: BaseUnits, status: z.string() })),
  staleReservations: z.array(z.object({ creditId: z.string(), token: z.string(), asset: z.string(), amount: BaseUnits })),
  inFlight: z.array(
    z.object({
      executionId: z.string(),
      token: z.string().nullable(),
      asset: z.string(),
      amount: BaseUnits,
      status: z.string(),
      txHash: z.string().nullable(),
    }),
  ),
  cooldownCleared: z.boolean(),
  /** The state after (or, for a dry run, as it is now). */
  state: StrategyPlanState,
});
export type ReplanResult = z.infer<typeof ReplanResult>;

/** The owner's primary wallet of a chain: one of this installation's wallets, or an address-book address. */
export const PrimaryWallet = z.object({
  chain: z.string(),
  kind: z.enum(["wallet", "address"]),
  walletId: z.string().nullable(),
  address: z.string(),
  label: z.string().nullable(),
  setAt: z.string(),
});
export type PrimaryWallet = z.infer<typeof PrimaryWallet>;

export const PrimaryWallets = z.object({
  primary: z.array(PrimaryWallet),
  /** Chains without one: the likeliest wallet, for the owner to confirm (never set by itself). */
  suggestions: z.array(z.object({ chain: z.string(), walletId: z.string(), address: z.string(), label: z.string(), reason: z.string() })),
});

export const PrimaryWalletSet = z.union([z.strictObject({ walletId: z.string().min(1) }), z.strictObject({ address: z.string().min(20) })]);

/**
 * What a wallet holds against what its strategies' books claim, per asset: free is money no strategy owns (unassigned
 * deposits, left-overs of closed strategies, gas), which the owner may withdraw without touching another strategy's pot.
 */
export const WalletResiduals = z.object({
  walletId: z.string(),
  checkedAt: z.string(),
  assets: z.array(
    z.object({
      asset: z.string(),
      symbol: z.string(),
      decimals: z.number().int(),
      balance: BaseUnits,
      /** Open pots of the wallet's strategies (closed ones claim nothing). */
      claimedByPots: BaseUnits,
      /** In buys and withdrawals not settled yet. */
      inFlight: BaseUnits,
      /** balance - claimed - in flight; negative: the books claim more than the chain holds (run a reconciliation). */
      free: z.string(),
      usdValue: z.number().nullable(),
      strategies: z.array(z.object({ strategyId: z.string(), name: z.string(), lifecycle: StrategyLifecycle, amount: BaseUnits })),
    }),
  ),
});
export type WalletResiduals = z.infer<typeof WalletResiduals>;

/** What a service key is for: swap quotes, transfers between a strategy's chains, reference prices, the market-cap ranking. */
export const ProviderKeyRole = z.enum(["swaps", "transfers", "prices", "ranking"]);
export type ProviderKeyRole = z.infer<typeof ProviderKeyRole>;

/** One provider setting as the panel shows it: never the secret itself. */
export const ProviderSetting = z.object({
  /** rpc:<chain>, or a service key's id (jupiter, uniswap, relay, pyth, coingecko, ...) */
  id: z.string(),
  kind: z.enum(["rpc", "key"]),
  label: z.string(),
  purpose: z.string(),
  /** Where the value in use comes from: the environment (wins), the panel, the built-in public default, or nothing. */
  source: z.enum(["env", "panel", "default", "none"]),
  /** Masked: a key's last four characters, an RPC endpoint's host. */
  values: z.array(z.string()),
  required: z.boolean(),
  freeTier: z.string(),
  getItAt: z.string(),
  /** What setting it changes. */
  effect: z.string(),
  /** Whether a saved change reaches the running engine at once, or waits for the next start. */
  applies: z.enum(["now", "restart"]),
  /** What a service key serves: its role, and the chains it matters on (none: not tied to a chain). Absent for an RPC item. */
  unlocks: z.object({ role: ProviderKeyRole, chains: z.array(z.string()) }).optional(),
  /** The execution venue (a key of settings.venues) that does not run without this key. */
  venue: z.string().optional(),
});
export const ProviderSettingsView = z.object({
  items: z.array(ProviderSetting),
  /** Saved values that the running engine doesn't use yet: they take effect at the next start. */
  restartRequired: z.boolean(),
});
export const ProviderSettingsUpdate = z.strictObject({
  rpc: z.record(z.string(), z.array(z.string().min(8).max(500)).max(5)).optional(),
  /** Service keys by provider id, as GET lists them: a string sets, null removes. Any provider the server knows; the fields below are the older way for four of them. */
  keys: z.record(z.string(), z.string().max(200).nullable()).optional(),
  jupiterApiKey: z.string().max(200).nullable().optional(),
  uniswapApiKey: z.string().max(200).nullable().optional(),
  pythApiKey: z.string().max(200).nullable().optional(),
  coingeckoApiKey: z.string().max(200).nullable().optional(),
});
export const ProviderTestRequest = z.strictObject({
  id: z.string(),
  /** A value to test before saving it; without it, the saved or environment value is tested. */
  value: z.string().max(500).optional(),
});
export const ProviderTestResult = z.object({
  id: z.string(),
  ok: z.boolean(),
  results: z.array(z.object({ target: z.string(), ok: z.boolean(), latencyMs: z.number().nullable(), message: z.string() })),
});
