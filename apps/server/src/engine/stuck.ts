import { CASH, CHAINS, NATIVE, type ChainKey, type StuckOperation } from "@diversify/shared";
import { listBridgeOps } from "../db/bridge-store.ts";
import type { ExecutionRow, Store } from "../db/store.ts";
import { isPotFunded, potAmount, unbackedAmount, unsettledBuys } from "./settlement.ts";
import { waitsForReserve } from "./coin-owed.ts";
import { undeliveredBuys } from "./undelivered.ts";
import { scanGapId, scanGaps } from "./scan-gaps.ts";
import { UNRESOLVED_WITHDRAWAL } from "./withdrawals.ts";

/**
 * Operations that are in one state for longer than is normal for it: what they are, the money they claim, and the one thing the owner
 * can do. Reads only; engine/books.ts first settles what the chain can prove, so what is listed here is what the engine can't.
 */

const MIN = 60_000;
/** How long each state may last before it is worth the owner's attention. */
export const NORMAL_AGE_MS = {
  /** A sent transaction lands, or its blockhash or nonce is gone, within a few minutes. */
  sent: 30 * MIN,
  /** A signed one is sent at once, unless a switch or the vault holds it. */
  signed: 30 * MIN,
  /** Nothing is bought or sent while the vault is locked: told early (five buys waited 10 h on 2026-12-19). */
  vault: 15 * MIN,
  gas: 30 * MIN,
  /** Bought coin the gas reserve needs for now. */
  reserve: 7 * 24 * 60 * MIN,
  /** Retries of an outside service end by themselves within the executor's own window (6 h). */
  waiting: 7 * 60 * MIN,
  /** The engine looks for a proof first (engine/books.ts). */
  unknown: 15 * MIN,
  /** A lane transfer takes minutes, a standard CCTP transfer up to about 20. */
  bridge: 2 * 60 * MIN,
  scan: 60 * MIN,
} as const;

export interface ScanHealth {
  chain: ChainKey;
  /** The one wallet it is about, when the others of the chain are read. */
  walletId?: string;
  /** Unix ms of the last scan without an error, or of the start of this process. */
  lastOkAt: number;
  error: string | null;
  /** It stands still on purpose, until a transfer between chains is over (monitor.ts). */
  waits?: Waits;
}

/** The transfer it waits for: a lane's, which the owner can mark as lost, or one the owner started, which can't be. */
export type Waits = "lane" | "own";

export interface StuckOptions {
  vaultUnlocked: boolean;
  /** Since when the vault is locked, and the chains whose buys it therefore holds back; absent: pots are not looked at. */
  held?: { since: number; on: (chain: ChainKey) => boolean };
  scans?: readonly ScanHealth[];
}

export function stuckOperations(store: Store, now: number, opts: StuckOptions): StuckOperation[] {
  const out: StuckOperation[] = [];
  const names = new Map(store.listStrategies().map((s) => [s.id, s.name]));
  const coin = (chain: ChainKey, asset: string) => {
    if (asset === NATIVE) return { symbol: CHAINS[chain].nativeSymbol, decimals: CHAINS[chain].nativeDecimals };
    const t = store.getToken(chain, asset);
    return { symbol: t?.symbol ?? null, decimals: t?.decimals ?? null };
  };
  const push = (e: ExecutionRow, reason: StuckOperation["reason"], action: StuckOperation["action"], since: number) =>
    out.push({
      id: e.id,
      kind: e.kind === "withdraw" ? "withdrawal" : e.kind === "forward" ? "transfer" : "buy",
      reason,
      action,
      strategyId: e.strategyId,
      strategyName: e.strategyId ? (names.get(e.strategyId) ?? null) : null,
      walletId: e.walletId,
      chain: e.chain,
      asset: e.assetIn,
      ...coin(e.chain, e.assetIn),
      amount: (isPotFunded(e) ? potAmount(e) - unbackedAmount(e) : BigInt(e.amountIn)).toString(),
      since: new Date(since).toISOString(),
      txHash: e.txHash,
      detail: e.error,
    });

  for (const e of store.executionsByStatus(["pending", "quoted", "simulated", "signed", "submitted"])) {
    if (e.params.simulated === true) continue;
    const due = Math.max(Date.parse(e.createdAt), e.notBefore ? Date.parse(e.notBefore) : 0);
    if (e.status === "signed" || e.status === "submitted") {
      const tx = e.txs.find((t) => t.state === "signed" || t.state === "submitted");
      const since = tx?.sentAt ?? tx?.signedAt ?? due;
      const parked = tx?.state === "signed" && tx.sentAt === undefined;
      if (now - since <= (parked ? NORMAL_AGE_MS.signed : NORMAL_AGE_MS.sent)) continue;
      if (parked) push(e, "not_sent", opts.vaultUnlocked ? "open" : "unlock_vault", since);
      else push(e, "unconfirmed", "check_rpc", since);
      continue;
    }
    if (waitsForReserve(e)) {
      // It goes with the next purchase, or once coin arrives: worth a word only when neither came for long.
      if (now - due > NORMAL_AGE_MS.reserve) push(e, "needs_gas", "add_gas", due);
      continue;
    }
    const waitingFor = e.params.waitingFor;
    if (waitingFor === "vault" && !opts.vaultUnlocked) {
      if (now - due > NORMAL_AGE_MS.vault) push(e, "vault_locked", "unlock_vault", due);
    } else if (waitingFor === "gas") {
      if (now - due > NORMAL_AGE_MS.gas) push(e, "needs_gas", "add_gas", due);
    } else if (now - due > NORMAL_AGE_MS.waiting && e.nextAttemptAt - now < 60 * MIN) {
      // One with its next try set further ahead waits on purpose (a stock for its session).
      push(e, "waiting", "open", due);
    }
  }

  // Behind a locked vault nothing is planned (scheduler.ts), so no buy above says that the money of a pot waits for it.
  const { held } = opts;
  if (held && !opts.vaultUnlocked) {
    const pots = new Map<string, StuckOperation>();
    for (const s of store.listStrategies().filter((x) => x.enabled)) {
      for (const c of store.openCredits(s.id)) {
        const chain = store.getWallet(c.walletId)?.chain;
        if (!chain || !held.on(chain) || c.simulated || c.reservedForLane === CASH) continue;
        const id = `${s.id}:${c.walletId}:${c.asset}`;
        const since = Math.max(held.since, Date.parse(c.createdAt));
        const pot = pots.get(id);
        if (pot) pot.amount = (BigInt(pot.amount!) + BigInt(c.amount)).toString();
        else if (now - since > NORMAL_AGE_MS.vault)
          // Oldest first (openCredits): what came later waits with it.
          pots.set(id, {
            id,
            kind: "pot",
            reason: "vault_locked",
            action: "unlock_vault",
            strategyId: s.id,
            strategyName: s.name,
            walletId: c.walletId,
            chain,
            asset: c.asset,
            ...coin(chain, c.asset),
            amount: c.amount,
            since: new Date(since).toISOString(),
            txHash: null,
            detail: null,
          });
      }
    }
    out.push(...pots.values());
  }

  for (const e of unsettledBuys(store)) {
    const since = lastSentAt(e);
    if (now - since > NORMAL_AGE_MS.unknown) push(e, "outcome_unknown", "return_to_pot", since);
  }
  const withdrawals = store.db.prepare(`SELECT e.id FROM executions e WHERE ${UNRESOLVED_WITHDRAWAL}`).all() as { id: string }[];
  for (const { id } of withdrawals) {
    const e = store.getExecution(id)!; // read in the same synchronous call
    const since = lastSentAt(e);
    if (now - since > NORMAL_AGE_MS.unknown) push(e, "outcome_unknown", "settle_withdrawal", since);
  }

  // Bought and never sent on: only the owner knows whether the tokens were moved by hand (undelivered.ts).
  for (const buy of undeliveredBuys(store)) {
    if (buy.params.simulated === true) continue;
    out.push({
      id: buy.id,
      kind: "transfer",
      reason: "not_delivered",
      action: "dismiss",
      strategyId: buy.strategyId,
      strategyName: buy.strategyId ? (names.get(buy.strategyId) ?? null) : null,
      walletId: buy.walletId,
      chain: buy.chain,
      asset: buy.assetOut,
      ...coin(buy.chain, buy.assetOut!),
      amount: buy.actualOut,
      since: buy.updatedAt,
      txHash: buy.txHash,
      detail: null,
    });
  }

  const open = ["APPROVED", "SOURCE_SUBMITTED", "SOURCE_CONFIRMED", "BRIDGE_PENDING", "DESTINATION_RECEIVED", "DESTINATION_EXECUTION"] as const;
  for (const op of listBridgeOps(store, { states: [...open, "REQUOTE_REQUIRED", "RECOVERY_REQUIRED"], limit: 1_000 })) {
    if (op.mode !== "live") continue;
    const waits = op.state === "RECOVERY_REQUIRED" || op.state === "REQUOTE_REQUIRED";
    const since = Date.parse(op.approvedAt ?? op.createdAt);
    // One sent and not mined holds its wallet: told as soon as a buy's would be, with what to do (bridge.ts, waitForTx).
    const unmined = [...op.sourceTxs, ...op.destTxs].some((t) => t.state === "submitted" && now - (t.sentAt ?? now) > NORMAL_AGE_MS.sent);
    if (!waits && !unmined && now - since <= NORMAL_AGE_MS.bridge) continue;
    out.push({
      id: op.id,
      kind: "bridge",
      reason: waits ? "transfer_needs_owner" : "transfer_slow",
      action: "open_transfer",
      strategyId: op.strategyId,
      strategyName: op.strategyId ? (names.get(op.strategyId) ?? null) : null,
      walletId: op.sourceWalletId,
      chain: op.sourceChain,
      asset: op.sourceAsset,
      ...coin(op.sourceChain, op.sourceAsset),
      amount: op.amount,
      since: new Date(since).toISOString(),
      txHash: op.sourceTxHash,
      detail: op.error ?? op.note,
    });
  }

  for (const s of opts.scans ?? []) {
    // One that waits for a transfer is no passing trouble of a node, and its money can't be used meanwhile: listed at once.
    if (!s.error || (!s.waits && now - s.lastOkAt <= NORMAL_AGE_MS.scan)) continue;
    out.push({
      id: s.walletId ?? s.chain,
      kind: "scan",
      reason: s.waits === "own" ? "scan_waits_own_transfer" : s.waits ? "scan_waits_transfer" : "scan_failing",
      action: s.waits ? "open_transfer" : "check_rpc",
      strategyId: null,
      strategyName: null,
      walletId: s.walletId ?? null,
      chain: s.chain,
      asset: null,
      symbol: null,
      decimals: null,
      amount: null,
      since: new Date(s.lastOkAt).toISOString(),
      txHash: null,
      detail: s.error,
    });
  }

  // Money no record explains, a row per coin: each is used or dismissed by itself. Without an amount where that can't be told.
  for (const g of scanGaps(store)) {
    const w = store.getWallet(g.walletId);
    if (!w) continue;
    for (const a of [...g.above, ...g.unclear.map((asset) => ({ asset, amount: null }))]) {
      out.push({
        id: scanGapId(g, a.asset),
        kind: "scan",
        reason: g.kind === "left" ? "deposits_left" : "deposits_unchecked",
        action: "dismiss",
        strategyId: null,
        strategyName: null,
        walletId: w.id,
        chain: w.chain,
        asset: a.asset,
        ...(a.asset ? coin(w.chain, a.asset) : { symbol: null, decimals: null }),
        amount: a.amount,
        since: new Date(g.at).toISOString(),
        txHash: null,
        detail: g.kind === "left" ? null : `${g.from}-${g.to}`,
      });
    }
  }
  return out;
}

/** When its last transaction was sent; for older rows, when it was planned (never later than the send). */
export function lastSentAt(e: ExecutionRow): number {
  return Math.max(Date.parse(e.createdAt), ...e.txs.map((t) => t.sentAt ?? 0));
}
