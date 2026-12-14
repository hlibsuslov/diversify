import type { TokenAccounts } from "@diversify/shared";

/** What closing the picked accounts returns and costs, from the server's per-account rent and the fee of one full transaction. */
export interface ReclaimSelection {
  count: number;
  transactions: number;
  /** Lamports. */
  rent: bigint;
  rentUsd: number | null;
  /** Lamports: every transaction priced as a full one, so an upper bound. Null when the server could not estimate it. */
  fee: bigint | null;
  feeUsd: number | null;
}

/** The accounts of the list that may be closed, in the order the server gave them. */
export const closableAccounts = (data: TokenAccounts) => data.accounts.filter((a) => a.closable);

export function summarizeSelection(data: TokenAccounts, picked: ReadonlySet<string>): ReclaimSelection {
  const chosen = closableAccounts(data).filter((a) => picked.has(a.account));
  const transactions = chosen.length === 0 ? 0 : Math.ceil(chosen.length / data.perTransaction);
  const usd = chosen.map((a) => a.rentUsd);
  return {
    count: chosen.length,
    transactions,
    rent: chosen.reduce((sum, a) => sum + BigInt(a.rentLamports), 0n),
    rentUsd: usd.some((v) => v === null) ? null : usd.reduce<number>((sum, v) => sum + (v ?? 0), 0),
    fee: data.feePerTransaction === null ? null : BigInt(data.feePerTransaction) * BigInt(transactions),
    feeUsd: data.feePerTransactionUsd === null ? null : data.feePerTransactionUsd * transactions,
  };
}
