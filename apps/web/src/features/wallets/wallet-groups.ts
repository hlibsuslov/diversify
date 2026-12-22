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

/** How the Wallets page lists wallets: by strategy, then the free ones a new strategy may get, then closed strategies, then what no strategy uses, then the kinds that never run one. */
export interface WalletGroups {
  strategies: StrategyWallet[];
  /** The pool: given back by closed strategies, or never used (the server says which). */
  free: Wallet[];
  /** Wallets only closed strategies used (as their deposit wallet or a lane): their history, never spare addresses. */
  closed: StrategyWallet[];
  /** Wallets with a key that no strategy uses: money there is not invested. */
  unassigned: Wallet[];
  watch: Wallet[];
  /** Contract wallets and wallets that hold bought tokens (role "vault"). */
  vaults: Wallet[];
}

/** A strategy uses a wallet that takes its deposits and every wallet of its lanes (its basket's other chains). */
export const usesWallet = (strategy: Pick<Strategy, "walletId" | "lanes">, walletId: string): boolean =>
  strategy.walletId === walletId || strategy.lanes.some((l) => l.walletId === walletId);

/** The strategies of `list` that take deposits at the wallet, and those for which it is a lane. */
function users(list: Strategy[], walletId: string): Pick<StrategyWallet, "strategies" | "lanes"> {
  return {
    strategies: list.filter((s) => s.walletId === walletId),
    lanes: list.filter((s) => s.walletId !== walletId && usesWallet(s, walletId)),
  };
}

/** `closed`: the closed (archived) strategies, so their wallets are not mistaken for unused ones. */
export function groupWallets(wallets: Wallet[], strategies: Strategy[], closed: Strategy[] = []): WalletGroups {
  const groups: WalletGroups = { strategies: [], free: [], closed: [], unassigned: [], watch: [], vaults: [] };
  for (const wallet of wallets) {
    const open = users(strategies, wallet.id);
    const past = users(closed, wallet.id);
    if (open.strategies.length > 0 || open.lanes.length > 0) groups.strategies.push({ wallet, ...open });
    else if (wallet.keySource === "watch") groups.watch.push(wallet);
    else if (wallet.keySource === "contract" || wallet.role === "vault") groups.vaults.push(wallet);
    else if (wallet.use?.state === "free") groups.free.push(wallet);
    else if (past.strategies.length > 0 || past.lanes.length > 0) groups.closed.push({ wallet, ...past });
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
