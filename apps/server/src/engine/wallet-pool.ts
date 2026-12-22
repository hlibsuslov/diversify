import { randomUUID } from "node:crypto";
import { CHAINS, destinationAddresses, normalizeAsset, type ChainKey, type WalletUse } from "@diversify/shared";
import type { App } from "../app.ts";
import { leasesOf, openLeases, usedHdIndexes } from "../db/lease-store.ts";
import type { Store, WalletRow } from "../db/store.ts";
import { derivationPath } from "../vault/hd.ts";
import { walletAad } from "../vault/vault.ts";
import { getPrimary } from "./primary-wallet.ts";
import { spendState, unsettledBuys } from "./settlement.ts";
import { unresolvedWithdrawals, withdrawReturnKey } from "./withdrawals.ts";

/**
 * The pool of deposit wallets (ADR 0014): a strategy leases one per chain, an archived one gives them back, a new one takes the lowest
 * free account of the recovery phrase, and a new wallet is derived only when none is free. Everything that picks or derives here is
 * synchronous: called inside the transaction that saves the strategy, two creations can't get the same wallet and a crash leaves neither.
 */

/** Seed addresses tried past a taken one before giving up. */
const MAX_DERIVE_SKIPS = 20;
/**
 * Index 0 is never handed out: it is the address every wallet app shows first for the same phrase, so the owner may use it for other
 * things, and money sent there out of habit must not feed a strategy. The vault still derives it for recovery, and an index-0 wallet
 * created by an older version keeps working.
 */
const FIRST_INDEX = 1;
/** How long a creation waits for the chain's head before the lease goes by block times instead. */
const HEAD_TIMEOUT_MS = 4_000;
const OPEN_EXECUTION = "('pending', 'quoted', 'simulated', 'signed', 'submitted', 'held')";

export type WalletPoolErrorCode = "vault_locked" | "no_seed" | "not_seed_wallet" | "chain_disabled" | "no_free_index";

/** A strategy can't get a wallet on one of its chains; the message says what to do. The API turns it into a 4xx. */
export class WalletPoolError extends Error {
  readonly code: WalletPoolErrorCode;
  readonly nextAction: string | null;
  constructor(code: WalletPoolErrorCode, message: string, nextAction: string | null = null) {
    super(message);
    this.code = code;
    this.nextAction = nextAction;
  }
}

/** HTTP status of each failure: a locked vault is 423, everything else is a conflict with what exists. */
export const WALLET_POOL_STATUS: Record<WalletPoolErrorCode, number> = {
  vault_locked: 423,
  no_seed: 409,
  not_seed_wallet: 409,
  chain_disabled: 400,
  no_free_index: 409,
};

/** A deposit wallet of the recovery phrase that may belong to the pool. Imported keys, vault contracts and index 0 never do. */
export const isPoolWallet = (w: Pick<WalletRow, "role" | "keySource" | "hdIndex">): boolean =>
  w.role === "deposit" && w.keySource === "seed" && w.hdIndex !== null && w.hdIndex >= FIRST_INDEX;

/**
 * Kept out of the pool while it has another job: the chain's primary wallet (closed strategies' money is returned there) and one an open
 * strategy sends its purchases to. A strategy running there would invest what was sent home, or mix two strategies' tokens.
 */
function hasOtherJob(store: Store, w: WalletRow): boolean {
  const here = (address: string) => normalizeAsset(w.chain, address) === normalizeAsset(w.chain, w.address);
  const primary = getPrimary(store, w.chain);
  return (
    (primary !== null && here(primary.address)) ||
    store.listStrategies().some((s) => s.lifecycle !== "archived" && destinationAddresses(s.destination).some((a) => here(a)))
  );
}

/**
 * A withdrawal or forward that ended without proof that its transfer never landed. One of free money took no credits, so no repair
 * settles it: the wallet stays out of the pool, and the owner can still give it to a strategy by name.
 */
function hasUnprovenTransfer(store: Store, walletId: string): boolean {
  const rows = store.db
    .prepare(
      "SELECT id FROM executions WHERE wallet_id = ? AND kind IN ('withdraw', 'forward') AND status IN ('failed', 'skipped', 'cancelled') AND txs != '[]'",
    )
    .all(walletId) as { id: string }[];
  return rows.some(({ id }) => spendState(store.getExecution(id)!).kind === "uncertain" && !store.hasReturnedCredit(withdrawReturnKey(id)));
}

/** Whether something on the wallet has not ended: strategies' money, a trade or transfer (or one nobody knows the end of), a held deposit. */
export function isBusy(store: Store, walletId: string): boolean {
  const any = (sql: string) => store.db.prepare(sql).get(walletId) !== undefined;
  return (
    any("SELECT 1 FROM credits WHERE wallet_id = ? AND batch_id IS NULL LIMIT 1") ||
    any(`SELECT 1 FROM executions WHERE wallet_id = ? AND status IN ${OPEN_EXECUTION} LIMIT 1`) ||
    any("SELECT 1 FROM deposits WHERE wallet_id = ? AND status = 'pending' LIMIT 1") ||
    // A move between chains, from the moment it is approved (a strategy's: proposed, which already takes its credits).
    any(
      `SELECT 1 FROM bridge_ops WHERE ?1 IN (source_wallet_id, dest_wallet_id) AND state NOT IN ('SETTLED', 'DELIVERED', 'FAILED')
        AND NOT (state = 'PLANNED' AND kind != 'lane') LIMIT 1`,
    ) ||
    unresolvedWithdrawals(store, walletId).length > 0 ||
    unsettledBuys(store, walletId).length > 0 ||
    hasUnprovenTransfer(store, walletId)
  );
}

/** The chain's free wallets, the lowest account first. Worked out from the books every time, so nothing can say "free" too early. */
export function freeWallets(store: Store, chain: ChainKey): WalletRow[] {
  return store
    .listWallets()
    .filter(
      (w) => w.chain === chain && w.enabled && isPoolWallet(w) && openLeases(store.db, w.id).length === 0 && !hasOtherJob(store, w) && !isBusy(store, w.id),
    )
    .sort((a, b) => a.hdIndex! - b.hdIndex!);
}

/** What a wallet is to the strategies, as the panel shows it. */
export function walletUse(store: Store, w: WalletRow): WalletUse {
  const named = (id: string) => ({ id, name: store.getStrategy(id)?.name ?? "" });
  const leases = leasesOf(store.db, w.id);
  const open = leases.filter((l) => l.releasedAt === null);
  const now = new Set(open.map((l) => l.strategyId));
  const before = new Map(leases.flatMap((l) => (l.releasedAt === null || now.has(l.strategyId) ? [] : [[l.strategyId, l.releasedAt] as const])));
  const state =
    open.length > 1
      ? "shared"
      : open.length === 1
        ? "leased"
        : !w.enabled || !isPoolWallet(w) || hasOtherJob(store, w)
          ? "outside"
          : isBusy(store, w.id)
            ? "settling"
            : "free";
  return {
    state,
    strategies: open.map((l) => named(l.strategyId)),
    before: [...before]
      .map(([id, until]) => ({ ...named(id), until }))
      .sort((a, b) => b.until.localeCompare(a.until))
      .slice(0, 5),
  };
}

interface DerivedKey {
  address: string;
  secret: Uint8Array;
  index: number;
  path: string;
}

/**
 * The key of account `index` on a chain, derived from the recovery phrase and sealed for storage under the id the wallet will
 * have (the id is part of what the seal is bound to). The raw key is wiped before this returns.
 */
function deriveAt(app: App, chain: ChainKey, id: string, index: number): DerivedKey {
  const kind = CHAINS[chain].kind;
  const raw = app.vault.deriveSecret(kind, index);
  try {
    const address = normalizeAsset(chain, app.chains.get(chain).addressFromSecret(raw));
    return { address, secret: app.vault.encrypt(raw, walletAad({ id, chain, address })), index, path: derivationPath(kind, index) };
  } finally {
    raw.fill(0);
  }
}

/**
 * The key of a new wallet: an account of the recovery phrase that never had one on this chain, `prefer` when it is such, else the lowest.
 * One whose address is here already under another key (imported) is passed over. Synchronous: the caller inserts the wallet in the same
 * breath.
 */
export function deriveNext(app: App, chain: ChainKey, id: string, prefer?: number): DerivedKey {
  if (!app.chains.enabled(chain)) throw new WalletPoolError("chain_disabled", `${CHAINS[chain].name} is disabled on this server (DIVERSIFY_CHAINS)`);
  if (!app.vault.hasSeed) throw new WalletPoolError("no_seed", "Create or import a recovery phrase first");
  if (!app.vault.unlocked)
    throw new WalletPoolError(
      "vault_locked",
      `Unlock the vault: no wallet is free on ${CHAINS[chain].name}, and a new address is derived from the recovery phrase`,
      "Unlock the vault, then save again.",
    );
  const used = usedHdIndexes(app.store.db, chain);
  const here = new Set(app.store.listWallets().flatMap((w) => (w.chain === chain ? [w.address] : [])));
  if (prefer !== undefined && prefer >= FIRST_INDEX && !used.has(prefer)) {
    const k = deriveAt(app, chain, id, prefer);
    if (!here.has(k.address)) return k;
  }
  for (let index = FIRST_INDEX, taken = 0; taken <= MAX_DERIVE_SKIPS; index++) {
    if (used.has(index)) continue;
    const k = deriveAt(app, chain, id, index);
    if (!here.has(k.address)) return k;
    taken++;
  }
  throw new WalletPoolError("no_free_index", "No free address found near the next index");
}

/** Named by its chain and account, not after a strategy: the next one will have it too. */
function newWallet(app: App, chain: ChainKey, prefer?: number): WalletRow {
  const id = randomUUID();
  const { address, secret, index, path } = deriveNext(app, chain, id, prefer);
  const label = `${CHAINS[chain].name} ${index}`;
  return app.store.insertWallet({ id, chain, address, label, role: "deposit", secret, keySource: "seed", derivationPath: path, hdIndex: index });
}

/**
 * The wallet of a new strategy on its own chain: the lowest account free on every chain it needs, so that they share one where possible,
 * else the lowest free here, else a new one.
 */
export function takeWallet(app: App, chain: ChainKey, otherChains: readonly ChainKey[] = []): WalletRow {
  const free = freeWallets(app.store, chain);
  const others = otherChains.map((c) => new Set(freeWallets(app.store, c).map((w) => w.hdIndex)));
  return free.find((w) => others.every((o) => o.has(w.hdIndex))) ?? free[0] ?? newWallet(app, chain);
}

/** The wallet of a lane: the strategy's own account when it is free on this chain, else the lowest free, else a new one (its account first). */
export function takeLaneWallet(app: App, chain: ChainKey, index: number): WalletRow {
  const free = freeWallets(app.store, chain);
  return free.find((w) => w.hdIndex === index) ?? free[0] ?? newWallet(app, chain, index);
}

/** Per chain, the first block whose deposits count for a lease taken now; missing for a chain that couldn't be asked. */
export type LeaseHeights = ReadonlyMap<ChainKey, bigint>;

/**
 * Asked before the transaction that leases (which can't wait for a network). Only of chains with a wallet that was scanned already: the
 * others start at the head by themselves. A chain that doesn't answer doesn't hold up the strategy: see leaseCovers.
 */
export async function leaseHeights(app: App, chains: readonly ChainKey[]): Promise<LeaseHeights> {
  const out = new Map<ChainKey, bigint>();
  const scanned = new Set(
    app.store
      .listWallets()
      .filter((w) => app.store.getCursor(w.id) !== null)
      .map((w) => w.chain),
  );
  await Promise.all(
    [...new Set(chains)]
      .filter((c) => scanned.has(c) && app.chains.enabled(c))
      .map(async (chain) => {
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), HEAD_TIMEOUT_MS)));
        try {
          const head = await Promise.race([app.chains.get(chain).getHead(), late]);
          if (head !== null) out.set(chain, head + 1n);
        } catch {
          // The lease goes by block times.
        } finally {
          clearTimeout(timer);
        }
      }),
  );
  return out;
}
