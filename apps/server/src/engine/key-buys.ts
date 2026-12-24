import { type ChainKey, DEFAULT_KEY_BUYS, type Execution, isBounded, type KeySendLimit, normalizeAsset } from "@diversify/shared";
import type { CreditRow, ExecutionRow, Store } from "../db/store.ts";
import { getKey, hasExpired, keyEnded } from "./key-bounds.ts";
import { isClosed } from "./lifecycle.ts";
import { takesDeposit, walletsOf } from "./planner.ts";

/**
 * What API keys of any scope spend on buying (ADR 0009), apart from what they send. Two things count: free money a key puts into a
 * strategy (funding, a one-time run), recorded by its credit in `key_funding`, and every swap a key starts, recorded on the execution
 * (`params.apiBuy`), as is a send that becomes a strategy's deposit. The same money counts once: what a key's funding already counted is left out of the run that spends it.
 */
export interface KeyBuyer {
  keyId: string;
  /** Paper and live are counted apart. */
  mode: Execution["mode"];
}
export interface KeyBuy extends KeyBuyer {
  /** What it counts toward the limit: the money it spends, network fee left out, USD. */
  usd: number;
}

const WINDOW_MS = 24 * 3_600_000;
/** The kinds of execution that may carry `apiBuy`: the buys, and a send to a strategy's wallet. */
const COUNTED = "('auto_buy', 'manual_buy', 'gas_topup', 'withdraw')";

/** Refused because of the limit; the API answers 409 with its code (api/http.ts). */
export class KeyBuyLimitError extends Error {
  readonly code: "buy_limit" | "price_unknown";
  readonly nextAction: string;
  constructor(message: string, code: "buy_limit" | "price_unknown" = "buy_limit") {
    super(message);
    this.code = code;
    this.nextAction =
      code === "buy_limit"
        ? "Buy less, wait until earlier buys are more than 24 hours old, or ask the owner: only they can raise the limit, in Settings."
        : "Try again in a few minutes, or the owner does it in the panel.";
  }
}
export const noBuyPrice = (): KeyBuyLimitError =>
  new KeyBuyLimitError("No current USD price for what this would spend: the daily limit for buying by API keys can't be checked", "price_unknown");

export function keyBuyOf(e: { params: Record<string, unknown> }): KeyBuy | null {
  const b = e.params.apiBuy as KeyBuy | undefined;
  return b && typeof b.keyId === "string" ? b : null;
}

const endedUnsigned = (e: Pick<ExecutionRow, "status" | "txs">): boolean => ["failed", "skipped", "cancelled"].includes(e.status) && e.txs.length === 0;

/**
 * What keys bought and funded in the last 24 hours in this mode, all keys together, and what is left. Counted like sends
 * (key-sends.ts): a buy that still waits counts whatever its age, a finished one for 24 hours after its last change, one that ended
 * without a signed transaction not at all. A funding is done when it is made: it counts for 24 hours. `except`: a buy being retried,
 * which is counted anew. A strategy's buy that waits runs in the mode that is on when its turn comes: it counts in both.
 */
export function keyBuyLimit(store: Store, mode: Execution["mode"], except = ""): KeySendLimit {
  const { dailyUsd } = store.getSettings().keyBuys ?? DEFAULT_KEY_BUYS;
  return left(dailyUsd, usedUsd(store, mode, except));
}

/** The same for one key and its own part of the limit (ADR 0020); null for a key without one. */
export function ownBuyLimit(store: Store, { keyId, mode }: KeyBuyer, except = ""): KeySendLimit | null {
  const dailyUsd = getKey(store, keyId)?.bounds.dailyBuyUsd ?? null;
  return dailyUsd === null ? null : left(dailyUsd, usedUsd(store, mode, except, keyId));
}

const left = (dailyUsd: number, usedUsd: number): KeySendLimit => ({ dailyUsd, usedUsd, remainingUsd: Math.max(0, dailyUsd - usedUsd) });

/** `keyId`: only what this key started. */
function usedUsd(store: Store, mode: Execution["mode"], except: string, keyId: string | null = null): number {
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const { used } = store.db
    .prepare(
      `SELECT (SELECT COALESCE(SUM(json_extract(e.params, '$.apiBuy.usd')), 0) FROM executions e
                WHERE e.kind IN ${COUNTED} AND json_extract(e.params, '$.apiBuy.keyId') = COALESCE(?, json_extract(e.params, '$.apiBuy.keyId')) AND e.id != ?
                  AND (json_extract(e.params, '$.apiBuy.mode') = ? OR e.mode = 'live' AND ? = 'live'
                       OR (json_extract(e.params, '$.runMode') IS NULL AND e.status NOT IN ('confirmed', 'failed', 'skipped', 'cancelled')))
                  AND NOT (e.status IN ('failed', 'skipped', 'cancelled') AND json_array_length(e.txs) = 0)
                  AND (e.updated_at >= ? OR e.status NOT IN ('confirmed', 'failed', 'skipped', 'cancelled')))
            + (SELECT COALESCE(SUM(usd), 0) FROM key_funding WHERE mode = ? AND created_at >= ? AND key_id = COALESCE(?, key_id)) AS used`,
    )
    .get(keyId, except, mode, mode, since, mode, since, keyId) as { used: number };
  return used;
}

/** Why this key may not spend this now, by the limit all keys share or by its own; null when both leave room. */
export function buyProblem(store: Store, buyer: KeyBuyer, usd: number, except?: string): string | null {
  const shared = buyLimitProblem(keyBuyLimit(store, buyer.mode, except), usd);
  const own = shared === null ? ownBuyLimit(store, buyer, except) : null;
  if (!own || fits(own, usd)) return shared;
  return `This would spend $${usd.toFixed(2)}; this key's own daily limit for buying is $${own.dailyUsd.toFixed(2)} in 24 hours and $${own.remainingUsd.toFixed(2)} of it is left`;
}

// Written so that a value that is not a number doesn't fit. Nothing new to count (money a key's funding counted) fits any limit but $0.
const fits = (limit: KeySendLimit, usd: number): boolean => (usd === 0 ? limit.dailyUsd !== 0 : usd > 0 && limit.usedUsd + usd <= limit.dailyUsd);

function buyLimitProblem(limit: KeySendLimit, usd: number): string | null {
  if (fits(limit, usd)) return null;
  if (usd === 0) return "API keys may not buy: the daily limit for buying by API keys is $0.00 in 24 hours";
  return `This would spend $${usd.toFixed(2)}; the daily limit for buying by API keys is $${limit.dailyUsd.toFixed(2)} in 24 hours and $${limit.remainingUsd.toFixed(2)} of it is left`;
}

/**
 * Whether money that arrives there becomes a strategy's: one that is off counts too, since a key can turn it on and it then takes the
 * deposit. From a key with bounds (ADR 0020) all that goes to a strategy's wallet does: it could name the coin in the strategy afterwards.
 */
export function fundsStrategy(store: Store, keyId: string, chain: ChainKey, address: string, asset: string, amount: bigint): boolean {
  const wallets = store.listWallets().filter((w) => w.chain === chain && normalizeAsset(chain, w.address) === normalizeAsset(chain, address));
  if (wallets.length === 0) return false;
  const open = store.listStrategies().filter((s) => !isClosed(s));
  const key = getKey(store, keyId);
  if (key && isBounded(key.bounds)) return open.some((s) => wallets.some((w) => walletsOf(store, s).includes(w.id)));
  const arrives = { status: "confirmed" as const, asset: normalizeAsset(chain, asset), amount: amount.toString() };
  return open.some((s) => wallets.some((w) => takesDeposit(store, s, w, arrives)));
}

/**
 * Call it in the transaction that queues the buy, or with no await before it: two at once can't both take the last of a limit. A key that
 * was revoked or expired while the request was worked on is refused here too: its own limit went with it.
 */
export function assertKeyBuyLimit(store: Store, buyer: KeyBuyer, usd: number, except?: string): void {
  const key = getKey(store, buyer.keyId);
  if (!key || hasExpired(key.bounds)) throw keyEnded();
  const problem = buyProblem(store, buyer, usd, except);
  if (problem) throw new KeyBuyLimitError(problem);
}

/** Counts a key's funding, in the transaction that adds the credit. */
export function countKeyFunding(store: Store, creditId: string, buy: KeyBuy): void {
  assertKeyBuyLimit(store, buy, buy.usd);
  store.db
    .prepare("INSERT INTO key_funding (credit_id, key_id, mode, usd, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(creditId, buy.keyId, buy.mode, buy.usd, new Date().toISOString());
}

/**
 * The part (0 to 1) of this money, per asset, that a key's funding or an earlier buy of a key already counted in this mode. Followed
 * back through the batches it went through, so funded money that a failed buy gave back, or a batch kept for a token, isn't counted
 * again. What can't be followed counts as new.
 */
export function countedShare(store: Store, mode: Execution["mode"], credits: readonly Pick<CreditRow, "id" | "asset" | "amount">[]): Map<string, number> {
  const seen = new Map<string, number>();
  const once = (key: string, work: () => number): number => {
    const known = seen.get(key);
    if (known !== undefined) return known;
    seen.set(key, 0); // a loop, which the books don't have, ends here
    const share = work();
    seen.set(key, share);
    return share;
  };
  /** Whether the deposit is what a key sent, or what its conversion paid there: counted when that was queued. */
  const depositCounted = (id: string): boolean => {
    const rows = store.db.prepare("SELECT e.id FROM deposits d JOIN executions e ON e.tx_hash = d.tx_hash AND e.chain = d.chain WHERE d.id = ?").all(id) as {
      id: string;
    }[];
    return rows.some((r) => {
      const e = store.getExecution(r.id);
      const parent = e ? store.buyBehind(e) : null;
      return [e, parent].some((x) => x && keyBuyOf(x)?.mode === mode);
    });
  };
  const ofBatch = (batchId: string, asset: string): number =>
    once(`b ${batchId} ${asset}`, () => {
      const rows = store.db.prepare("SELECT id, amount FROM credits WHERE batch_id = ? AND asset = ?").all(batchId, asset) as { id: string; amount: string }[];
      return weighted(rows);
    });
  const ofCredit = (id: string): number =>
    once(`c ${id}`, () => {
      if (store.db.prepare("SELECT 1 FROM key_funding WHERE credit_id = ? AND mode = ?").get(id, mode)) return 1;
      const c = store.db.prepare("SELECT asset, deposit_id, source_batch_id, source_execution_id, converted_from FROM credits WHERE id = ?").get(id) as
        | { asset: string; deposit_id: string | null; source_batch_id: string | null; source_execution_id: string | null; converted_from: string | null }
        | undefined;
      if (c?.deposit_id && depositCounted(c.deposit_id)) return 1;
      const from = c?.source_execution_id ?? c?.converted_from;
      const e = from ? store.getExecution(from) : null;
      if (e) {
        if (keyBuyOf(e)?.mode === mode && !endedUnsigned(e)) return 1;
        return e.batchId ? ofBatch(e.batchId, e.assetIn) : 0;
      }
      return c?.source_batch_id ? ofBatch(c.source_batch_id, c.asset) : 0;
    });
  const weighted = (rows: readonly { id: string; amount: string }[]): number => {
    let all = 0;
    let counted = 0;
    for (const r of rows) {
      const n = Number(r.amount);
      all += n;
      counted += n * ofCredit(r.id);
    }
    return all > 0 ? counted / all : 0;
  };
  return new Map([...new Set(credits.map((c) => c.asset))].map((asset) => [asset, weighted(credits.filter((c) => c.asset === asset))]));
}

/** The same for a buy that is started again: its money is its batch's. */
export function countedShareOf(store: Store, mode: Execution["mode"], e: Pick<ExecutionRow, "batchId" | "assetIn">): number {
  if (!e.batchId) return 0;
  const rows = store.db.prepare("SELECT id, asset, amount FROM credits WHERE batch_id = ? AND asset = ?").all(e.batchId, e.assetIn) as {
    id: string;
    asset: string;
    amount: string;
  }[];
  return countedShare(store, mode, rows).get(e.assetIn) ?? 0;
}

/** Whether starting it again spends money: not a transfer, not test money. */
export const isKeyCountedBuy = (e: ExecutionRow): boolean => ["auto_buy", "manual_buy", "gas_topup"].includes(e.kind) && e.params.simulated !== true;

/** Who starts a buy again decides whose it is: a key's counts from now, the owner's no longer does. In the transaction that queues it. */
export function setKeyBuy(store: Store, id: string, buy: KeyBuy | null): void {
  if (!buy) {
    store.db.prepare("UPDATE executions SET params = json_remove(params, '$.apiBuy') WHERE id = ?").run(id);
    return;
  }
  assertKeyBuyLimit(store, buy, buy.usd, id);
  store.db.prepare("UPDATE executions SET params = json_set(params, '$.apiBuy', json(?)) WHERE id = ?").run(JSON.stringify(buy), id);
}

/** Several started again at once: what they counted before makes room for what they count now, and all of them fit or nothing changes. */
export function recountKeyBuys(store: Store, buys: ReadonlyMap<string, KeyBuy>): void {
  store.transaction(() => {
    for (const id of buys.keys()) setKeyBuy(store, id, null);
    const all = [...buys.values()];
    if (all[0])
      assertKeyBuyLimit(
        store,
        all[0],
        all.reduce((sum, b) => sum + b.usd, 0),
      );
    for (const [id, buy] of buys) setKeyBuy(store, id, buy);
  });
}
