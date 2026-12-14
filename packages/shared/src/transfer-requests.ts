import { z } from "zod";
import { BaseUnits } from "./api.ts";
import { ChainKey } from "./chains.ts";

/**
 * A transfer between two of the owner's own wallets that an agent (an admin API key) may ask for and only the owner may carry out:
 * preview (free balances) → request (bound to the chain, the two wallets, each asset and amount) → the owner approves or rejects it
 * in the panel → the engine sends it as a withdrawal group → its status. Nothing moves until the owner approves; a request expires.
 */
export const TransferRequestCreate = z
  .object({
    fromWalletId: z.string().min(1),
    /** Another of the owner's wallets on the same chain: never an outside address. */
    toWalletId: z.string().min(1),
    assets: z
      .array(z.object({ asset: z.string().min(1), amount: BaseUnits }))
      .min(1)
      .max(20),
    /** Why the agent asks, shown to the owner. */
    note: z.string().max(300).optional(),
  })
  .strict();
export type TransferRequestCreate = z.infer<typeof TransferRequestCreate>;

export const TransferRequestStatus = z.enum(["pending", "approved", "rejected", "expired"]);
export type TransferRequestStatus = z.infer<typeof TransferRequestStatus>;

export const TransferRequest = z.object({
  id: z.string(),
  chain: ChainKey,
  fromWalletId: z.string(),
  toWalletId: z.string(),
  /** The destination wallet's address when the request was made: the transfer goes there and nowhere else. */
  toAddress: z.string(),
  assets: z.array(z.object({ asset: z.string(), amount: BaseUnits })),
  note: z.string().nullable(),
  /** Who asked: "owner" or the API key's name. */
  requestedBy: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  status: TransferRequestStatus,
  decidedAt: z.string().nullable(),
  /** The withdrawal group the approved transfer runs as (GET /api/withdrawals/:groupId, MCP get_transfer_status). */
  groupId: z.string().nullable(),
});
export type TransferRequest = z.infer<typeof TransferRequest>;
