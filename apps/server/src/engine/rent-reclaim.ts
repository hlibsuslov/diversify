import { NATIVE, normalizeAsset, type ChainKey } from "@diversify/shared";
import { STABLECOINS, WRAPPED_NATIVE } from "../chains/coins.ts";
import { errorMessage } from "../chains/registry.ts";
import type { ChainDriver, FeeLevel, TokenAccountInfo } from "../chains/types.ts";
import type { Config } from "../config.ts";
import type { EventBus } from "../db/events.ts";
import type { ExecutionRow, Store, WalletRow } from "../db/store.ts";
import type { Vault } from "../vault/vault.ts";
import { assessTokenAccounts, supportsClosingAccounts } from "./token-accounts.ts";

/**
 * The engine's own close of empty token accounts (ADR 0026). It queues the same `close_accounts` execution the owner's button queues,
 * marked `params.auto`; the executor carries it out and checks everything here once more before it signs.
 */

/** A wallet is looked at, and closes accounts by itself, at most this often. */
export const RECLAIM_EVERY_MS = 24 * 3600_000;
/** Closing pays only when the rent returned is at least this many times the network fee of the transaction. */
export const RECLAIM_MIN_RENT_TO_FEE = 20n;
/** A token the wallet bought, sold or sent this recently keeps its account: it may well be needed again. */
export const RECLAIM_IDLE_MS = 7 * 24 * 3600_000;

/** The execution was queued by the engine itself, not by the owner. */
export function isAutoClose(e: Pick<ExecutionRow, "kind" | "params">): boolean {
  return e.kind === "close_accounts" && e.params.auto === true;
}

export function worthClosing(rentLamports: bigint, feeLamports: bigint): boolean {
  return rentLamports > 0n && rentLamports >= RECLAIM_MIN_RENT_TO_FEE * feeLamports;
}

/**
 * Why the engine leaves alone an account the owner could close by hand, in words; null: it may go. Closing an account that is opened
 * again soon returns nothing (the next buy locks the same rent) and costs the fee, so whatever may be needed again stays: the coins
 * buys and moves between chains are paid in, an address somebody has paid into, a token the wallet has just traded.
 */
export function autoKeeper(store: Store, wallet: WalletRow, now = Date.now()): (info: TokenAccountInfo) => string | null {
  const chain: ChainKey = wallet.chain;
  const wrapped = WRAPPED_NATIVE[chain];
  const payment = new Set([...(STABLECOINS[chain] ?? []), ...(wrapped ? [wrapped] : [])].map((a) => normalizeAsset(chain, a)));
  const deposited = new Set(
    (store.db.prepare("SELECT DISTINCT asset FROM deposits WHERE wallet_id = ?").all(wallet.id) as { asset: string }[]).map((r) => r.asset),
  );
  const recent = new Set<string>();
  const mine = normalizeAsset(chain, wallet.address);
  const rows = store.db
    .prepare("SELECT wallet_id, to_address, asset_in, asset_out FROM executions WHERE chain = ? AND kind != 'close_accounts' AND updated_at > ?")
    .all(chain, new Date(now - RECLAIM_IDLE_MS).toISOString()) as {
    wallet_id: string;
    to_address: string | null;
    asset_in: string;
    asset_out: string | null;
  }[];
  for (const r of rows) {
    if (r.wallet_id !== wallet.id && (r.to_address === null || normalizeAsset(chain, r.to_address) !== mine)) continue;
    for (const asset of [r.asset_in, r.asset_out]) if (asset !== null && asset !== NATIVE) recent.add(asset);
  }
  return (info) => {
    const mint = normalizeAsset(chain, info.mint);
    if (info.isNative || payment.has(mint)) return "it is a coin buys are paid in";
    if (info.delegate) return "it has a delegate";
    if (deposited.has(mint)) return "the wallet has received this token as a deposit";
    if (recent.has(mint)) return "the wallet traded or sent this token in the last 7 days";
    return null;
  };
}

export interface RentReclaimerDeps {
  store: Store;
  chains: { enabled(chain: ChainKey): boolean; get(chain: ChainKey): ChainDriver };
  vault: Pick<Vault, "unlocked">;
  bus: Pick<EventBus, "log" | "logThrottled">;
  config: Pick<Config, "allowLive">;
  feeLevel: FeeLevel;
  /** Called after a close was queued, to wake the executor. */
  onQueued?: () => void;
  now?: () => number;
}

export class RentReclaimer {
  /** When each wallet's accounts were last read, epoch ms: a restart reads them again, and the stored close still holds the day. */
  private readonly looked = new Map<string, number>();
  private readonly d: RentReclaimerDeps;

  constructor(deps: RentReclaimerDeps) {
    this.d = deps;
  }

  /** Whether a close the engine starts could be signed at all right now. The executor asks the same switches again before the key is used. */
  private live(chain: ChainKey): boolean {
    const s = this.d.store.getSettings();
    if (!s.reclaimRent.enabled || s.killSwitch || !this.d.vault.unlocked) return false;
    return chain === "mock" || (this.d.config.allowLive && s.tradingMode === "live");
  }

  /** The engine's own close of this wallet's accounts since `since`, whatever became of it. */
  private closedSince(walletId: string, since: number): boolean {
    return (
      this.d.store.db
        .prepare("SELECT 1 FROM executions WHERE kind = 'close_accounts' AND wallet_id = ? AND created_at > ? AND json_extract(params, '$.auto') = 1 LIMIT 1")
        .get(walletId, new Date(since).toISOString()) !== undefined
    );
  }

  /** One pass over the wallets: at most one close transaction is queued for each. Returns what was queued. */
  async tick(): Promise<ExecutionRow[]> {
    const queued: ExecutionRow[] = [];
    for (const wallet of this.d.store.listWallets()) {
      try {
        const e = await this.reclaim(wallet);
        if (e) queued.push(e);
      } catch (err) {
        this.d.bus.logThrottled(
          `reclaim:${wallet.id}`,
          RECLAIM_EVERY_MS,
          "warn",
          "close_accounts",
          `Rent not reclaimed on ${wallet.label}: ${errorMessage(err)}`,
          {
            walletId: wallet.id,
          },
        );
      }
    }
    if (queued.length > 0) this.d.onQueued?.();
    return queued;
  }

  private async reclaim(wallet: WalletRow): Promise<ExecutionRow | null> {
    const now = (this.d.now ?? Date.now)();
    if (!wallet.enabled || !wallet.secret || !this.d.chains.enabled(wallet.chain) || !this.live(wallet.chain)) return null;
    const driver = this.d.chains.get(wallet.chain);
    if (!supportsClosingAccounts(driver)) return null;
    if (now - (this.looked.get(wallet.id) ?? -Infinity) < RECLAIM_EVERY_MS || this.closedSince(wallet.id, now - RECLAIM_EVERY_MS)) return null;
    this.looked.set(wallet.id, now);

    const keep = autoKeeper(this.d.store, wallet, now);
    const idle = assessTokenAccounts(this.d.store, wallet, await driver.listTokenAccounts(wallet.address))
      .filter((a) => a.closable && keep(a.info) === null)
      .map((a) => a.info);
    // One transaction a day: the accounts that hold the most rent first.
    const chosen = idle
      .toSorted((a, b) => (a.rentLamports === b.rentLamports ? 0 : a.rentLamports > b.rentLamports ? -1 : 1))
      .slice(0, driver.closeAccountsPerTx);
    const rent = chosen.reduce((sum, a) => sum + a.rentLamports, 0n);
    if (chosen.length === 0 || !worthClosing(rent, await driver.estimateCloseAccountsFee(chosen.length, this.d.feeLevel))) return null;

    const mode = this.d.store.getSettings().tradingMode;
    // The switches may have moved, or the wallet been removed, while the chain was read: looked at again and written in one step.
    const e = this.d.store.transaction(() => {
      if (!this.d.store.getWallet(wallet.id)) return null;
      if (!this.live(wallet.chain) || this.d.store.getSettings().tradingMode !== mode || this.closedSince(wallet.id, now - RECLAIM_EVERY_MS)) return null;
      return this.d.store.insertExecution({
        kind: "close_accounts",
        mode,
        status: "pending",
        chain: wallet.chain,
        walletId: wallet.id,
        depositId: null,
        strategyId: null,
        parentId: null,
        assetIn: NATIVE,
        assetOut: null,
        amountIn: rent.toString(),
        toAddress: null,
        params: { accounts: chosen.map((a) => a.account), runMode: mode, auto: true, part: 1, parts: 1 },
      });
    });
    if (e) {
      this.d.bus.log(
        "info",
        "close_accounts",
        `Closing ${chosen.length} empty token account${chosen.length === 1 ? "" : "s"} on ${wallet.label}: the rent returns to the wallet`,
        {
          executionId: e.id,
          walletId: wallet.id,
        },
      );
    }
    return e;
  }
}
