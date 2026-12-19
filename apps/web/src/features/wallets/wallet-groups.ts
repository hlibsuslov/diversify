import type { Strategy, StrategyInput, Wallet } from "@diversify/shared";

export interface StrategyWallet {
  wallet: Wallet;
  /** The strategies that take deposits at this address: one, or several sharing it. */
  strategies: Strategy[];
  /**
   * Strategies whose basket spans chains and for which this is the wallet on another chain (a lane): it holds their pot and money
   * owed to their other lanes, so it is never a spare address.
   */
  lanes: Strategy[];
}

/** How the Wallets page lists wallets: by strategy, then what no strategy uses, then the kinds that never run one. */
export interface WalletGroups {
  strategies: StrategyWallet[];
  /** Wallets with a key that no strategy uses: money there is not invested. */
  unassigned: Wallet[];
  watch: Wallet[];
  /** Contract wallets and wallets that hold bought tokens (role "vault"). */
  vaults: Wallet[];
}

export function groupWallets(wallets: Wallet[], strategies: Strategy[]): WalletGroups {
  const groups: WalletGroups = { strategies: [], unassigned: [], watch: [], vaults: [] };
  for (const wallet of wallets) {
    const using = strategies.filter((s) => s.walletId === wallet.id);
    const lanes = strategies.filter((s) => s.walletId !== wallet.id && s.lanes.some((l) => l.walletId === wallet.id));
    if (using.length > 0 || lanes.length > 0) groups.strategies.push({ wallet, strategies: using, lanes });
    else if (wallet.keySource === "watch") groups.watch.push(wallet);
    else if (wallet.keySource === "contract" || wallet.role === "vault") groups.vaults.push(wallet);
    else groups.unassigned.push(wallet);
  }
  return groups;
}

/** The first account of the recovery phrase, which older versions made into a "<Chain> deposits" wallet at setup. */
export function isIndexZero(wallet: Wallet): boolean {
  return wallet.derivationPath === "m/44'/60'/0'/0/0" || wallet.derivationPath === "m/44'/501'/0'/0'";
}

/** The same strategy, taking its deposits at another address: the body for PUT /strategies/:id. */
export function movedTo(strategy: Strategy, walletId: string): StrategyInput {
  const { id: _id, chain: _chain, createdAt: _created, updatedAt: _updated, state: _state, ...input } = strategy;
  return { ...input, walletId };
}
