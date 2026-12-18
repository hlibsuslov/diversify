import type { Strategy } from "@diversify/shared";

/** Newer strategy responses may name the wallets used on their other networks. */
type StrategyWithDepositWallets = Pick<Strategy, "id" | "name" | "walletId"> & { lanes?: readonly { walletId: string }[] };

export interface WalletDepositLink {
  id: string;
  name: string;
  role: "deposit" | "home" | "lane";
}

/** A strategy names its deposit wallets explicitly. A derivation path alone cannot establish this link. */
export function walletDepositLinks(strategies: readonly StrategyWithDepositWallets[]): ReadonlyMap<string, WalletDepositLink[]> {
  const result = new Map<string, WalletDepositLink[]>();
  function add(walletId: string, link: WalletDepositLink) {
    const links = result.get(walletId);
    if (links) links.push(link);
    else result.set(walletId, [link]);
  }

  for (const { id, name, walletId, lanes } of strategies) {
    const otherWallets = new Set(lanes?.map((lane) => lane.walletId));
    otherWallets.delete(walletId);
    add(walletId, { id, name, role: otherWallets.size ? "home" : "deposit" });
    for (const other of otherWallets) add(other, { id, name, role: "lane" });
  }
  return result;
}
