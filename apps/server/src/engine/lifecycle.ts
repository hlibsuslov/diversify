import { CHAINS, ClosePotAction, NATIVE, type ChainKey, type StrategyClosePreview, type StrategyLifecycle } from "@diversify/shared";
import type { ExecutionStatus } from "@diversify/shared";
import type { Store, StrategyRow } from "../db/store.ts";
import { transitionBridgeOp } from "../db/bridge-store.ts";
import { settleUnspent } from "./settlement.ts";
import { UNRESOLVED_WITHDRAWAL } from "./withdrawals.ts";

/**
 * Closing a strategy, without losing a cent or a line of history:
 *  1. it is switched off for good (no new deposits are credited to it, nothing new is planned);
 *  2. its buys not signed yet are cancelled, their money back in its pot (the same settlement a manual cancel does);
 *  3. one-time runs prepared or confirmed for it are superseded;
 *  4. its pot goes where the owner chose: released (it stays in the wallet, set aside for no strategy) or transferred to another
 *     open strategy on the same wallet. Nothing moves on chain: the money is already in that wallet. No address is ever paid.
 *  5. buys already signed or sent settle on chain; what they give back follows the same choice, and once none is left the
 *     strategy is archived. Bought tokens are never sold.
 *  Lane transfers (money moving between a strategy's own chains) are legs too: one that has signed nothing is cancelled with the
 *     unsigned buys (its credits go back and are released with the pot); one that is on its way, or waits for the owner, is
 *     settled first, and what it pays is released like the rest.
 * Credits, batches and executions stay; a closed strategy reads like any other in reconciliation and activity.
 */

/** Signed, sent, or simulated before signing: past the point a cancel could stop it. */
const UNSETTLED: ExecutionStatus[] = ["simulated", "signed", "submitted"];
/** Not signed yet: cancelling gives the money back. */
const CANCELLABLE: ExecutionStatus[] = ["pending", "held", "quoted"];

export const isClosed = (s: Pick<StrategyRow, "lifecycle">) => s.lifecycle === "closing" || s.lifecycle === "settlement_pending" || s.lifecycle === "archived";

interface LegRow {
  id: string;
  asset_in: string;
  status: string;
  tx_hash: string | null;
}

/** Lane transfers of the strategy that have not ended: money is on its way (or the owner has to say where it is). */
/** Withdrawals not settled yet that took this strategy's credits (ADR 0006): if nothing is sent, the money comes back to its pot. */
function openWithdrawals(store: Store, strategyId: string): number {
  return Number(
    (
      store.db
        .prepare(
          `SELECT COUNT(*) n FROM credits c JOIN executions e ON c.batch_id = 'withdraw:' || e.id WHERE c.strategy_id = ? AND (e.status IN ('pending', 'quoted', 'simulated', 'signed', 'submitted', 'held') OR (${UNRESOLVED_WITHDRAWAL}))`,
        )
        .get(strategyId) as { n: number }
    ).n,
  );
}

function openLaneOps(store: Store, strategyId: string): number {
  return Number(
    (
      store.db
        .prepare("SELECT COUNT(*) n FROM bridge_ops WHERE kind = 'lane' AND strategy_id = ? AND state NOT IN ('SETTLED', 'DELIVERED', 'FAILED')")
        .get(strategyId) as { n: number }
    ).n,
  );
}

/** A lane transfer that was proposed or approved and has signed nothing is stopped; its credits return to the pot in the same write. */
function cancelUnsignedLaneOps(store: Store, strategyId: string): void {
  const ids = store.db
    .prepare("SELECT id FROM bridge_ops WHERE kind = 'lane' AND strategy_id = ? AND state IN ('PLANNED', 'APPROVED') AND source_txs = '[]'")
    .all(strategyId) as { id: string }[];
  for (const { id } of ids)
    transitionBridgeOp(store, id, ["PLANNED", "APPROVED"], { state: "FAILED", error: "Cancelled: the strategy was closed; nothing was sent", note: null });
}

function legs(store: Store, strategyId: string, statuses: ExecutionStatus[], potOnly: boolean): LegRow[] {
  const marks = statuses.map(() => "?").join(", ");
  const kinds = potOnly ? "AND kind IN ('auto_buy', 'gas_topup') AND parent_id IS NULL" : "";
  return store.db
    .prepare(`SELECT id, asset_in, status, tx_hash FROM executions WHERE strategy_id = ? AND status IN (${marks}) ${kinds} ORDER BY created_at`)
    .all(strategyId, ...statuses) as unknown as LegRow[];
}

/** The lifecycle as shown: draft vs paused needs the history, closing vs settlement_pending the buys still settling. */
export function lifecycleOf(store: Store, s: StrategyRow): StrategyLifecycle {
  if (s.lifecycle === "closing")
    return legs(store, s.id, UNSETTLED, false).length || openLaneOps(store, s.id) || openWithdrawals(store, s.id) ? "settlement_pending" : "closing";
  if (s.lifecycle === "paused" && !store.strategyHasHistory(s.id)) return "draft";
  return s.lifecycle;
}

function openRuns(store: Store, strategyId: string): number {
  return Number(
    (store.db.prepare("SELECT COUNT(*) n FROM runs WHERE strategy_id = ? AND status IN ('planned', 'confirmed')").get(strategyId) as { n: number }).n,
  );
}

function transferTargets(store: Store, s: StrategyRow): StrategyRow[] {
  // A pot spread over several wallets can't be handed to one strategy of one wallet.
  if (store.lanesOf(s).length > 0) return [];
  return store.listStrategies().filter((t) => t.id !== s.id && t.walletId === s.walletId && !isClosed(t));
}

export function closePreview(store: Store, s: StrategyRow): StrategyClosePreview {
  const blockers: StrategyClosePreview["blockers"] = [];
  if (isClosed(s))
    blockers.push({ code: "already_closed", message: "This strategy is already closed", nextAction: "Nothing to do; its history stays readable." });
  // Each asset is on the chain of the wallet its credit is on (a strategy with lanes has a pot on each).
  const chainOf = new Map<string, ChainKey>();
  const symbol = (asset: string) => {
    const chain = chainOf.get(asset) ?? s.chain;
    return asset === NATIVE ? CHAINS[chain].nativeSymbol : (store.getToken(chain, asset)?.symbol ?? null);
  };
  const pot = new Map<string, { asset: string; amount: bigint; simulated: boolean }>();
  for (const c of store.openCredits(s.id)) {
    chainOf.set(c.asset, store.getWallet(c.walletId)?.chain ?? s.chain);
    const k = `${c.asset}|${c.simulated}`;
    const cur = pot.get(k) ?? { asset: c.asset, amount: 0n, simulated: c.simulated };
    cur.amount += BigInt(c.amount);
    pot.set(k, cur);
  }
  return {
    strategyId: s.id,
    name: s.name,
    lifecycle: lifecycleOf(store, s),
    closable: blockers.length === 0,
    blockers,
    pot: [...pot.values()].map((p) => ({ asset: p.asset, symbol: symbol(p.asset), amount: p.amount.toString(), simulated: p.simulated })),
    cancellable: legs(store, s.id, CANCELLABLE, true).map((l) => ({ executionId: l.id, asset: l.asset_in, status: l.status })),
    unsettled: legs(store, s.id, UNSETTLED, false).map((l) => ({ executionId: l.id, asset: l.asset_in, status: l.status, txHash: l.tx_hash })),
    transferTargets: transferTargets(store, s).map((t) => ({ strategyId: t.id, name: t.name })),
    openRuns: openRuns(store, s.id),
    note: "Tokens already bought stay in the wallet: closing sells nothing and sends nothing anywhere.",
  };
}

export class CloseError extends Error {
  readonly code: string;
  readonly nextAction: string;
  constructor(code: string, message: string, nextAction: string) {
    super(message);
    this.code = code;
    this.nextAction = nextAction;
  }
}

/** Applies the owner's pot choice to whatever is open in the pot now. Returns the number of credits moved. */
function movePot(store: Store, s: StrategyRow, plan: ClosePotAction, released?: Map<string, bigint>): number {
  const open = store.openCredits(s.id);
  if (!open.length) return 0;
  // What leaves the pot here (real money), per asset: what a return or send then moves off the wallet, and nothing more.
  if (released && plan.action !== "transfer") for (const c of open) if (!c.simulated) released.set(c.asset, (released.get(c.asset) ?? 0n) + BigInt(c.amount));
  // Released in the books (return and send too: the withdrawals then move it off the wallet; a final investment's left-over too).
  if (plan.action !== "transfer")
    return store.consumeCredits(
      open.map((c) => c.id),
      `released:${s.id}`,
    );
  const target = store.getStrategy(plan.strategyId);
  // The target closed after this one did: the money is released instead of left in a pot no strategy spends.
  if (!target || isClosed(target) || target.walletId !== s.walletId)
    return store.consumeCredits(
      open.map((c) => c.id),
      `released:${s.id}`,
    );
  let moved = 0;
  for (const c of open) {
    if (store.consumeCredits([c.id], `transfer:${target.id}`) !== 1) continue;
    store.addCredit({
      strategyId: target.id,
      walletId: s.walletId,
      depositId: null,
      asset: c.asset,
      amount: c.amount,
      note: `transferred from strategy '${s.name}'`,
      simulated: c.simulated,
      sourceStrategyId: s.id,
    });
    moved++;
  }
  return moved;
}

export interface CloseResult {
  /** Real money released from the pot by this close, per asset (its unsigned buys' refunds included). */
  released: Map<string, bigint>;
  cancelled: number;
  moved: number;
  supersededRuns: number;
  lifecycle: StrategyLifecycle;
}

/**
 * A strategy with lanes has its money on a wallet per chain (owed money included). Releasing leaves each where it is; sending,
 * converting, transferring or a last batch would each have to be worked out per wallet and chain, and no money moves between chains
 * in this phase. Checked before anything is done, a last batch included.
 */
export function assertLaneClose(store: Store, s: StrategyRow, plan: ClosePotAction): void {
  if (plan.action !== "release" && store.lanesOf(s).length > 0)
    throw new CloseError(
      "lanes_release_only",
      "A strategy with a basket on several chains has a wallet on each chain: its pot can only be released, and stays on those wallets",
      "Close it with the pot action release, then withdraw from each wallet.",
    );
}

export function closeStrategy(store: Store, seen: StrategyRow, plan: ClosePotAction, opts: { keepUnsigned?: boolean } = {}): CloseResult {
  // Read again: the caller may have waited for fees or a last batch since it read the strategy.
  const s = store.getStrategy(seen.id);
  if (!s || isClosed(s)) throw new CloseError("already_closed", "This strategy is already closed", "Nothing to do; its history stays readable.");
  if (s.walletId !== seen.walletId) throw new CloseError("strategy_changed", "The strategy moved to another wallet; nothing was closed", "Close it again.");
  assertLaneClose(store, s, plan);
  if (plan.action === "transfer") {
    const target = store.getStrategy(plan.strategyId);
    if (!target || target.id === s.id || target.walletId !== s.walletId || isClosed(target)) {
      throw new CloseError(
        "bad_transfer_target",
        "The pot can only go to another open strategy on the same wallet",
        "Pick one of transferTargets from the close preview, or release the pot.",
      );
    }
  }
  return store.transaction(() => {
    store.setStrategyLifecycle(s.id, "closing", plan);
    let cancelled = 0;
    // A final investment's own buys were just planned: they are what the owner asked for, not left-overs to cancel.
    for (const l of opts.keepUnsigned ? [] : legs(store, s.id, CANCELLABLE, true)) {
      const moved = store.transitionExecution(l.id, CANCELLABLE, { status: "cancelled", error: "Cancelled: the strategy was closed", nextAttemptAt: 0 });
      if (moved) {
        settleUnspent(store, moved, "cancelled: the strategy was closed");
        cancelled++;
      }
    }
    const supersededRuns = Number(
      store.db
        .prepare(
          "UPDATE runs SET status = 'superseded', error = 'The strategy was closed', updated_at = ? WHERE strategy_id = ? AND status IN ('planned', 'confirmed')",
        )
        .run(new Date().toISOString(), s.id).changes,
    );
    cancelUnsignedLaneOps(store, s.id);
    const released = new Map<string, bigint>();
    const moved = movePot(store, s, plan, released);
    const lifecycle = finishIfSettled(store, s.id);
    return { released, cancelled, moved, supersededRuns, lifecycle };
  });
}

/** For a closing strategy: moves what settled buys gave back, and archives it once nothing is left to settle. */
function finishIfSettled(store: Store, id: string): StrategyLifecycle {
  const s = store.getStrategy(id);
  if (!s || s.lifecycle !== "closing") return s ? lifecycleOf(store, s) : "archived";
  const plan = ClosePotAction.safeParse(store.closePlanOf(id));
  movePot(store, s, plan.success ? plan.data : { action: "release" });
  if (unsettledOf(store, id)) return "settlement_pending";
  store.setStrategyLifecycle(id, "archived");
  return "archived";
}

/**
 * Money given back to a strategy that was archived already (a swap proven never to have landed, a repair): nothing spends that pot any
 * more, so it goes where the owner chose when closing. Call it in the transaction that returned the money.
 */
export function releaseClosedPot(store: Store, strategyId: string): void {
  const s = store.getStrategy(strategyId);
  if (s?.lifecycle !== "archived") return;
  const plan = ClosePotAction.safeParse(store.closePlanOf(strategyId));
  movePot(store, s, plan.success ? plan.data : { action: "release" });
}

/** Run on every scheduler tick: closing strategies whose buys have settled are finished. */
export function finishClosing(store: Store): string[] {
  const archived: string[] = [];
  for (const s of store.listStrategies()) {
    if (s.lifecycle !== "closing") continue;
    if (store.transaction(() => finishIfSettled(store, s.id)) === "archived") archived.push(s.name);
  }
  return archived;
}

/** Whether a buy, delivery, withdrawal or lane transfer of the strategy has not ended. */
export const unsettledOf = (store: Store, id: string): boolean =>
  legs(store, id, [...UNSETTLED, ...CANCELLABLE], false).length > 0 || openLaneOps(store, id) > 0 || openWithdrawals(store, id) > 0;

/** Archives a strategy that is off and holds nothing: no pot, nothing in flight. */
export function archiveStrategy(store: Store, s: StrategyRow): void {
  if (s.lifecycle === "archived") return;
  if (s.lifecycle === "active")
    throw new CloseError("strategy_active", "Turn the strategy off (or close it) before archiving", "Close it with close_strategy.");
  if (store.openCredits(s.id).length) {
    throw new CloseError("pot_not_empty", "The strategy still has money in its pot", "Close it with close_strategy: release the pot or transfer it.");
  }
  if (legs(store, s.id, [...UNSETTLED, ...CANCELLABLE], false).length) {
    throw new CloseError("unsettled_buys", "Buys of this strategy are still in flight", "Close it with close_strategy; it is archived once they settle.");
  }
  if (openWithdrawals(store, s.id)) {
    throw new CloseError(
      "unsettled_withdrawal",
      "A withdrawal that took this strategy's money is still under way",
      "Close it with close_strategy; it is archived once the withdrawal has settled.",
    );
  }
  if (openLaneOps(store, s.id)) {
    throw new CloseError(
      "unsettled_transfers",
      "A transfer between this strategy's chains is still under way",
      "Close it with close_strategy; it is archived once the transfer has landed.",
    );
  }
  store.setStrategyLifecycle(s.id, "archived");
}
