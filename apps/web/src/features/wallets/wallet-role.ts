import type { Strategy, Wallet } from "@diversify/shared";

/** What a wallet is for, as the card names it. One value, picked by the order below. */
export type WalletRole = "primary" | "vault" | "archived" | "strategy" | "watch" | "unassigned";

interface RoleInput {
  wallet: Wallet;
  /** The strategies in use at this address (not archived). */
  strategies: readonly Strategy[];
  /** Closed strategies that took their deposits here: history only. */
  archived: readonly Strategy[];
  isPrimary: boolean;
}

/**
 * The owner's choice first (primary), then whether the server holds a key at all (watch-only), what the wallet holds (vault), then its strategies: a wallet whose strategies
 * are all archived is "archived", not unassigned, so it is not mistaken for a spare address.
 */
export function walletRole({ wallet, strategies, archived, isPrimary }: RoleInput): WalletRole {
  if (isPrimary) return "primary";
  if (wallet.keySource === "watch") return "watch";
  if (wallet.role === "vault" || wallet.keySource === "contract") return "vault";
  if (strategies.length > 0) return "strategy";
  if (archived.length > 0) return "archived";
  return "unassigned";
}

/** Strategies of `wallet` in `list`, as its deposit wallet or one of its lanes, for the card's "linked strategies" line. */
export const strategiesOf = (list: readonly Strategy[], walletId: string): Strategy[] =>
  list.filter((s) => s.walletId === walletId || s.lanes.some((l) => l.walletId === walletId));

export const walletCardId = (walletId: string) => `wallet-card-${walletId}`;
