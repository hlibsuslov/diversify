import { z } from "zod";
import { BaseUnits } from "./api.ts";
import { ChainKey } from "./chains.ts";

/**
 * Several assets sent from one wallet to one recipient as one operation (ADR 0035, docs/design/send-many.md): checked together, queued
 * together under one password check, followed as a whole. Each asset is still an execution of its own, so `POST /api/executions/:id/retry`,
 * `/api/withdrawals/:groupId` and the activity list know them as before. The owner's session only, like `/api/withdraw`.
 */
export const SEND_GROUP_MAX = 100;

const Usd = z.number().nonnegative().nullable();

export const SendGroupItem = z.strictObject({
  /** A token address, or "native" for the chain's coin. */
  asset: z.string().min(1).max(64),
  /** Base units, or "max": everything free. For the coin that is what is left after the fees of the whole group. */
  amount: z.union([BaseUnits, z.literal("max")]),
});
export type SendGroupItem = z.infer<typeof SendGroupItem>;

const groupShape = {
  walletId: z.string().min(1),
  to: z.string().min(20).max(64),
  /** Each asset once. The order is kept in the answers; the engine sends the coin last. */
  items: z.array(SendGroupItem).min(1).max(SEND_GROUP_MAX),
};

export const SendGroupEstimateRequest = z.strictObject(groupShape);
export type SendGroupEstimateRequest = z.infer<typeof SendGroupEstimateRequest>;

export const SendGroupRequest = z.strictObject({
  ...groupShape,
  confirm: z.literal(true),
  /** Made by the caller, one per intended send. The same one again returns the group it first created and sends nothing. */
  groupId: z.string().min(8).max(100),
  /** As in `/api/withdraw`: a recipient that is neither in the address book nor one of the owner's wallets. */
  confirmNewAddress: z.strictObject({ password: z.string().min(1), saveAs: z.string().min(1).max(64).optional() }).optional(),
  /** As in `/api/withdraw` (ADR 0006): lets every asset of the group take what is credited to strategies. */
  spendCommitted: z.strictObject({ password: z.string().min(1) }).optional(),
});
export type SendGroupRequest = z.infer<typeof SendGroupRequest>;

/** Why an asset is not sent. Known before anything is signed; the other assets go on. */
export const SendRefusalCode = z.enum([
  /** Zero, or "max" of an asset with nothing free. */
  "nothing_to_send",
  /** More than the wallet holds outside open buys and transfers. */
  "not_available",
  /** More than is free: the rest is credited to strategies. The master password (`spendCommitted`) allows it, live mode only. */
  "committed_funds",
  /** The free coin doesn't cover this transfer's network fee and rent. */
  "fee_not_free",
  /** The issuer froze the wallet's token account, or the recipient's. */
  "frozen",
  /** A Token-2022 token whose transfers call a program of the issuer: not supported. */
  "transfer_hook",
  /** The token can't be read, or its transfer fails when it is tried without sending. */
  "not_transferable",
]);
export type SendRefusalCode = z.infer<typeof SendRefusalCode>;
export const SendRefusal = z.object({
  code: SendRefusalCode,
  /** One sentence, ready to show. */
  message: z.string(),
  /** The same request with `spendCommitted` would send it. */
  passwordHelps: z.boolean(),
});
export type SendRefusal = z.infer<typeof SendRefusal>;

export const SendWarningCode = z.enum([
  /** The token keeps part of every transfer (Token-2022 transfer fee): `receives` is less than `amount`. */
  "transfer_fee",
  /** A check flagged a tax on transfers; how much arrives is known only after it. */
  "transfer_tax",
]);
export const SendWarning = z.object({ code: SendWarningCode, message: z.string() });
export type SendWarning = z.infer<typeof SendWarning>;

export const SendGroupEstimateItem = z.object({
  asset: z.string(),
  symbol: z.string(),
  decimals: z.number().int(),
  /** What the group would send of it, base units: "max" already worked out. */
  amount: BaseUnits,
  amountUsd: Usd,
  /** What the recipient gets, when the token says so; null: known only after the transfer. */
  receives: BaseUnits.nullable(),
  /** Free of it now, and what is credited to strategies (sendable with the master password). */
  free: BaseUnits,
  committed: BaseUnits,
  refusal: SendRefusal.nullable(),
  warnings: z.array(SendWarning),
});
export type SendGroupEstimateItem = z.infer<typeof SendGroupEstimateItem>;

export const SendGroupEstimate = z.object({
  walletId: z.string(),
  chain: ChainKey,
  to: z.string(),
  mode: z.enum(["paper", "live"]),
  /** Neither in the address book nor an own wallet: sending needs `confirmNewAddress`. */
  newAddress: z.boolean(),
  /** In the order asked. */
  items: z.array(SendGroupEstimateItem),
  /** Assets without a refusal. */
  ready: z.number().int(),
  /** Of the whole group, in the chain's coin (base units). */
  fee: z.object({
    symbol: z.string(),
    decimals: z.number().int(),
    /** Network fees and `rent` together: what it is expected to cost. */
    expected: BaseUnits,
    expectedUsd: Usd,
    /** Kept free on the wallet until the group ends: more than `expected` where gas prices move; what isn't spent stays. */
    reserved: BaseUnits,
    /** Solana: the part of `expected` that opens the recipient's token accounts, and how many. The recipient can get it back by closing them. */
    rent: BaseUnits,
    accountsToOpen: z.number().int(),
  }),
  /** Transactions the group is sent in, and how long until the last is confirmed on a quiet network. */
  transactions: z.number().int(),
  seconds: z.number().int(),
  /** The coin left on the wallet after the group, strategies' part included. */
  coinLeft: BaseUnits,
});
export type SendGroupEstimate = z.infer<typeof SendGroupEstimate>;

export const SendItemState = z.enum([
  /** Queued, or waiting for another try (`error` says why). */
  "waiting",
  /** Being checked and signed. */
  "preparing",
  /** On its way: a node has it, no block does yet. */
  "sent",
  "confirmed",
  /** Nothing of it left the wallet. */
  "failed",
  /** Sent, and nobody can say yet whether it landed. Never sent again by itself; the engine keeps looking. */
  "unknown",
  /** Not taken into the group. */
  "refused",
]);
export type SendItemState = z.infer<typeof SendItemState>;

export const SendGroupAsset = z.object({
  asset: z.string(),
  symbol: z.string(),
  decimals: z.number().int(),
  amount: BaseUnits,
  /** What the recipient got, read from the transaction; null: not confirmed, or it can't be read. */
  received: BaseUnits.nullable(),
  state: SendItemState,
  /** The transaction it is in: several assets may share one. */
  hash: z.string().nullable(),
  explorerUrl: z.string().nullable(),
  /** Why it waits, failed or was refused. */
  error: z.string().nullable(),
  refusal: SendRefusalCode.nullable(),
  /** `POST /api/executions/:id/retry` with it while `canRetry`; null for a refused asset. */
  executionId: z.string().nullable(),
  canRetry: z.boolean(),
});
export type SendGroupAsset = z.infer<typeof SendGroupAsset>;

export const SendGroupTransaction = z.object({
  hash: z.string(),
  explorerUrl: z.string(),
  state: z.enum(["sent", "confirmed", "failed", "unknown"]),
  /** The assets it moves. */
  assets: z.array(z.string()),
  sentAt: z.string().nullable(),
});
export type SendGroupTransaction = z.infer<typeof SendGroupTransaction>;

export const SendGroupState = z.enum([
  /** Something still waits or is on its way. */
  "sending",
  /** Every asset arrived. */
  "done",
  /** Over: some arrived, some didn't. */
  "partial",
  /** Over: none arrived. */
  "failed",
]);
export type SendGroupState = z.infer<typeof SendGroupState>;

export const SendGroup = z.object({
  groupId: z.string(),
  walletId: z.string(),
  chain: ChainKey,
  to: z.string(),
  mode: z.enum(["paper", "live"]),
  state: SendGroupState,
  counts: z.object({
    total: z.number().int(),
    waiting: z.number().int(),
    preparing: z.number().int(),
    sent: z.number().int(),
    confirmed: z.number().int(),
    failed: z.number().int(),
    unknown: z.number().int(),
    refused: z.number().int(),
  }),
  /** In the order asked. */
  items: z.array(SendGroupAsset),
  /** Those a node was given, oldest first. */
  transactions: z.array(SendGroupTransaction),
  /** Network fees paid so far, rent included, in the chain's coin. */
  feePaid: BaseUnits,
  feePaidUsd: Usd,
  startedAt: z.string(),
  /** When the last asset ended; null while `sending`. */
  finishedAt: z.string().nullable(),
});
export type SendGroup = z.infer<typeof SendGroup>;
