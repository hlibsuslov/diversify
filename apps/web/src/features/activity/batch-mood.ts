import { type BatchWaitReason, type Execution, TERMINAL_STATUSES } from "@diversify/shared";
import { type Mood, STEP_MOODS } from "@diversify/shared/mascot";

type Transaction = Pick<Execution, "status" | "updatedAt">;

/** Whether any of the transactions is under way or waits. */
export const underWay = (transactions: readonly Transaction[]): boolean => transactions.some((t) => !TERMINAL_STATUSES.includes(t.status));

/** What the mascot does while a transaction is at this step. */
export const stepMood = (status: Execution["status"]): Mood | undefined => (STEP_MOODS as Partial<Record<Execution["status"], Mood>>)[status];

/** The same, or nothing while it only waits: for gas, the vault, a node, a hold, or (pending again, with the reason) for its market or the next try. */
export const workMood = (ex: Pick<Execution, "status"> & Partial<Pick<Execution, "phase" | "error">>): Mood | undefined =>
  ex.phase?.startsWith("WAITING") || ex.phase === "HELD" || (ex.status === "pending" && ex.error) ? undefined : stepMood(ex.status);

/** What the mascot does over transactions under way: the step the engine took last (as the terminal's live screen, docs/design/cli.md). */
export function batchMood(transactions: readonly Transaction[]): Mood {
  const [latest] = transactions.filter((t) => stepMood(t.status)).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return (latest && stepMood(latest.status)) ?? "wait";
}

/** What it does over an open batch: what the line under the batch says (batch-progress-line.tsx). What came of it is told by toast-model.ts. */
export function progressMood(reason: BatchWaitReason | undefined, transactions: readonly Transaction[]): Mood {
  if (reason === "confirming") return "confirm";
  if (reason === "delivering") return "send";
  return reason === undefined || reason === "buying" ? batchMood(transactions) : "wait";
}
