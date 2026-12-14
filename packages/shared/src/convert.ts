import { z } from "zod";
import { BaseUnits, BuyCheck, Execution } from "./api.ts";
import { ChainKey } from "./chains.ts";

/**
 * Convert and send: the owner picks balances that are free on a wallet (or a closing strategy's pot), ONE asset to turn them into,
 * and where the result goes. Each input is one manual buy of that asset (the engine's own swap, price checks and delivery); the
 * buys of one confirmed operation form a group. Three steps, like a one-time run: preview (quotes, checks, the plan's bounds and
 * a hash; nothing moves and an agent may read it), execute (owner only: within the previewed bounds, else plan_changed), status.
 * Nothing already bought is converted unless the owner selects it; an input that fails its checks is refused until the owner
 * leaves it out.
 */

const Id = z.string().min(1);
const Usd = z.number().nonnegative().nullable();

/** Where the converted asset goes. Resolved on the server; an address that is neither in the address book nor one's own wallet needs the master password. */
export const ConvertRecipient = z.discriminatedUnion("kind", [
  /** Stays on the source wallet. */
  z.strictObject({ kind: z.literal("self") }),
  /** The chain's primary wallet (set by the owner). */
  z.strictObject({ kind: z.literal("primary") }),
  /** Another wallet of this installation on the same chain. */
  z.strictObject({ kind: z.literal("wallet"), walletId: Id }),
  /** An address-book address, or (with the master password at execute) a new one. */
  z.strictObject({ kind: z.literal("address"), address: z.string().min(20).max(64) }),
]);
export type ConvertRecipient = z.infer<typeof ConvertRecipient>;

/** Base units of one input, or "max": everything of it that is free (the chain's coin: less the gas reserve). */
export const ConvertInput = z.strictObject({ asset: z.string().min(1).max(64), amount: z.union([BaseUnits, z.literal("max")]) });
export type ConvertInput = z.infer<typeof ConvertInput>;

/** The price protection of every conversion, with the defaults a strategy has: the owner may tighten it, and sees it in the plan. */
const Protection = {
  slippageBps: z.number().int().min(1).max(500).default(100),
  maxImpactBps: z.number().int().min(10).max(1_000).default(500),
  /** A leg whose network fees (a transfer to the recipient included) exceed this share of its value is refused. */
  maxFeePct: z.number().min(0.1).max(20).default(2),
};

export const ConvertRequest = z.strictObject({
  walletId: Id,
  /** What everything is converted into: a token address, or "native" for the chain's coin. */
  asset: z.string().min(1).max(64),
  to: ConvertRecipient,
  /** The balances to convert, chosen one by one: nothing is added that the owner didn't select. */
  inputs: z.array(ConvertInput).min(1).max(25),
  /** Preview only: draw the inputs from this strategy's pot (what closing it would release) instead of the wallet's free balances. */
  strategyId: Id.optional(),
  ...Protection,
});
export type ConvertRequest = z.infer<typeof ConvertRequest>;

/** What the engine will do with one input. */
export const ConvertAction = z.enum(["convert", "send"]);

export const ConvertQuote = z.object({
  dex: z.string(),
  route: z.string(),
  expectedOut: BaseUnits,
  minOut: BaseUnits,
  priceImpactBps: z.number().nullable(),
  liquidityUsd: z.number().nullable(),
});

export const ConvertLeg = z.object({
  asset: z.string(),
  symbol: z.string().nullable(),
  decimals: z.number().int().nullable(),
  /** The amount converted (resolved from "max"); base units. */
  amount: BaseUnits,
  /** What is free to convert of this asset now. */
  free: BaseUnits,
  usdValue: Usd,
  /** convert: swapped into the target. send: already the target asset, sent on as it is. */
  action: ConvertAction,
  quote: ConvertQuote.nullable(),
  /** What the recipient gets from this input (the quote's expectation, or the amount sent as it is). */
  receives: BaseUnits.nullable(),
  receivesUsd: Usd,
  /** The network fees of this input, in USD (the transfer to the recipient included), and their share of its value. */
  feeUsd: Usd,
  feePct: z.number().nullable(),
  /** A tokenized stock bought above its share price: how far above (percent), checked against the reference price. */
  referenceDeviationPct: z.number().nullable(),
  /** The executor's own checks on this leg (buy-checks); a refused leg stays refused until the owner leaves it out. */
  check: BuyCheck,
  warnings: z.array(z.string()),
});
export type ConvertLeg = z.infer<typeof ConvertLeg>;

export const ConvertRecipientView = z.object({
  kind: z.enum(["self", "primary", "own_wallet", "address_book", "new_address"]),
  address: z.string(),
  label: z.string().nullable(),
  walletId: z.string().nullable(),
  /** A new address can only be paid with the master password (and is saved to the address book under a name). */
  needsPassword: z.boolean(),
  /** How the output is meant to arrive: on the wallet, paid by the swap itself, or bought to the wallet and sent on. Direct can fall back to forward. */
  delivery: z.enum(["none", "direct", "forward"]),
  /** Whether the recipient can take the asset: Solana opens a token account for it (rent paid by the source wallet), which the wallet's coin must cover. */
  canReceive: BuyCheck,
  /** Rent for the recipient's token account of the target asset, native base units: "0" when it exists or the chain has none; null when it can't be read. */
  accountRentNative: BaseUnits.nullable(),
  accountRentUsd: Usd,
  warnings: z.array(z.string()),
});

/** What the owner's confirmation covers. A fresh plan outside any of it needs a new preview. */
export const ConvertBounds = z.strictObject({
  /** The least each converted input may yield (base units of the target). A fresh quote below it is plan_changed. */
  minOut: z.array(z.strictObject({ asset: z.string(), amount: BaseUnits })),
  /** The most the network fees of the whole operation may come to, USD; null when no price bounds them (each leg still holds maxFeePct). */
  maxFeesUsd: z.number().nullable(),
  /** The address the money goes to (the primary wallet is resolved here: a change of primary is plan_changed). */
  recipient: z.string(),
  mode: z.enum(["paper", "live"]),
  expiresAt: z.string(),
});
export type ConvertBounds = z.infer<typeof ConvertBounds>;

const ConvertInputFixed = z.strictObject({ asset: z.string().min(1).max(64), amount: BaseUnits });

/** What execute takes: the previewed plan, resolved to exact amounts, with its bounds and the hash that vouches for both. */
export const ConvertConfirmation = z.strictObject({
  walletId: Id,
  asset: z.string().min(1).max(64),
  to: ConvertRecipient,
  inputs: z.array(ConvertInputFixed).min(1).max(25),
  slippageBps: Protection.slippageBps,
  maxImpactBps: Protection.maxImpactBps,
  maxFeePct: Protection.maxFeePct,
  bounds: ConvertBounds,
  planHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type ConvertConfirmation = z.infer<typeof ConvertConfirmation>;

export const ConvertBlocker = z.object({ code: z.string(), message: z.string(), nextAction: z.string() });

export const ConvertPreview = z.object({
  walletId: Id,
  chain: ChainKey,
  mode: z.enum(["paper", "live"]),
  /** Whether the engine would sign (the simulator, or live mode): false is paper, nothing is signed. */
  signs: z.boolean(),
  target: z.object({ asset: z.string(), symbol: z.string().nullable(), decimals: z.number().int().nullable() }),
  recipient: ConvertRecipientView,
  legs: z.array(ConvertLeg),
  totals: z.object({
    inputUsd: Usd,
    receivesUsd: Usd,
    feesUsd: Usd,
    /** Rent locked in the recipient's new token account (refundable, not a fee). */
    rentUsd: Usd,
  }),
  /** Whether execute would go ahead with exactly these inputs: every one passes its checks and nothing blocks the operation. */
  ready: z.boolean(),
  blockers: z.array(ConvertBlocker),
  /** What to send back to execute; null while not ready (leave the refused inputs out and preview again) and for a strategy's pot (closing executes it). */
  confirmation: ConvertConfirmation.nullable(),
  expiresAt: z.string(),
});
export type ConvertPreview = z.infer<typeof ConvertPreview>;

export const ConvertExecuteRequest = z.strictObject({
  ...ConvertConfirmation.shape,
  /** One id per confirmed operation: sending it again returns the operation it first created instead of starting another. */
  groupId: z.string().min(8).max(100),
  confirm: z.literal(true),
  /** Required when the plan's mode is "live": the owner knows real funds move. */
  acknowledgeLive: z.boolean().optional(),
  /** A recipient that is neither in the address book nor one's own wallet: confirmed with the master password and saved under a name. Owner session only. */
  confirmNewAddress: z.strictObject({ password: z.string().min(1), saveAs: z.string().min(1).max(64) }).optional(),
});
export type ConvertExecuteRequest = z.infer<typeof ConvertExecuteRequest>;

export const ConvertResultLeg = z.object({
  asset: z.string(),
  symbol: z.string().nullable(),
  action: ConvertAction,
  amountIn: BaseUnits,
  /** waiting: queued; converting: the swap is under way; delivering: bought, being sent on; done; failed (what failed is in `error`). */
  status: z.enum(["waiting", "converting", "delivering", "done", "failed"]),
  /** What arrived, once the swap (or the transfer) confirmed. */
  received: BaseUnits.nullable(),
  /** The swap (or, for an input that is already the target, the transfer), and the transfer that sent a bought asset on. */
  execution: Execution,
  forward: Execution.nullable(),
  error: z.string().nullable(),
});
export type ConvertResultLeg = z.infer<typeof ConvertResultLeg>;

/** One confirmed operation: how many inputs went through. A failed one never takes the others with it, and what was bought but not sent stays on the wallet. */
export const ConvertResult = z.object({
  groupId: z.string(),
  walletId: Id,
  asset: z.string(),
  recipient: z.string().nullable(),
  /** The same request again: nothing new was queued. */
  repeated: z.boolean(),
  total: z.number().int(),
  done: z.number().int(),
  inFlight: z.number().int(),
  failed: z.number().int(),
  waiting: z.number().int(),
  legs: z.array(ConvertResultLeg),
});
export type ConvertResult = z.infer<typeof ConvertResult>;

/** The pot action of a close: the strategy's pot, exactly as released, converted into `asset` and sent to `to` (an allowed recipient: no new address). */
export const ConvertSendPot = z.strictObject({ action: z.literal("convert_send"), asset: z.string().min(1).max(64), to: ConvertRecipient });
