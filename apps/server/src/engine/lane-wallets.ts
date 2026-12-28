import { CHAINS, type ChainKey } from "@diversify/shared";
import type { App } from "../app.ts";
import type { StrategyRow } from "../db/store.ts";
import { strategyChains, type Lane } from "./lanes.ts";
import { type LeaseFacts, takeLaneWallet, WalletPoolError } from "./wallet-pool.ts";

/** Wallets the owner chose for chains the strategy has none on yet. */
export type NamedWallets = Partial<Record<ChainKey, string>>;

/**
 * Gives a strategy a wallet on every chain its baskets touch or it takes deposits on, and writes down its lanes (the primary one included). Nothing
 * changes for a strategy on one chain: it gets no lanes. A lane that exists is never touched: its wallet holds money and history.
 *
 * The wallets come from the recovery phrase like the strategy's own, so every lane's money is recoverable from it: a lane takes the primary wallet's account when that is free on its chain (on Ethereum and BNB Smart Chain the same address), else the
 * lowest free one, else a new one (wallet-pool.ts); only a new one needs the vault unlocked. The primary wallet must itself be derived
 * from the phrase (a vault contract or an imported key can't have siblings). Call inside the transaction that saves what made the
 * strategy multi-chain, so a refusal leaves nothing half done. `facts`: what the network said about
 * the wallets it may take (wallet-pool.ts, leaseFacts).
 */
export function ensureLaneWallets(app: App, s: StrategyRow, facts: LeaseFacts, named: NamedWallets = {}): Lane[] {
  const chains = strategyChains(app.store, s);
  const existing = app.store.lanesOf(s);
  if (chains.length === 1 && existing.length === 0) return [];
  const have = new Set(existing.map((l) => l.chain));
  const missing = chains.filter((chain) => !have.has(chain));
  // A choice that can't be followed is refused: money would be sent to the address the owner has in mind.
  for (const chain of Object.keys(named) as ChainKey[]) {
    if (named[chain] === existing.find((l) => l.chain === chain)?.walletId || (chain !== s.chain && missing.includes(chain))) continue;
    throw new WalletPoolError(
      "wallet_not_free",
      have.has(chain)
        ? `This strategy already has a wallet on ${CHAINS[chain].name}, so another can't be chosen`
        : `This strategy doesn't use ${CHAINS[chain].name}, so no wallet can be chosen there`,
    );
  }
  if (missing.length === 0) return existing;

  const primary = app.store.getWallet(s.walletId);
  if (!primary || primary.keySource !== "seed" || primary.hdIndex === null)
    throw new WalletPoolError(
      "not_seed_wallet",
      "A basket on several chains needs the strategy's wallet to be derived from the recovery phrase, so every chain's address comes from it",
      "Run the strategy on a wallet created with 'derive', or put the basket on one chain.",
    );
  for (const chain of missing) {
    if (chain === s.chain) {
      app.store.addLane(s.id, chain, primary.id);
      continue;
    }
    if (!app.chains.enabled(chain)) throw new WalletPoolError("chain_disabled", `${CHAINS[chain].name} is disabled on this server (DIVERSIFY_CHAINS)`);
    app.store.addLane(s.id, chain, takeLaneWallet(app, chain, primary.hdIndex, facts, named[chain]).id, facts.from.get(chain));
  }
  return app.store.lanesOf(s);
}
