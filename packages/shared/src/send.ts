import { z } from "zod";
import { BaseUnits, Execution } from "./api.ts";
import { ChainKey } from "./chains.ts";
import { ConvertBlocker, ConvertRecipient } from "./convert.ts";

/**
 * Sending an asset with an API key of the `full` scope (ADR 0009). Two steps: a preview (nothing moves) returns a confirmation bound
 * to the key, the exact amount, the resolved address, the mode, a fee ceiling and an expiry; execute takes it back with an idempotency
 * key. Only a wallet's free balance, only to the owner's own wallets or the address book, within the owner's daily cap.
 */

const Usd = z.number().nonnegative().nullable();

export const SendPreviewRequest = z.strictObject({
  walletId: z.string().min(1),
  /** A token address, or "native" for the chain's coin. */
  asset: z.string().min(1).max(64),
  /** Base units, or "max": everything free (the chain's coin: less what its own transfer needs). */
  amount: z.union([BaseUnits, z.literal("max")]),
  to: ConvertRecipient,
});
export type SendPreviewRequest = z.infer<typeof SendPreviewRequest>;

export const SendConfirmation = z.strictObject({
  walletId: z.string().min(1),
  asset: z.string().min(1).max(64),
  amount: BaseUnits,
  /** The resolved address: a primary wallet changed since is a new preview. */
  recipient: z.string().min(20).max(64),
  /** How it was named, resolved again when it is sent. */
  to: ConvertRecipient,
  mode: z.enum(["paper", "live"]),
  /** The most the network fee may come to when it is queued, base units of the chain's coin. */
  maxFeeNative: BaseUnits,
  expiresAt: z.string().max(40),
  planHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type SendConfirmation = z.infer<typeof SendConfirmation>;

/** What keys may still send: the owner's cap over the last 24 hours, all keys together, in the current mode. Network fees count. */
export const KeySendLimit = z.object({ dailyUsd: z.number(), usedUsd: z.number(), remainingUsd: z.number() });
export type KeySendLimit = z.infer<typeof KeySendLimit>;

export const SendPreview = z.object({
  walletId: z.string(),
  walletLabel: z.string(),
  chain: ChainKey,
  mode: z.enum(["paper", "live"]),
  /** Whether a transaction would be signed: false is paper, nothing leaves the wallet. */
  signs: z.boolean(),
  asset: z.string(),
  symbol: z.string(),
  decimals: z.number().int(),
  amount: BaseUnits,
  amountUsd: Usd,
  recipient: z.object({
    kind: z.enum(["primary", "own_wallet", "address_book"]),
    address: z.string(),
    label: z.string().nullable(),
    walletId: z.string().nullable(),
  }),
  feeNative: BaseUnits,
  feeSymbol: z.string(),
  feeUsd: Usd,
  /** Free of this asset now, and after the send (the coin: its fee taken off too). What strategies own is in neither. */
  free: BaseUnits,
  freeAfter: BaseUnits,
  limit: KeySendLimit,
  warnings: z.array(z.string()),
  ready: z.boolean(),
  blockers: z.array(ConvertBlocker),
  /** What execute takes; null while not ready. */
  confirmation: SendConfirmation.nullable(),
  expiresAt: z.string(),
});
export type SendPreview = z.infer<typeof SendPreview>;

export const SendExecuteRequest = z.strictObject({
  ...SendConfirmation.shape,
  /** One per intended send: the same one again returns the send it first created. */
  idempotencyKey: z.string().min(8).max(100),
  confirm: z.literal(true),
  /** Required when the plan's mode is "live". */
  acknowledgeLive: z.boolean().optional(),
});
export type SendExecuteRequest = z.infer<typeof SendExecuteRequest>;

export const SendResult = z.object({
  /** Follow it with GET /api/withdrawals/:groupId. */
  groupId: z.string(),
  /** The same request again: nothing new was queued. */
  repeated: z.boolean(),
  execution: Execution,
  limit: KeySendLimit,
});
export type SendResult = z.infer<typeof SendResult>;
