import { CHAINS, explorerUrl, type ChainKey } from "@diversify/shared";
import { changedSince, eraseStrategy, eraseWallet } from "../db/erase-store.ts";
import type { ExecutionRow, Store, StrategyRow, WalletRow } from "../db/store.ts";
import { HttpError } from "../lib/http-error.ts";
import { unsettledOf } from "./lifecycle.ts";
import { reconcileStrategy } from "./reconcile.ts";
import { dropScanGaps } from "./scan-gaps.ts";
import { ownerChecked, unknownTxs, unsettledBuys } from "./settlement.ts";
import { incoming, isPrimary, openOn, sendersTo, unprovenOn } from "./wallet-pool.ts";
import { isTakeSettled, unresolvedWithdrawals } from "./withdrawals.ts";

/**
 * Removing what is no longer in use (ADR 0029). A removed wallet or strategy leaves every list and everything that works, and its history
 * stays for the statistics; with `history.onRemove` = "erase" its history goes too. Refused while a strategy uses it or anything of it has
 * not ended. Every refusal has a way out, listed in the ADR: a new one needs its own line there.
 */

/** The longest any limit looks back: keys' buys and sends count 24 hours, the caps a UTC day (engine/key-buys.ts, Store.spentTodayUsd). */
const LIMITS_LOOK_BACK_MS = 86_400_000;

const refused = (code: string, message: string, next: string, strategies: StrategyRow[] = []) =>
  new HttpError(409, code, message, next, strategies.length ? { strategies: strategies.map(({ id, name }) => ({ id, name })) } : undefined);

const LET_IT_END = "In Activity, let it finish, answer what waits for you, or cancel what was not sent yet.";

const names = (list: StrategyRow[]) => list.map((s) => s.name).join(", ");

const erases = (store: Store): boolean => store.getSettings().history.onRemove === "erase";

/** A trade erased on the day it was made would give its amount back to the caps of that day. */
function assertLimitsDone(store: Store, what: { walletId: string } | { strategyId: string }): void {
  if (changedSince(store, what, new Date(Date.now() - LIMITS_LOOK_BACK_MS).toISOString()))
    throw refused(
      "counted_in_limits",
      "It traded or moved money in the last 24 hours, and the daily limits count that",
      "Remove it a day after its last trade, or set history to be kept (Settings).",
    );
}

function assertWalletUnused(store: Store, w: WalletRow): void {
  const users = store.strategiesOnWallet(w.id).filter((s) => s.lifecycle !== "archived");
  if (users.length) throw refused("wallet_used", `This wallet is used by: ${names(users)}`, "Close the strategy first; its history is kept.", users);
  const open = openOn(store, w.id);
  if (open === "pot")
    throw refused(
      "wallet_has_pot",
      "Money on this wallet still belongs to a strategy's pot",
      "Let the strategy spend it, or close the strategy and release its pot.",
    );
  if (open) throw refused("wallet_unsettled", "Something on this wallet has not ended yet: a trade, a transfer or a deposit", LET_IT_END);
  // What it was may come back to a pot that is still spent: said in Books, where the credits are settled with it.
  const running = (e: ExecutionRow) => (store.getStrategy(e.strategyId!)?.lifecycle ?? "archived") !== "archived";
  if (unresolvedWithdrawals(store, w.id).length || unsettledBuys(store, w.id).some(running))
    throw refused(
      "wallet_unsettled",
      "A strategy's money went into a transaction that was given up without proof that it never landed",
      "Check it on an explorer and settle it in Books.",
    );
  assertNothingSentTo(store, w);
}

/**
 * What arrives after the key is erased can be moved by nobody. A wallet without a key here has none to erase: its money is as reachable
 * without it, and whoever sends there does so by the address book, which keeps the address.
 */
function assertNothingSentTo(store: Store, w: WalletRow): void {
  if (w.secret === null) return;
  const senders = sendersTo(store, w);
  if (senders.length)
    throw refused("wallet_receives", `These strategies send what they buy to this wallet: ${names(senders)}`, "Give them another destination first.", senders);
  if (isPrimary(store, w))
    throw refused(
      "wallet_is_primary",
      `This is your primary wallet on ${CHAINS[w.chain].name}: closed strategies' money goes back to it`,
      "Choose another primary wallet first.",
    );
  if (incoming(store, w).underWay)
    throw refused(
      "wallet_expects_money",
      "A transfer to this wallet has not landed yet",
      "Wait until it lands, or cancel it in Activity while nothing was sent.",
    );
}

export interface UnprovenTx {
  executionId: string;
  chain: ChainKey;
  hash: string;
}

/**
 * The transactions from this wallet, or to it while its key is here, that were given up without proof that they never landed. The wallet
 * pool goes by the same list for good; here a verdict recorded since (the money returned to its pot, a repair in Books) ends the doubt.
 */
function unprovenTxs(store: Store, w: WalletRow): UnprovenTx[] {
  const own = [...unprovenOn(store, w.id), ...unsettledBuys(store, w.id).map((e) => e.id)];
  const ids = new Set([...own, ...(w.secret === null ? [] : incoming(store, w).unproven)]);
  return [...ids]
    .map((id) => store.getExecution(id)!) // read in the same synchronous call
    .filter((e) => !ownerChecked(e) && !store.hasReturnedCredit(e.id) && !isTakeSettled(store, e))
    .flatMap((e) => unknownTxs(e).map((t) => ({ executionId: e.id, chain: e.chain, hash: t.signed.hash })));
}

/**
 * `checked`: the owner looked at the transactions given up on and says that none can still land. Nobody else can settle them, so their word
 * lifts that refusal, which is asked last, and no other. Returns what it was given for.
 */
export function removeWallet(store: Store, w: WalletRow, checked = false): { erased: boolean; unproven: UnprovenTx[] } {
  return store.transaction(() => {
    assertWalletUnused(store, w);
    const erased = erases(store);
    if (erased) assertLimitsDone(store, { walletId: w.id });
    const unproven = unprovenTxs(store, w);
    if (unproven.length && !checked)
      throw new HttpError(
        409,
        "wallet_unproven",
        "Transactions from or to this wallet were given up, and nothing proves that they never landed",
        "Check each on an explorer. If none can still land, delete the wallet and confirm that you checked them (transactionsChecked).",
        {
          // Transfers sent together share one transaction.
          transactions: [...new Map(unproven.map((t) => [t.hash, t])).values()].map(({ chain, hash }) => ({
            chain,
            hash,
            url: explorerUrl(chain, "tx", hash),
          })),
        },
      );
    // Kept with the wallet's own ones, or its key imported again would bring the doubt back. Another wallet's buy is still its pot's to settle.
    for (const { executionId } of unproven)
      store.db.prepare("UPDATE executions SET params = json_set(params, '$.ownerChecked', json('true')) WHERE id = ? AND wallet_id = ?").run(executionId, w.id);
    store.removeWallet(w.id);
    dropScanGaps(store, w.id);
    if (erased) eraseWallet(store, w.id);
    return { erased, unproven };
  });
}

/** `erased` null: a draft, which no money went through; it leaves nothing. */
export function removeStrategy(store: Store, s: StrategyRow): { erased: boolean | null } {
  return store.transaction(() => {
    if (!store.strategyHasHistory(s.id)) {
      store.deleteStrategy(s.id);
      return { erased: null };
    }
    if (s.lifecycle !== "archived")
      throw refused(
        "not_closed",
        "Money has moved through this strategy: close it before deleting it",
        "Close it (close_strategy): its pot is released or transferred, and it is archived. Then delete it.",
      );
    const books = reconcileStrategy(store, s.id);
    // The owner looked at some when they removed the wallet: nothing of those comes back to the pot.
    const uncertain = books?.uncertain.filter((u) => !ownerChecked(store.getExecution(u.executionId)!));
    if (uncertain?.length || books?.orphans.length)
      throw refused(
        "strategy_unsettled",
        "A trade or transfer of this strategy has not been settled yet",
        "Settle it in Books: say there what the explorer shows.",
      );
    if (unsettledOf(store, s.id)) throw refused("strategy_unsettled", "A trade or transfer of this strategy has not been settled yet", LET_IT_END);
    const erased = erases(store);
    if (erased) assertLimitsDone(store, { strategyId: s.id });
    store.removeStrategy(s.id);
    if (erased) eraseStrategy(store, s.id);
    return { erased };
  });
}
