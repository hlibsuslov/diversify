import {
  CHAINS,
  explorerUrl,
  NATIVE,
  type SendGroup,
  type SendGroupAsset,
  type SendGroupState,
  type SendGroupTransaction,
  type SendItemState,
  type SendRefusalCode,
} from "@diversify/shared";
import { type ExecutionRow, publicExecution, type Store } from "../db/store.ts";
import { movesMoney, spendState } from "./settlement.ts";
import { committedOf, feeReserveOfRow, withdrawalRetryRefusal } from "./withdrawals.ts";

/** What the group was asked for, stored with its first withdrawal: a repeated request is told from another one, and the refused are named. */
export interface AskedGroup {
  asked: { asset: string; amount: string }[];
  refused: { asset: string; amount: string; code: SendRefusalCode; message: string }[];
}

export function askedGroupOf(rows: readonly ExecutionRow[]): AskedGroup | null {
  const group = rows.find((e) => e.params.sendGroup !== undefined)?.params.sendGroup as AskedGroup | undefined; // written by noteOnSend alone
  return group ?? null;
}

/** `sendGroup`: on the first of them. `sendMax`: all that was free of the coin was asked for, this much then (maxOfCoin in executor.ts). */
export function noteOnSend(store: Store, executionId: string, note: { sendGroup: AskedGroup } | { sendMax: string }): void {
  store.db.prepare("UPDATE executions SET params = json_patch(params, ?) WHERE id = ?").run(JSON.stringify(note), executionId);
}

/** The withdrawals sent under one group id, in the order they were queued. */
export function groupRows(store: Store, groupId: string): ExecutionRow[] {
  const rows = store.db
    .prepare("SELECT id FROM executions WHERE kind = 'withdraw' AND json_extract(params, '$.groupId') = ? ORDER BY created_at, rowid")
    .all(groupId) as { id: string }[];
  return rows.flatMap(({ id }) => store.getExecution(id) ?? []);
}

/** What the other assets of its send left of that, once they are over: negative when a failed transaction cost more. */
export function feesLeft(store: Store, e: ExecutionRow): bigint {
  const others = groupRows(store, String(e.params.groupId)).filter((o) => o.id !== e.id && o.walletId === e.walletId);
  return others.reduce((sum, o) => sum + feeReserveOfRow(o) - BigInt(o.feeNative ?? "0"), 0n);
}

/** The coin row of the send `e` belongs to, while it waits to take all that is left: what it stands for gives way to the fees of the others. */
export function elasticCoin(store: Store, e: ExecutionRow): bigint {
  if (typeof e.params.groupId !== "string") return 0n;
  const coin = groupRows(store, e.params.groupId).find((o) => o.walletId === e.walletId && typeof o.params.sendMax === "string" && o.status === "pending");
  return coin && !committedOf(coin) ? BigInt(coin.amountIn) : 0n;
}

function stateOf(e: ExecutionRow): SendItemState {
  switch (e.status) {
    case "pending":
    case "held":
      return "waiting";
    case "quoted":
    case "simulated":
      return "preparing";
    case "signed":
    case "submitted":
      return e.txs.at(-1)?.sentAt === undefined && e.status === "signed" ? "preparing" : "sent";
    case "confirmed":
      return "confirmed";
    case "failed":
    case "skipped":
    case "cancelled":
      return spendState(e).kind === "uncertain" ? "unknown" : "failed";
  }
}

const TX_STATE = { signed: "sent", submitted: "sent", confirmed: "confirmed", failed: "failed", expired: "unknown" } as const;

/** Every transaction that may be, or was, on the chain, oldest first; several assets may share one. */
function transactionsOf(rows: readonly ExecutionRow[]): SendGroupTransaction[] {
  const out = new Map<string, SendGroupTransaction & { at: number }>();
  for (const e of rows)
    for (const t of e.txs) {
      if (t.sentAt === undefined || (t.state === "expired" && t.neverLanded)) continue;
      const known = out.get(t.signed.hash);
      if (known) known.assets.push(e.assetIn);
      else {
        const { hash } = t.signed;
        const sentAt = new Date(t.sentAt).toISOString();
        out.set(hash, { hash, explorerUrl: explorerUrl(e.chain, "tx", hash), state: TX_STATE[t.state], assets: [e.assetIn], sentAt, at: t.sentAt });
      }
    }
  return [...out.values()].sort((a, b) => a.at - b.at).map(({ at: _at, ...t }) => t);
}

/** A send as a whole, from what is stored of each of its withdrawals: the same after a restart. Null: nothing was sent under this id. */
export function sendGroupView(store: Store, groupId: string): SendGroup | null {
  const rows = groupRows(store, groupId);
  const [first] = rows;
  if (!first) return null;
  const { chain } = first;
  const named = (asset: string) => {
    if (asset === NATIVE) return { asset, symbol: CHAINS[chain].nativeSymbol, decimals: CHAINS[chain].nativeDecimals };
    const t = store.getToken(chain, asset);
    return { asset, symbol: t?.symbol ?? `${asset.slice(0, 6)}…`, decimals: t?.decimals ?? 0 };
  };
  const sent = rows.map((e): SendGroupAsset => {
    const state = stateOf(e);
    const landed = e.txs.findLast((t) => t.state === "confirmed" && movesMoney(e, t));
    const hash = state === "waiting" || state === "preparing" ? null : e.txHash;
    return {
      ...named(e.assetIn),
      amount: e.amountIn,
      received: (state === "confirmed" && landed?.amountOut) || null,
      state,
      hash,
      explorerUrl: hash && explorerUrl(chain, "tx", hash),
      error: publicExecution(e).error,
      refusal: null,
      executionId: e.id,
      canRetry: state === "failed" && e.status !== "cancelled" && withdrawalRetryRefusal(e) === null,
    };
  });
  const group = askedGroupOf(rows);
  const refused = (group?.refused ?? []).map(
    (r): SendGroupAsset => ({
      ...named(r.asset),
      amount: r.amount,
      received: null,
      state: "refused",
      hash: null,
      explorerUrl: null,
      error: r.message,
      refusal: r.code,
      executionId: null,
      canRetry: false,
    }),
  );
  const order = new Map(group?.asked.map((a, i) => [a.asset, i]));
  const items = [...sent, ...refused].sort((a, b) => (order.get(a.asset) ?? 0) - (order.get(b.asset) ?? 0));
  const count = (s: SendItemState) => items.filter((i) => i.state === s).length;
  const counts = {
    total: items.length,
    waiting: count("waiting"),
    preparing: count("preparing"),
    sent: count("sent"),
    confirmed: count("confirmed"),
    failed: count("failed"),
    unknown: count("unknown"),
    refused: count("refused"),
  };
  const open = counts.waiting + counts.preparing + counts.sent > 0;
  const over: SendGroupState = counts.confirmed === counts.total ? "done" : counts.confirmed > 0 ? "partial" : "failed";
  const usd = rows.flatMap((e) => (e.feeNative === null ? [] : [e.feeUsd]));
  return {
    groupId,
    walletId: first.walletId,
    chain,
    to: first.toAddress ?? "",
    // A withdrawal confirmed on paper stays on paper; one confirmed live is shown as it was asked for.
    mode: first.params.runMode === "paper" ? "paper" : "live",
    state: open ? "sending" : over,
    counts,
    items,
    transactions: transactionsOf(rows),
    feePaid: rows.reduce((sum, e) => sum + BigInt(e.feeNative ?? "0"), 0n).toString(),
    feePaidUsd: usd.some((v) => v === null) ? null : usd.reduce<number>((sum, v) => sum + (v ?? 0), 0),
    startedAt: first.createdAt,
    finishedAt: open ? null : rows.reduce((last, e) => (e.updatedAt > last ? e.updatedAt : last), first.updatedAt),
  };
}
