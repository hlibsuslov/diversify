import type { BooksReport, StuckAction, StuckOperation } from "@diversify/shared";

/** Operations stuck for the same reason in the same strategy (or on the same chain) read as one line. */
export function groupStuck(stuck: readonly StuckOperation[]): StuckOperation[][] {
  const groups = new Map<string, StuckOperation[]>();
  for (const s of stuck) {
    // Settling one names its own transaction, and dismissing one its own wallet and coin, so those stay apart.
    const key =
      s.reason === "outcome_unknown"
        ? s.id
        : s.reason === "deposits_unchecked" || s.reason === "deposits_left"
          ? s.id
          : `${s.reason}:${s.strategyId ?? s.chain}:${s.asset ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups.values()];
}

/** What a group's operations claim together, in base units; null when they claim nothing. */
export const claimed = (group: readonly StuckOperation[]): string | null =>
  group.some((s) => s.amount !== null) ? group.reduce((sum, s) => sum + BigInt(s.amount ?? 0), 0n).toString() : null;

/** Where each action is done, for those done elsewhere in the panel. */
export const ACTION_ROUTE: Record<Exclude<StuckAction, "return_to_pot" | "settle_withdrawal" | "dismiss">, string> = {
  open_transfer: "/activity?transfers=1",
  unlock_vault: "/wallets/security",
  add_gas: "/wallets",
  check_rpc: "/settings/sources#rpc",
  open: "/activity",
};

export const needsAttention = (r: BooksReport) => !r.agree || r.stuck.length > 0;
