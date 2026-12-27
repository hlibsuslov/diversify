import type { QueryClient } from "@tanstack/react-query";
import type { Execution } from "@diversify/shared";
import { qk } from "@/lib/query-keys";

/** What the owner has just done on this screen: its own result is already on it, so no pop-up repeats it. */
const done = new Map<string, number>();

/** The pop-up of the buys the owner has just started with a strategy; also the name of that action here. */
export const runToast = (strategyId: string): string => `run:${strategyId}`;

export const markOwn = (key: string): void => void done.set(key, Date.now());

/** How long ago it was done here, in ms; Infinity when it wasn't. */
export const sinceOwn = (key: string): number => Date.now() - (done.get(key) ?? -Infinity);

export const wasOwn = (key: string, windowMs = 15_000): boolean => sinceOwn(key) < windowMs;

/** Whether the window that sent or converted is still open and follows this transaction (use-wallets.ts, use-convert.ts): it tells the end itself. */
export function inWindow(qc: QueryClient, ex: Pick<Execution, "id" | "groupId">): boolean {
  const open = (queryKey: readonly unknown[]) => qc.getQueryCache().findAll({ queryKey, type: "active" });
  const follows = (key: readonly unknown[]) => (key[1] as { tracked?: string[] } | undefined)?.tracked?.includes(ex.id);
  return open(qk.executionsAll).some((q) => follows(q.queryKey)) || (Boolean(ex.groupId) && open(qk.convertGroup(ex.groupId!)).length > 0);
}
