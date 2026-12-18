import { randomUUID } from "node:crypto";
import { CHAINS, normalizeAsset, type ChainKey } from "@diversify/shared";
import type { App } from "../app.ts";
import type { StrategyRow, WalletRow } from "../db/store.ts";
import { derivationPath } from "../vault/hd.ts";
import { walletAad } from "../vault/vault.ts";
import { strategyChains, type Lane } from "./lanes.ts";

/** Seed addresses tried past a taken one before giving up. */
export const MAX_DERIVE_SKIPS = 20;

/**
 * Index 0 is never handed out: it is the address every wallet app shows first for the same phrase, so the owner may use
 * it for other things, and money sent there out of habit must not feed a strategy. The vault still derives it for
 * recovery, and an index-0 wallet created by an older version keeps working.
 */
const FIRST_FREE_INDEX = 1;

/** One past the highest derived index on this chain, so an address that was ever handed out is not reused. */
export function nextHdIndex(app: App, chain: ChainKey): number {
  let max = FIRST_FREE_INDEX - 1;
  for (const w of app.store.listWallets()) if (w.chain === chain && w.hdIndex !== null && w.hdIndex > max) max = w.hdIndex;
  return max + 1;
}

/**
 * The key of account `index` on a chain, derived from the recovery phrase and sealed for storage under the id the wallet will
 * have (the id is part of what the seal is bound to). Synchronous from derivation to seal; the caller inserts the wallet in the
 * same breath and checks the address is not taken. The raw key is wiped before this returns.
 */
export function deriveWalletAt(app: App, chain: ChainKey, id: string, index: number): { address: string; secret: Uint8Array; index: number; path: string } {
  const kind = CHAINS[chain].kind;
  const raw = app.vault.deriveSecret(kind, index);
  try {
    const address = normalizeAsset(chain, app.chains.get(chain).addressFromSecret(raw));
    return { address, secret: app.vault.encrypt(raw, walletAad({ id, chain, address })), index, path: derivationPath(kind, index) };
  } finally {
    raw.fill(0);
  }
}

export type LaneWalletErrorCode = "vault_locked" | "not_seed_wallet" | "chain_disabled" | "no_free_index" | "wallet_conflict";

/** A strategy can't get a wallet on one of its chains; the message says what to do. The API turns it into a 4xx. */
export class LaneWalletError extends Error {
  readonly code: LaneWalletErrorCode;
  readonly nextAction: string | null;
  constructor(code: LaneWalletErrorCode, message: string, nextAction: string | null = null) {
    super(message);
    this.code = code;
    this.nextAction = nextAction;
  }
}

/** HTTP status of each failure: a locked vault is 423, everything else is a conflict with what exists. */
export const LANE_WALLET_STATUS: Record<LaneWalletErrorCode, number> = {
  vault_locked: 423,
  not_seed_wallet: 409,
  chain_disabled: 400,
  no_free_index: 409,
  wallet_conflict: 409,
};

/**
 * Gives a strategy a wallet on every chain its baskets touch and writes down its lanes (the primary one included). Nothing
 * changes for a strategy on one chain: it gets no lanes. A lane that exists is never touched: its wallet holds money and history.
 *
 * The wallets come from the recovery phrase like the strategy's own, so every lane's money is recoverable from it:
 * EVM lanes take the primary wallet's account (the same address on Ethereum and BNB Smart Chain) unless another strategy has that
 * address there; a Solana lane takes that account too when its address is free, else the next free one. Needs the vault unlocked,
 * and a primary wallet that is itself derived from the phrase (a vault contract or an imported key can't have siblings). Call
 * inside the transaction that saves what made the strategy multi-chain, so a refusal leaves nothing half done.
 */
export function ensureLaneWallets(app: App, s: StrategyRow): Lane[] {
  const chains = strategyChains(app.store, s);
  const existing = app.store.lanesOf(s);
  if (chains.length === 1 && existing.length === 0) return [];
  const have = new Set(existing.map((l) => l.chain));
  const missing = chains.filter((chain) => !have.has(chain));
  if (missing.length === 0) return existing;

  const primary = app.store.getWallet(s.walletId);
  if (!primary || primary.keySource !== "seed" || primary.hdIndex === null)
    throw new LaneWalletError(
      "not_seed_wallet",
      "A basket on several chains needs the strategy's wallet to be derived from the recovery phrase, so every chain's address comes from it",
      "Run the strategy on a wallet created with 'derive', or put the basket on one chain.",
    );
  for (const chain of missing) {
    if (chain === s.chain) {
      app.store.addLane(s.id, chain, primary.id);
      continue;
    }
    if (!app.chains.enabled(chain)) throw new LaneWalletError("chain_disabled", `${CHAINS[chain].name} is disabled on this server (DIVERSIFY_CHAINS)`);
    app.store.addLane(s.id, chain, walletOn(app, s.id, primary, primary.hdIndex, chain).id);
  }
  return app.store.lanesOf(s);
}

/** The strategy's wallet on `chain`: an existing seed wallet with the address its account has there, or a new one. */
function walletOn(app: App, strategyId: string, primary: WalletRow, primaryIndex: number, chain: ChainKey): WalletRow {
  if (!app.vault.unlocked)
    throw new LaneWalletError(
      "vault_locked",
      "Unlock the vault: the strategy's addresses on its other chains are derived from the recovery phrase",
      "Unlock the vault, then save again.",
    );
  const sameFamily = CHAINS[chain].kind === CHAINS[primary.chain].kind;
  const id = randomUUID();
  const label = `${primary.label} · ${CHAINS[chain].name}`;
  const attempt = (index: number) => deriveWalletAt(app, chain, id, index);
  const onChain = (address: string) => app.store.listWallets().find((w) => w.chain === chain && w.address === address);
  const insert = (k: ReturnType<typeof attempt>) =>
    app.store.insertWallet({
      id,
      chain,
      address: k.address,
      label,
      role: "deposit",
      secret: k.secret,
      keySource: "seed",
      derivationPath: k.path,
      hdIndex: k.index,
    });

  // The primary's account first. The same chain family has the same address there: that wallet is the lane's, if it is usable.
  let k = attempt(primaryIndex);
  const same = onChain(k.address);
  if (!same) return insert(k);
  if (sameFamily) {
    if (same.role !== "deposit" || same.keySource !== "seed")
      throw new LaneWalletError(
        "wallet_conflict",
        `The address this strategy would use on ${CHAINS[chain].name} (${same.address}) is already a ${same.role === "deposit" ? "wallet whose key is not derived from the recovery phrase" : `${same.role} wallet`}`,
        "Remove that wallet, or keep the basket on one chain.",
      );
    // A wallet another strategy runs on (as its own or a lane's) is never shared: one deposit there would credit both.
    if (!app.store.strategiesOnWallet(same.id).some((x) => x.id !== strategyId)) return same;
  }
  // That account's address is taken on this chain (another family, or another strategy's wallet), so the lane takes the next free
  // account.
  for (let index = nextHdIndex(app, chain), skips = 0; ; index++, skips++) {
    k = attempt(index);
    if (!onChain(k.address)) return insert(k);
    if (skips >= MAX_DERIVE_SKIPS) throw new LaneWalletError("no_free_index", "No free address found near the next index");
  }
}
