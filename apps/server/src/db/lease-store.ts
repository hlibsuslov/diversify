import type { Db } from "./db.ts";
import type { DepositRow } from "./store.ts";

/**
 * Wallet leases (ADR 0014): which strategy has a wallet, and since when. A strategy holds one open lease for its own wallet and one per
 * lane, from its creation until it is archived; the closed ones say whose address it was before. `strategies.wallet_id` and
 * `strategy_lanes` keep saying which wallet it is; a lease adds the period and whether the wallet is shared.
 *
 * Written only by the store's own methods (saveStrategy, addLane, setStrategyLifecycle), so no path can forget one.
 */
export interface LeaseRow {
  id: number;
  walletId: string;
  strategyId: string;
  /** The owner put several strategies on this wallet. Without it no other open lease may exist (unique index). */
  shared: boolean;
  leasedAt: string;
  /** The first block whose deposits are this strategy's (0: all of them). Null: the chain couldn't be asked, block times decide. */
  leasedHeight: bigint | null;
  releasedAt: string | null;
}

/** Each strategy and each wallet it runs on. */
const USES = "SELECT id AS strategy_id, wallet_id FROM strategies UNION SELECT strategy_id, wallet_id FROM strategy_lanes";

/**
 * Makes the leases say what the strategies say: a missing lease is written, one a strategy no longer has is released. Fills the table
 * when it is created, and runs at every start: a version without leases that ran in between left strategies that no deposit would reach.
 */
export function syncLeases(db: Db): void {
  db.exec(`
    UPDATE wallet_leases SET released_at = COALESCE((SELECT closed_at FROM strategies s WHERE s.id = strategy_id), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     WHERE released_at IS NULL AND NOT EXISTS (
       SELECT 1 FROM (${USES}) u JOIN strategies s ON s.id = u.strategy_id
        WHERE u.strategy_id = wallet_leases.strategy_id AND u.wallet_id = wallet_leases.wallet_id AND s.lifecycle != 'archived');
    INSERT INTO wallet_leases (wallet_id, strategy_id, shared, leased_at, leased_height, released_at)
      SELECT u.wallet_id, s.id,
             s.lifecycle != 'archived' AND 1 < (SELECT COUNT(*) FROM (${USES}) o JOIN strategies os ON os.id = o.strategy_id
                                                 WHERE o.wallet_id = u.wallet_id AND os.lifecycle != 'archived'),
             s.created_at,
             CASE WHEN EXISTS (SELECT 1 FROM wallet_leases p WHERE p.wallet_id = u.wallet_id) THEN NULL ELSE 0 END, -- written again for a wallet somebody had: block times decide
             CASE WHEN s.lifecycle = 'archived' THEN COALESCE(s.closed_at, s.updated_at) END
        FROM (${USES}) u JOIN strategies s ON s.id = u.strategy_id
       WHERE NOT EXISTS (SELECT 1 FROM wallet_leases l WHERE l.strategy_id = s.id AND l.wallet_id = u.wallet_id
                           AND (l.released_at IS NULL OR s.lifecycle = 'archived'))
       ORDER BY s.created_at;
    -- The first fill (v28) gave every lease block 0. On a wallet another strategy had before, that made its past deposits the next one's:
    -- block times decide there. openLease never writes 0 for such a wallet, so a 0 here is always that fill's.
    UPDATE wallet_leases SET leased_height = NULL
     WHERE released_at IS NULL AND leased_height = 0
       AND EXISTS (SELECT 1 FROM wallet_leases p WHERE p.wallet_id = wallet_leases.wallet_id AND p.strategy_id != wallet_leases.strategy_id AND p.id < wallet_leases.id);
    UPDATE wallet_leases SET shared = 1
     WHERE released_at IS NULL AND 1 < (SELECT COUNT(*) FROM wallet_leases o WHERE o.wallet_id = wallet_leases.wallet_id AND o.released_at IS NULL);
    INSERT OR IGNORE INTO hd_indexes (chain, hd_index) SELECT chain, hd_index FROM wallets WHERE hd_index IS NOT NULL;
  `);
}

type Row = Record<string, unknown>;
const leaseRow = (r: Row): LeaseRow => ({
  id: Number(r.id),
  walletId: String(r.wallet_id),
  strategyId: String(r.strategy_id),
  shared: Boolean(r.shared),
  leasedAt: String(r.leased_at),
  leasedHeight: r.leased_height === null ? null : BigInt(String(r.leased_height)),
  releasedAt: r.released_at === null ? null : String(r.released_at),
});

/** Every lease a wallet ever had, the oldest first. */
export function leasesOf(db: Db, walletId: string): LeaseRow[] {
  return (db.prepare("SELECT * FROM wallet_leases WHERE wallet_id = ? ORDER BY id").all(walletId) as Row[]).map(leaseRow);
}

export function openLeases(db: Db, walletId: string): LeaseRow[] {
  return (db.prepare("SELECT * FROM wallet_leases WHERE wallet_id = ? AND released_at IS NULL ORDER BY id").all(walletId) as Row[]).map(leaseRow);
}

/**
 * Gives a strategy a wallet, inside the caller's transaction. A wallet that another strategy has becomes shared by all of them; with
 * `exclusive` that is refused instead. `height`: the first block whose deposits count (the chain's head when the lease was asked for,
 * plus one); left out, block times decide. A wallet nobody had and never scanned takes all its scan finds (a first scan starts at the head).
 */
export function openLease(db: Db, walletId: string, strategyId: string, opts: { height?: bigint | null; exclusive?: boolean } = {}): void {
  const others = openLeases(db, walletId);
  if (others.some((l) => l.strategyId === strategyId)) return;
  if (others.length > 0 && opts.exclusive) throw new Error(`Wallet ${walletId} is another strategy's`);
  if (others.length > 0) db.prepare("UPDATE wallet_leases SET shared = 1 WHERE wallet_id = ? AND released_at IS NULL").run(walletId);
  const scanned = db.prepare("SELECT 1 FROM cursors WHERE wallet_id = ?").get(walletId) !== undefined;
  const height = scanned || leasesOf(db, walletId).length > 0 ? (opts.height ?? null) : 0n;
  db.prepare("INSERT INTO wallet_leases (wallet_id, strategy_id, shared, leased_at, leased_height) VALUES (?, ?, ?, ?, ?)").run(
    walletId,
    strategyId,
    others.length > 0 ? 1 : 0,
    new Date().toISOString(),
    height,
  );
}

/** The strategy gives its wallets back: all of them, or one. */
export function releaseLeases(db: Db, strategyId: string, walletId?: string): void {
  db.prepare("UPDATE wallet_leases SET released_at = ? WHERE strategy_id = ?2 AND released_at IS NULL AND wallet_id = COALESCE(?3, wallet_id)").run(
    new Date().toISOString(),
    strategyId,
    walletId ?? null,
  );
}

/** Whether a deposit on this wallet is the strategy's: it has the wallet, and the money arrived since it does. */
export function leaseCovers(
  db: Db,
  strategyId: string,
  walletId: string,
  deposit: Pick<DepositRow, "blockNumber" | "blockTime"> & Partial<Pick<DepositRow, "simulated">>,
): boolean {
  const lease = openLeases(db, walletId).find((l) => l.strategyId === strategyId);
  if (!lease) return false;
  // A simulated deposit is made by hand on the wallet as it is now; it has no block.
  if (deposit.simulated) return deposit.blockTime === null || deposit.blockTime >= Date.parse(lease.leasedAt);
  if (lease.leasedHeight !== null) return BigInt(deposit.blockNumber) >= lease.leasedHeight;
  return deposit.blockTime !== null && deposit.blockTime >= Date.parse(lease.leasedAt);
}

/** An account of the recovery phrase that got a wallet on a chain; kept when the wallet is removed, so its address is never given out again. */
export function noteHdIndex(db: Db, chain: string, index: number): void {
  db.prepare("INSERT OR IGNORE INTO hd_indexes (chain, hd_index) VALUES (?, ?)").run(chain, index);
}

export function usedHdIndexes(db: Db, chain: string): Set<number> {
  return new Set((db.prepare("SELECT hd_index FROM hd_indexes WHERE chain = ?").all(chain) as { hd_index: number }[]).map((r) => r.hd_index));
}
