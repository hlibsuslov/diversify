/** What Home lists under deposit addresses. Pure, so the grouping is tested on its own. */
import { CHAINS, type Strategy, type Wallet } from "@diversify/shared";
import { usesWallet } from "@/features/wallets/wallet-groups";
import { ORDERED_CHAIN_KEYS } from "@/lib/chains";

export type AddressRowData =
  | { kind: "wallet"; wallet: Wallet; strategies: Strategy[] }
  /** A strategy on several chains, with the wallet of each, its own chain first. */
  | { kind: "lanes"; strategy: Strategy; wallets: Wallet[] };

const chainOf = (row: AddressRowData) => (row.kind === "wallet" ? row.wallet.chain : row.wallets[0]!.chain);
const unused = (row: AddressRowData) => row.kind === "wallet" && row.strategies.length === 0;

/**
 * Every address that takes deposits, with the strategies it feeds. A strategy with lanes is one entry; its wallets get a row of
 * their own only for other strategies that use them. Addresses that feed nothing go last.
 */
export function addressRows(wallets: readonly Wallet[], strategies: readonly Strategy[]): AddressRowData[] {
  const shown = wallets.filter((w) => w.role === "deposit" && w.enabled && CHAINS[w.chain].kind !== "mock");
  const grouped = strategies.flatMap((strategy): AddressRowData[] => {
    const mine = strategy.lanes.flatMap((l) => shown.find((w) => w.id === l.walletId) ?? []);
    return mine.length > 1 ? [{ kind: "lanes", strategy, wallets: mine }] : [];
  });
  const listed = new Set(grouped.map((g) => (g as { strategy: Strategy }).strategy.id));
  const single = shown.flatMap((wallet): AddressRowData[] => {
    const users = strategies.filter((s) => usesWallet(s, wallet.id));
    const others = users.filter((s) => !listed.has(s.id));
    return users.length > 0 && others.length === 0 ? [] : [{ kind: "wallet", wallet, strategies: others }];
  });
  const order = (row: AddressRowData) => ORDERED_CHAIN_KEYS.indexOf(chainOf(row));
  return [...grouped, ...single].sort((a, b) => Number(unused(a)) - Number(unused(b)) || order(a) - order(b));
}
