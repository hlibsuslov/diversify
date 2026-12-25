import { z } from "zod";
import { ApiKeyScope, BaseUnits } from "./api.ts";
import { ChainKey } from "./chains.ts";
import { KeyBounds } from "./key-bounds.ts";
import { LimitHit } from "./limits.ts";
import { StockBuyWindow } from "./pricing-policy.ts";
import { KeySendLimit } from "./send.ts";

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
  /** Moved here from a closed strategy on the same wallet (counted with deposited). */
  transferredIn: BaseUnits,
  /** Moved to another strategy when this one closed. */
  transferredOut: BaseUnits,
  /** Released to the wallet when this one closed: no longer set aside for any strategy. */
  released: BaseUnits,
  /** Bought by the pot's conversions into this asset for a stock buy (counted with deposited; absent from older servers). */
  convertedIn: BaseUnits.default("0"),
  /** Sent off the wallet by a withdrawal the owner confirmed with the master password (ADR 0006); absent from older servers. */
  withdrawn: BaseUnits.default("0"),
  /** Brought from the strategy's other chains by lane transfers (arrivals and refunds; counted with deposited), and taken by them; absent from older servers. */
  movedIn: BaseUnits.default("0"),
  movedOut: BaseUnits.default("0"),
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
  /**
   * Buys among executionIds whose swap was given up as expired, which the owner checked on an explorer and found never landed.
   * Without this an expired swap is never repaired: the RPC's "expired" is not a proof.
   */
  expiredVerified: z.array(z.string().min(1).max(64)).max(500).optional(),
  /**
   * Withdrawals among executionIds that ended unconfirmed while a transfer of theirs may have gone, which the owner checked and found
   * sent: the strategies' money they took stays taken and is no longer held (ADR 0006).
   */
  sentVerified: z.array(z.string().min(1).max(64)).max(500).optional(),
  confirm: z.literal(REPAIR_CONFIRMATION),
});
export type RepairRequest = z.infer<typeof RepairRequest>;

/**
 * An outside source and how it is doing. kind "catalog": a list the asset catalog is built from; "degraded" when it has not been read
 * whole for twice as long as it should, `openUntil` when a failed one is asked again.
 */
export const ProviderStatus = z.object({
  id: z.string(),
  kind: z.enum(["reference_price", "rpc", "aggregator", "catalog"]),
  label: z.string(),
  configured: z.boolean(),
  state: z.enum(["healthy", "degraded", "open", "disabled"]),
  consecutiveFailures: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  /** ISO time until which it is skipped (circuit open), or null. */
  openUntil: z.string().nullable(),
  /**
   * RPC endpoints: what it can do, from its recent answers per kind of request (read balances and accounts, transaction history,
   * single transactions, preparing and sending), and one word for all of it. Never from a probe that sends anything.
   */
  condition: z.enum(["healthy", "degraded", "rate_limited", "access_denied", "history_unavailable", "offline"]).optional(),
  capabilities: z
    .object({
      read: z.enum(["ok", "rate_limited", "access_denied", "unavailable", "unknown"]),
      history: z.enum(["ok", "rate_limited", "access_denied", "unavailable", "unknown"]),
      transactions: z.enum(["ok", "rate_limited", "access_denied", "unavailable", "unknown"]),
      send: z.enum(["ok", "rate_limited", "access_denied", "unavailable", "unknown"]),
    })
    .optional(),
  /** Rate limited: not asked before this time (the provider's Retry-After when it gave one). */
  rateLimitedUntil: z.string().nullable().optional(),
  /** Methods it answered 403 for, not asked of it for now. */
  deniedMethods: z.array(z.string()).optional(),
});
export type ProviderStatus = z.infer<typeof ProviderStatus>;

/**
 * Where one basket token stands right now, the way the next batch sees it: the same rules the scheduler and the executor apply.
 * ready: planned in the next batch. accumulating: the pot is still too small, or the token waits for a later batch.
 * awaiting_session: a stock outside the US session. low_liquidity: the pool is too thin for the strategy's limits.
 * needs_native: the wallet needs the chain's coin, for network fees or for the token's account rent. no_reference_price: no current share price.
 * no_route: the aggregator can't route it. deferred: set aside for another reason. infrastructure_error: an outside service failed.
 */
export const AssetReadinessState = z.enum([
  "ready",
  "accumulating",
  "awaiting_session",
  "low_liquidity",
  "needs_native",
  "no_reference_price",
  "no_route",
  "deferred",
  "infrastructure_error",
]);
export type AssetReadinessState = z.infer<typeof AssetReadinessState>;

/**
 * What a buy of one token has to be worth right now, from the current network fee: the smallest buy the strategy's own limits let
 * through, the smallest its execution mode plans, and where the token's kept money stands against it.
 */
export const AssetMinimum = z.object({
  /** The smallest buy within the fee limit (maxFeePct) and the minimum trade: below it the executor refuses the buy. Null: the fee can't be told. */
  technicalUsd: z.number().nullable(),
  /** The smallest buy the execution mode plans (economy: the fee within half of maxFeePct); a leg below it is kept for its token. */
  economicUsd: z.number().nullable(),
  /** USD kept in the pot for this token (policy "keep" and held legs). */
  reservedUsd: z.number(),
  /** What is still missing from the kept money for a buy at the economic minimum (0: enough); null when the minimum is not known. */
  missingUsd: z.number().nullable(),
  reason: z.string().nullable(),
});
export type AssetMinimum = z.infer<typeof AssetMinimum>;

export const AssetReadiness = z.object({
  token: z.string(),
  /** Of a strategy with lanes: the lane it is bought on, whose coins `kept` and `rentNative` are in. Absent on one chain, and from older servers. */
  chain: ChainKey.optional(),
  symbol: z.string().nullable(),
  weightBps: z.number().int(),
  state: AssetReadinessState,
  reason: z.string().nullable(),
  /** USD the next batch plans for it (ready only). */
  plannedUsd: z.number().nullable(),
  /** Account rent its buy would lock, native base units (a refundable deposit); null when none or unknown. */
  rentNative: BaseUnits.nullable(),
  /** ISO time of the next check of a token set aside, or of the session's open. */
  nextCheckAt: z.string().nullable(),
  /** USD the token is owed by earlier batches that left it out (catch-up off). */
  owedUsd: z.number().nullable(),
  /** Money in the pot reserved for this token (policy "keep"), per input asset: spent on it as soon as it can be bought. */
  kept: z.array(z.object({ asset: z.string(), amount: BaseUnits })),
  reference: z
    .object({
      priceUsd: z.number(),
      source: z.string(),
      /** When the source set the price (null: it doesn't say) and when it was fetched. */
      quoteTime: z.string().nullable(),
      fetchedAt: z.string(),
    })
    .nullable(),
  lastExecution: z.object({ id: z.string(), status: z.string(), error: z.string().nullable(), at: z.string() }).nullable(),
  /** The token's dynamic minimum (see AssetMinimum); absent when the server could not work it out. */
  minimum: AssetMinimum.optional(),
  /** The token actually bought for this basket item right now when it is an alternative of the item's primary token (logical baskets). */
  boughtAs: z.string().optional(),
  /**
   * How the next buy of it goes: straight from the pot ("direct"), from money a conversion kept for it in the hub asset ("via_hub",
   * Solana: USDC for a market maker), or as the item's alternative ("alternative", see boughtAs). Absent from older servers.
   */
  route: z.enum(["direct", "via_hub", "alternative"]).optional(),
  /** Why it is set aside, in numbers where there are some: the premium found against the limit, the smallest buy that would pass. */
  hold: z
    .object({
      code: z.string(),
      premiumPct: z.number().optional(),
      limitPct: z.number().nullable().optional(),
      minUsd: z.number().optional(),
      limitHit: LimitHit.optional(),
    })
    .optional(),
});
export type AssetReadiness = z.infer<typeof AssetReadiness>;

/** A wallet with too little of its chain's coin to pay a network fee: no buy starts from it, and the engine can't refill it by itself. */
export const NeedsGas = z.object({
  chain: ChainKey,
  walletId: z.string(),
  address: z.string(),
  /** Base units of the chain's coin: what the wallet holds, and what to send to it at least. */
  held: BaseUnits,
  send: BaseUnits,
  message: z.string(),
  nextAction: z.string(),
});
export type NeedsGas = z.infer<typeof NeedsGas>;

/** The network fee of a chain is high against its own last 7 days. An advice: nothing waits for it. */
export const GasAdvice = z.object({
  chain: ChainKey,
  /** The base fee read last and the median of the last 7 days of samples, in gwei. */
  baseFeeGwei: z.number(),
  medianGwei: z.number(),
  message: z.string(),
  nextAction: z.string(),
});
export type GasAdvice = z.infer<typeof GasAdvice>;

export const StrategyReadiness = z.object({
  strategyId: z.string(),
  /** The basket holds a stock: when its policy lets the next stock buy run, and how its price is checked then. */
  stockWindow: StockBuyWindow.nullable().optional(),
  /** Why the pot waits as a whole (schedule, minimum batch, fee floor), or null when a batch would be planned now. */
  potReason: z.string().nullable(),
  /** The strategy's wallets (one per lane) whose buys would be refused for want of coin for fees; left out when there is none. */
  needsGas: z.array(NeedsGas).optional(),
  /** The strategy's chains whose network fee is in the dearest quarter of their last 7 days; left out when there is none. */
  gasAdvice: z.array(GasAdvice).optional(),
  /**
   * Per input asset: what the pot holds (available) and what open buys hold (reserved). Of a strategy with lanes also per chain, which
   * it then names: "native" is another coin on each. Without `chain` on such a strategy (an older server) the amounts can't be told.
   */
  funds: z.array(z.object({ chain: ChainKey.optional(), asset: z.string(), available: BaseUnits, reserved: BaseUnits })),
  assets: z.array(AssetReadiness),
  /**
   * The tokens that wait, one line per reason ("12 tokens wait for the market session, their money kept, next check 15:30"),
   * so a basket of 20 stocks on a weekend reads as one fact, not 20.
   */
  groups: z.array(
    z.object({
      state: AssetReadinessState,
      count: z.number().int(),
      symbols: z.array(z.string()),
      /** Whether money is kept in the pot for any of them (policy "keep"). */
      kept: z.boolean(),
      /** The earliest next check among them. */
      nextCheckAt: z.string().nullable(),
    }),
  ),
  /**
   * What it takes for one batch to buy every token of the basket at once, from today's network fee: the batch (the largest of each
   * token's smallest buy over its weight; with a shared fee budget also every buy's fee over the limit) and the deposit that makes it
   * (the batch over the strategy's share of a deposit). Null where a fee or price can't be told. A rough guide: routes, liquidity and
   * account deposits can still hold a token back.
   */
  basketMinimum: z
    .object({ batchUsd: z.number().nullable(), depositUsd: z.number().nullable(), tokens: z.number().int(), note: z.string().nullable() })
    .optional(),
});
export type StrategyReadiness = z.infer<typeof StrategyReadiness>;

/** What would refuse this caller's next buy or send although it has the right to it, and who can change that. */
export const WhoamiBlocker = z.object({
  code: z.enum(["vault_not_set_up", "vault_locked", "kill_switch", "live_off_on_server", "buy_limit_used", "send_limit_used"]),
  message: z.string(),
  nextAction: z.string(),
});
export type WhoamiBlocker = z.infer<typeof WhoamiBlocker>;

/**
 * What the caller may do, so an agent can tell before it asks. `transfer` and `withdraw` (anywhere, any amount) are the owner's
 * session's alone; `send` is a full key's bounded right (ADR 0009), and no existing key is ever granted it by an upgrade.
 */
export const Whoami = z.object({
  kind: z.enum(["owner", "apikey"]),
  scope: ApiKeyScope,
  permissions: z.object({
    read: z.boolean(),
    /** Strategies on/off and the emergency stop. */
    control: z.boolean(),
    /** Create and change strategies, baskets and settings. */
    manageStrategies: z.boolean(),
    /** Buys the engine signs (strategies, one-time runs, manual buys). */
    trade: z.boolean(),
    transfer: z.boolean(),
    withdraw: z.boolean(),
    /** Send free balances to the owner's wallets or the address book, within the daily cap. Absent on a server older than it. */
    send: z.boolean().default(false),
  }),
  /** What keys may still send today; null for a caller without that right. */
  sendLimit: KeySendLimit.nullable().default(null),
  /** What keys may still spend on buying and funding strategies; null for a caller that can't trade, or has no limit (the owner). */
  buyLimit: KeySendLimit.nullable().default(null),
  /**
   * What narrows this one key (ADR 0020), with what is left of its own daily limits; both have to leave room, these and the shared ones
   * above. null: nothing does, or the server is older than bounds.
   */
  bounds: KeyBounds.extend({ buyLimit: KeySendLimit.nullable(), sendLimit: KeySendLimit.nullable() }).nullable().default(null),
  vaultUnlocked: z.boolean(),
  tradingMode: z.enum(["paper", "live"]),
  killSwitch: z.boolean(),
  /** Empty when nothing is in the way, for a caller that can't trade, and from a server older than it. */
  blockers: z.array(WhoamiBlocker).default([]),
});
export type Whoami = z.infer<typeof Whoami>;

// ---------- the books: what doesn't agree, and what is stuck ----------

export const StuckReason = z.enum([
  /** A swap or transfer given up on as expired, with no proof that it never landed. */
  "outcome_unknown",
  /** Sent, and the network has not said what became of it for longer than is normal. */
  "unconfirmed",
  /** Signed, and held back by a switch or a locked vault. */
  "not_sent",
  "vault_locked",
  "needs_gas",
  /** Not started for another reason, for longer than is normal. */
  "waiting",
  /** Bought for another address and not sent there; the tokens may have been moved by hand since, so the engine sends nothing by itself. */
  "not_delivered",
  /** A transfer between chains that waits for the owner, or takes longer than is normal. */
  "transfer_needs_owner",
  "transfer_slow",
  /** The deposit scan of a chain keeps failing. */
  "scan_failing",
  /** Blocks no node keeps may hold what an unfinished transfer paid: the wallet's scan goes on once it is over. */
  "scan_waits_transfer",
  /** The same for a transfer the owner started: it can't be marked as lost. */
  "scan_waits_own_transfer",
  /** Blocks no node keeps any more were not read for deposits; `amount` is what the wallet holds beyond the books. */
  "deposits_unchecked",
  /** Deposits a strategy did not pick up when turned on, because the balance was used by hand since; `amount` is what is free of them. */
  "deposits_left",
]);
export type StuckReason = z.infer<typeof StuckReason>;

/** The one thing the owner can do about it. */
export const StuckAction = z.enum(["return_to_pot", "settle_withdrawal", "open_transfer", "unlock_vault", "add_gas", "check_rpc", "open", "dismiss"]);
export type StuckAction = z.infer<typeof StuckAction>;

/** An operation beyond the age that is normal for its state, and the money it claims. */
export const StuckOperation = z.object({
  /** The execution, the bridge operation, (scan) the chain, the wallet or the recorded gap, or (pot) the strategy, its wallet and the coin. */
  id: z.string(),
  kind: z.enum(["buy", "withdrawal", "transfer", "bridge", "scan", "pot"]),
  reason: StuckReason,
  action: StuckAction,
  strategyId: z.string().nullable(),
  strategyName: z.string().nullable(),
  walletId: z.string().nullable(),
  chain: ChainKey,
  /** The money it claims; null when it claims none (a scan). */
  asset: z.string().nullable(),
  symbol: z.string().nullable(),
  decimals: z.number().int().nullable(),
  amount: BaseUnits.nullable(),
  since: z.string(),
  txHash: z.string().nullable(),
  /** What the engine last heard, as it was said. */
  detail: z.string().nullable(),
});
export type StuckOperation = z.infer<typeof StuckOperation>;

/** Books that don't agree: money the ledger can't place, money a settled buy lost, or a wallet that holds less than its pots claim. */
export const BooksMismatch = z.object({
  kind: z.enum(["unexplained", "orphaned", "shortfall"]),
  strategyId: z.string().nullable(),
  strategyName: z.string().nullable(),
  walletId: z.string().nullable(),
  chain: ChainKey,
  asset: z.string(),
  symbol: z.string().nullable(),
  decimals: z.number().int().nullable(),
  amount: SignedUnits,
  /** Orphaned: the buys a repair returns to the pot. */
  executionIds: z.array(z.string()).default([]),
});
export type BooksMismatch = z.infer<typeof BooksMismatch>;

/** Money a pot planned to spend that its wallet did not hold: for the chain's coin it paid network fees, or is kept for them. */
export const UnbackedMoney = z.object({
  strategyId: z.string(),
  strategyName: z.string(),
  chain: ChainKey,
  asset: z.string(),
  amount: BaseUnits,
});
export type UnbackedMoney = z.infer<typeof UnbackedMoney>;

/** Whether a background loop of the engine still goes round. */
export const LoopHealth = z.object({
  /** scheduler, executor, bridge, lane_funder, or deposits:<chain>. */
  loop: z.string(),
  /** Seconds since its last round ended; null: none has since the start (or the chain has no wallet to scan). */
  lastTickAgeSec: z.number().nullable(),
  /** Seconds its oldest step has been open (a buy's step, a wallet's scan); minutes mean that it hangs. Null: none is open. */
  oldestStepSec: z.number().nullable(),
});
export type LoopHealth = z.infer<typeof LoopHealth>;

/** The last scheduled check of every strategy's books (engine/books.ts). */
export const BooksReport = z.object({
  /** Null before the first check. */
  checkedAt: z.string().nullable(),
  /** When the wallets' balances were last compared with what the pots claim. */
  walletsCheckedAt: z.string().nullable(),
  /** No mismatch. Stuck operations don't break the books: their money is accounted for, only not settled. */
  agree: z.boolean(),
  mismatches: z.array(BooksMismatch),
  stuck: z.array(StuckOperation),
  unbacked: z.array(UnbackedMoney),
  /** The engine's loops at the moment of the request, not of the check; absent from older servers. */
  loops: z.array(LoopHealth).optional(),
});
export type BooksReport = z.infer<typeof BooksReport>;
