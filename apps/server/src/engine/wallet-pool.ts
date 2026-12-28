import { randomUUID } from "node:crypto";
import { CHAINS, destinationAddresses, NATIVE, normalizeAsset, type ChainKey, type WalletUse } from "@diversify/shared";
import type { App } from "../app.ts";
import { leasesOf, openLeases, usedHdIndexes } from "../db/lease-store.ts";
import type { Store, StrategyRow, WalletRow } from "../db/store.ts";
import { derivationPath } from "../vault/hd.ts";
import { walletAad } from "../vault/vault.ts";
import { getPrimary } from "./primary-wallet.ts";
import { scanGaps } from "./scan-gaps.ts";
import { spendState, unprovenBuys } from "./settlement.ts";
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
/** How long a creation waits for the network: without a head the lease goes by block times, without a balance the wallet counts as empty. */
const NETWORK_TIMEOUT_MS = 4_000;
const OPEN_EXECUTION = "('pending', 'quoted', 'simulated', 'signed', 'submitted', 'held')";
/** A move between chains counts from the moment it is approved (a strategy's: proposed, which already takes its credits). */
const AND_OPEN_MOVE = "AND state NOT IN ('SETTLED', 'DELIVERED', 'FAILED') AND NOT (state = 'PLANNED' AND kind != 'lane')";
/** A token worth less than this left on a wallet is a rest of a trade, not money. */
const HOLDS_MIN_USD = 1;

export type WalletPoolErrorCode = "vault_locked" | "no_seed" | "not_seed_wallet" | "chain_disabled" | "no_free_index" | "wallet_not_free";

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
  wallet_not_free: 409,
};

/** A deposit wallet of the recovery phrase that may belong to the pool. Imported keys, vault contracts and index 0 never do. */
export const isPoolWallet = (w: Pick<WalletRow, "role" | "keySource" | "hdIndex">): boolean =>
  w.role === "deposit" && w.keySource === "seed" && w.hdIndex !== null && w.hdIndex >= FIRST_INDEX;

const isAddressOf =
  (w: WalletRow) =>
  (address: string): boolean =>
    normalizeAsset(w.chain, address) === normalizeAsset(w.chain, w.address);

/** The chain's primary wallet: closed strategies' money is returned there. */
export function isPrimary(store: Store, w: WalletRow): boolean {
  const primary = getPrimary(store, w.chain);
  return primary !== null && isAddressOf(w)(primary.address);
}

/** The strategies that are not archived and send what they buy to this wallet. */
export const sendersTo = (store: Store, w: WalletRow): StrategyRow[] =>
  store.listStrategies().filter((s) => s.lifecycle !== "archived" && destinationAddresses(s.destination).some(isAddressOf(w)));

/** Kept out of the pool while it has another job: a strategy running there would invest what was sent home, or mix two strategies' tokens. */
const hasOtherJob = (store: Store, w: WalletRow): boolean => isPrimary(store, w) || sendersTo(store, w).length > 0;

const ENDED = "('failed', 'skipped', 'cancelled')";

/**
 * A transfer, forward or manual buy that ended without proof that it never landed. One of free money took no credits, so no repair
 * settles it: the wallet stays out of the pool, and the owner can still give it to a strategy by name.
 */
const isUnproven = (store: Store, id: string): boolean =>
  spendState(store.getExecution(id)!).kind === "uncertain" && !store.hasReturnedCredit(withdrawReturnKey(id));

/** What another wallet of ours may still pay here: a transfer or move under way, and the trades that ended without proof. */
export function incoming(store: Store, w: WalletRow): { underWay: boolean; unproven: string[] } {
  const here = isAddressOf(w);
  const sends = store.db
    .prepare(
      `SELECT id, to_address, status IN ${OPEN_EXECUTION} AS open FROM executions
       WHERE chain = ? AND to_address IS NOT NULL AND (status IN ${OPEN_EXECUTION} OR (status IN ${ENDED} AND txs != '[]'))`,
    )
    .all(w.chain) as { id: string; to_address: string; open: number }[];
  const moves = store.db.prepare(`SELECT recipient FROM bridge_ops WHERE dest_chain = ? ${AND_OPEN_MOVE}`).all(w.chain) as { recipient: string }[];
  const mine = sends.filter((e) => here(e.to_address));
  return {
    underWay: mine.some((e) => e.open === 1) || moves.some((m) => here(m.recipient)),
    unproven: mine.filter((e) => e.open === 0 && isUnproven(store, e.id)).map((e) => e.id),
  };
}

/** Whether money may still arrive here from another wallet of ours: a strategy opened now would take it for its own deposit. */
function isRecipient(store: Store, w: WalletRow): boolean {
  const { underWay, unproven } = incoming(store, w);
  return underWay || unproven.length > 0;
}

/** What on the wallet has not ended: strategies' money waiting to be spent ("pot"), or a trade, transfer, move or held deposit ("work"). */
export function openOn(store: Store, walletId: string): "pot" | "work" | null {
  const any = (sql: string) => store.db.prepare(sql).get(walletId) !== undefined;
  if (any("SELECT 1 FROM credits WHERE wallet_id = ? AND batch_id IS NULL LIMIT 1")) return "pot";
  if (
    any(`SELECT 1 FROM executions WHERE wallet_id = ? AND status IN ${OPEN_EXECUTION} LIMIT 1`) ||
    any("SELECT 1 FROM deposits WHERE wallet_id = ? AND status = 'pending' LIMIT 1") ||
    any(`SELECT 1 FROM bridge_ops WHERE ?1 IN (source_wallet_id, dest_wallet_id) ${AND_OPEN_MOVE} LIMIT 1`)
  )
    return "work";
  return null;
}

/** The wallet's transfers, forwards and manual buys that ended without proof that they never landed. */
export function unprovenOn(store: Store, walletId: string): string[] {
  // +kind: by status, the few that failed; by kind SQLite would read every transfer ever made.
  const ended = store.db
    .prepare(`SELECT id FROM executions WHERE wallet_id = ? AND +kind IN ('withdraw', 'forward', 'manual_buy') AND status IN ${ENDED} AND txs != '[]'`)
    .all(walletId) as { id: string }[];
  return ended.map((e) => e.id).filter((id) => isUnproven(store, id));
}

/** Whether something on the wallet, or on its way to it, has not ended or was never explained: whose money it is gets settled first. */
export function isBusy(store: Store, w: WalletRow): boolean {
  return (
    openOn(store, w.id) !== null ||
    unresolvedWithdrawals(store, w.id).length > 0 ||
    unprovenBuys(store, w.id).length > 0 ||
    unprovenOn(store, w.id).length > 0 ||
    // Money or blocks of the wallet that no record explains: whose it is gets settled before someone else has the address.
    scanGaps(store).some((g) => g.walletId === w.id) ||
    isRecipient(store, w)
  );
}

/** The chain's free wallets, the lowest account first. Worked out from the books every time, so nothing can say "free" too early. */
export function freeWallets(store: Store, chain: ChainKey): WalletRow[] {
  return store
    .listWallets()
    .filter((w) => w.chain === chain && w.enabled && isPoolWallet(w) && openLeases(store.db, w.id).length === 0 && !hasOtherJob(store, w) && !isBusy(store, w))
    .sort((a, b) => a.hdIndex! - b.hdIndex!);
}

const offered = (store: Store, chain: ChainKey, { mayTake }: LeaseFacts): WalletRow[] => freeWallets(store, chain).filter((w) => mayTake?.(w.id) ?? true);

/** What a wallet is to the strategies, as the panel shows it. */
export function walletUse(store: Store, w: WalletRow): WalletUse {
  const named = (id: string) => ({ id, name: store.strategyRecord(id)?.name ?? "" });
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
          : isBusy(store, w)
            ? "settling"
            : "free";
  return {
    state,
    strategies: open.map((l) => named(l.strategyId)),
    before: [...before]
      .map(([id, until]) => ({ ...named(id), until }))
      .filter((b) => b.name !== "") // its history was erased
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
  // An address that was removed counts too: it comes back only by its own key.
  const here = new Set(app.store.walletRecords().flatMap((w) => (w.chain === chain ? [w.address] : [])));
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
 * The wallet of a new strategy on its own chain: an account free on every chain it needs, so that they share one where possible, else one
 * free here, else a new one. Each time one without money left on it goes first, then the lowest account.
 */
export function takeWallet(app: App, chain: ChainKey, otherChains: readonly ChainKey[], facts: LeaseFacts): WalletRow {
  const { holding } = facts;
  const free = offered(app.store, chain, facts);
  const others = otherChains.map((c) => new Map(offered(app.store, c, facts).map((w) => [w.hdIndex, w.id])));
  const empty = (w: WalletRow) => !holding.has(w.id);
  const shared = free.filter((w) => others.every((o) => o.has(w.hdIndex)));
  return (
    shared.find((w) => empty(w) && others.every((o) => !holding.has(o.get(w.hdIndex)!))) ?? free.find(empty) ?? shared[0] ?? free[0] ?? newWallet(app, chain)
  );
}

/**
 * The wallet of a lane: the strategy's own account when it is free on this chain, else the lowest free (one without money first), else a
 * new one. `named`: the one the owner chose, which has to be free too, since a lane's wallet is never shared.
 */
export function takeLaneWallet(app: App, chain: ChainKey, index: number, facts: LeaseFacts, named?: string): WalletRow {
  const free = offered(app.store, chain, facts);
  if (named !== undefined) {
    const chosen = free.find((w) => w.id === named);
    if (chosen) return chosen;
    throw new WalletPoolError(
      "wallet_not_free",
      `The wallet chosen for ${CHAINS[chain].name} is not free: a strategy has it, money on it is not settled, or it isn't a deposit wallet of the recovery phrase on that chain`,
      "Choose a free wallet, or leave the choice to the engine.",
    );
  }
  const empty = free.filter((w) => !facts.holding.has(w.id));
  const own = (w: WalletRow) => w.hdIndex === index;
  return empty.find(own) ?? empty[0] ?? free.find(own) ?? free[0] ?? newWallet(app, chain, index);
}

/** What only the network knows about the wallets a lease may take, asked before the transaction that takes it (which can't wait). */
export interface LeaseFacts {
  /** Per chain, the first block whose deposits count for a lease taken now; missing for a chain that couldn't be asked (see leaseCovers). */
  from: ReadonlyMap<ChainKey, bigint>;
  /** Free wallets known to have tokens worth something left on them. The fee coin doesn't count: it pays the next strategy's fees. */
  holding: ReadonlySet<string>;
  /**
   * For an API key held to its own strategies (ADR 0020): which free wallets it may be given. Money left on one by anybody else would
   * become money it may spend, so it gets one only its strategies had, or a new one.
   */
  mayTake?: (walletId: string) => boolean;
}

/** Everything else is read again after this: the strategy, the basket and the free wallets may have changed while it waited. */
export async function leaseFacts(app: App, chains: readonly ChainKey[], mayTake: (walletId: string) => boolean = () => true): Promise<LeaseFacts> {
  const from = new Map<ChainKey, bigint>();
  const holding = new Set<string>();
  // A wallet never scanned starts at the head by itself, so a chain with none scanned isn't asked.
  const scanned = new Set(
    app.store
      .listWallets()
      .filter((w) => app.store.getCursor(w.id) !== null)
      .map((w) => w.chain),
  );
  const asked = [...new Set(chains)].filter((c) => app.chains.enabled(c));
  const questions = asked.flatMap((chain) => {
    const free = freeWallets(app.store, chain);
    return [
      ...(scanned.has(chain) ? [async () => void from.set(chain, (await app.chains.get(chain).getHead()) + 1n)] : []),
      ...(free.length > 1 ? free.map((w) => async () => void ((await holdsMoney(app, w)) && holding.add(w.id))) : []),
    ];
  });
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, NETWORK_TIMEOUT_MS)));
  // A question that fails or is late is left unanswered; the answers are copied, so a late one changes nothing.
  await Promise.race([Promise.allSettled(questions.map((ask) => ask())), late]);
  clearTimeout(timer);
  return { from: new Map(from), holding: new Set(holding), mayTake };
}

/** Whether a token the wallet ever received or bought is still on it and worth something. */
async function holdsMoney(app: App, w: WalletRow): Promise<boolean> {
  const known = app.store.db
    .prepare(
      "SELECT asset FROM deposits WHERE wallet_id = ?1 AND simulated = 0 UNION SELECT asset_out FROM executions WHERE wallet_id = ?1 AND asset_out IS NOT NULL",
    )
    .all(w.id) as { asset: string }[];
  const assets = known.map((r) => r.asset).filter((a) => a !== NATIVE);
  if (assets.length === 0) return false;
  const driver = app.chains.get(w.chain);
  const all = driver.getWalletBalances ? new Map([...(await driver.getWalletBalances(w.address))].map(([a, v]) => [normalizeAsset(w.chain, a), v])) : null;
  // One after the other: a burst of reads is what a node answers with 429, and the first one found is enough.
  for (const asset of assets) {
    const amount = all ? (all.get(asset) ?? 0n) : await driver.getBalance(w.address, asset);
    if (amount > 0n && ((await app.prices.valueUsd(w.chain, asset, amount)) ?? 0) >= HOLDS_MIN_USD) return true;
  }
  return false;
}
