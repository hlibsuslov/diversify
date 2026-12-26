import { CHAINS } from "@diversify/shared";
import { changedSince, eraseStrategy, eraseWallet } from "../db/erase-store.ts";
import type { Store, StrategyRow, WalletRow } from "../db/store.ts";
import { HttpError } from "../lib/http-error.ts";
import { unsettledOf } from "./lifecycle.ts";
import { reconcileStrategy } from "./reconcile.ts";
import { dropScanGaps } from "./scan-gaps.ts";
import { isPrimary, isRecipient, openOn, sendersTo } from "./wallet-pool.ts";

/**
 * Removing what is no longer in use (ADR 0029). A removed wallet or strategy leaves every list and everything that works, and its history
 * stays for the statistics; with `history.onRemove` = "erase" its history goes too. Refused while a strategy uses it or anything of it has not ended.
 */

/** The longest any limit looks back: keys' buys and sends count 24 hours, the caps a UTC day (engine/key-buys.ts, Store.spentTodayUsd). */
const LIMITS_LOOK_BACK_MS = 86_400_000;

const refused = (code: string, message: string, next: string, strategies: StrategyRow[] = []) =>
  new HttpError(409, code, message, next, strategies.length ? { strategies: strategies.map(({ id, name }) => ({ id, name })) } : undefined);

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
  const running = store.strategiesOnWallet(w.id).filter((s) => s.lifecycle !== "archived");
  if (running.length) throw refused("wallet_used", `This wallet is used by: ${names(running)}`, "Close the strategy first; its history is kept.", running);
  const open = openOn(store, w.id);
  if (open === "pot")
    throw refused(
      "wallet_has_pot",
      "Money on this wallet still belongs to a strategy's pot",
      "Let the strategy spend it, or close the strategy and release its pot.",
    );
  if (open === "unproven")
    throw refused(
      "wallet_unsettled",
      "A trade or transfer of this wallet was given up without proof that it never landed",
      "Retry it in Activity: the chain is asked again. One listed in Books can be settled there.",
    );
  if (open)
    throw refused(
      "wallet_unsettled",
      "Something on this wallet has not ended yet: a trade, a transfer or a deposit",
      "See what waits in Activity, then try again.",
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
  if (isRecipient(store, w))
    throw refused("wallet_expects_money", "A transfer to this wallet has not landed yet", "Wait until it lands. If it failed, retry it in Activity.");
}

export function removeWallet(store: Store, w: WalletRow): { erased: boolean } {
  return store.transaction(() => {
    assertWalletUnused(store, w);
    const erased = erases(store);
    if (erased) assertLimitsDone(store, { walletId: w.id });
    store.removeWallet(w.id);
    dropScanGaps(store, w.id);
    if (erased) eraseWallet(store, w.id);
    return { erased };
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
    if (unsettledOf(store, s.id) || books?.uncertain.length || books?.orphans.length)
      throw refused("strategy_unsettled", "A trade or transfer of this strategy has not been settled yet", "See what waits in Activity, then try again.");
    const erased = erases(store);
    if (erased) assertLimitsDone(store, { strategyId: s.id });
    store.removeStrategy(s.id);
    if (erased) eraseStrategy(store, s.id);
    return { erased };
  });
}
