import { CHAIN_STABLES, type ChainKey, normalizeAsset, type Strategy } from "@diversify/shared";
import { usesWallet } from "./wallet-groups";

type Taker = Pick<Strategy, "chain" | "walletId" | "lanes" | "triggerAssets">;

/**
 * What a strategy with lanes is credited with on one of their chains: the stablecoins it pays with on its own, there under another address
 * (the server's `laneShareOf`). Nothing else sent there is invested.
 */
export function laneAssets(strategy: Pick<Strategy, "chain" | "triggerAssets">, chain: ChainKey): string[] {
  const named = new Set(strategy.triggerAssets.map((a) => (a === "*" ? a : normalizeAsset(strategy.chain, a))));
  const pays = CHAIN_STABLES[strategy.chain].filter((s) => named.has("*") || named.has(s.address)).map((s) => s.symbol);
  return CHAIN_STABLES[chain].filter((s) => pays.includes(s.symbol)).map((s) => s.address);
}

/** Whether a strategy invests what is sent to a wallet, and with which assets the ones that do so pay. */
export function takenAt(wallet: { id: string; chain: ChainKey }, strategies: readonly Taker[]): { invested: boolean; assets: string[] } {
  const users = strategies.filter((s) => usesWallet(s, wallet.id));
  const assets = users.flatMap((s) => (s.lanes.length > 0 ? laneAssets(s, wallet.chain) : s.triggerAssets));
  return { invested: users.length > 0, assets: [...new Set(assets)] };
}
