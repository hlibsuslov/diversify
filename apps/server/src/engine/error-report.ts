import {
  type Basket,
  CASH,
  buildErrorReport,
  type ChainKey,
  BRIDGE_TERMINAL,
  errorCodeOf,
  executionErrorCode,
  LimitHit,
  SwapFailure,
  type ErrorReport,
  type ErrorReportQuery,
  type FailureSeen,
  fixSettingsOf,
  itemChain,
  redactSecrets,
  type ReportStrategy,
  isOwnerPicked,
} from "@diversify/shared";
import type { z } from "zod";
import type { App } from "../app.ts";
import { type BridgeOpRow, listBridgeOps, publicBridgeOp } from "../db/bridge-store.ts";
import type { StrategyRow } from "../db/store.ts";
import { minBuyUsd } from "./fees.ts";

const DAY_MS = 86_400_000;
/**
 * Newest first, of attempts and of rows each: more would only grow the counts. It runs in the engine's own process, and reading a text costs
 * about 40 µs (20,000 took 0.8 s, measured 2026-12-21), so this keeps the worst report under half a second.
 */
const MAX_ROWS = 5_000;
/** Room for a fee that is higher than those already paid: the engine plans with an estimate, which may add an account's rent. */
const FEE_ROOM = 2;
/** An attempt's event and the row's own final error are the same failure when they were written together. */
const SAME_MS = 5_000;
/** The engine's notes of a failed attempt that a later one may have made good: the row's own error is cleared by then. */
const ATTEMPT_EVENTS = "'executor.retry','executor.expired'";
/** Notes of one ongoing wait, repeated while it lasts (a locked vault, no coin for fees, a busy node): one per operation, however long. */
const WAIT_EVENTS = "'executor.vault_locked','executor.gas','executor.track','executor.rebroadcast','rpc.wait'";

interface FailedRow {
  id: string;
  kind: string;
  chain: ChainKey;
  strategy_id: string | null;
  wallet_id: string;
  asset_in: string;
  asset_out: string | null;
  usd_value: number | null;
}

/** An object the engine kept in a row's params; null when there is none, or it is from another version. */
const kept = <T extends z.ZodType>(schema: T, json: string | null): z.output<T> | null =>
  json === null ? null : (schema.safeParse(JSON.parse(json)).data ?? null);

/** What a later success settles: the same strategy (or wallet) doing the same thing with the same token. */
const subjectOf = (r: FailedRow) => [r.strategy_id ?? r.wallet_id, r.kind, r.chain, r.asset_out ?? r.asset_in].join("|");

/** The errors of the last days, read from what the engine recorded: executions, their attempts' events and transfers. Reads only. */
export function errorReport(app: App, q: ErrorReportQuery, now = Date.now()): ErrorReport {
  const { store } = app;
  const since = new Date(now - q.days * DAY_MS).toISOString();
  const failures: FailureSeen[] = [];
  const columns = "e.id, e.kind, e.chain, e.strategy_id, e.wallet_id, e.asset_in, e.asset_out, e.usd_value";
  const add = (r: FailedRow, text: string, at: string, code: string | null, limitHit: LimitHit | null = null): string | null => {
    if (code)
      failures.push({
        code,
        operation: r.id,
        at,
        text: redactSecrets(text),
        strategyId: r.strategy_id,
        chain: r.chain,
        token: r.asset_out ?? r.asset_in,
        subject: subjectOf(r),
        usd: r.usd_value,
        limitHit,
      });
    return code;
  };

  const attempts = store.db
    .prepare(
      `SELECT ${columns}, v.message, v.type IN (${WAIT_EVENTS}) AS waiting, COALESCE(v.last_ts, v.ts) AS at FROM events v JOIN executions e ON e.id = json_extract(v.data, '$.executionId')
       WHERE v.type IN (${ATTEMPT_EVENTS},${WAIT_EVENTS}) AND v.ts >= ? AND (? IS NULL OR e.strategy_id = ?) ORDER BY v.id DESC LIMIT ${MAX_ROWS}`,
    )
    .all(since, q.strategyId ?? null, q.strategyId ?? null) as unknown as (FailedRow & { message: string; at: string; waiting: number })[];
  // Per operation and code: when its events were written; Infinity marks a wait, which the row's own error only repeats.
  const noted = new Map<string, number[]>();
  for (const r of attempts) {
    const text = r.message.replace(/^Attempt \d+ failed: /, "");
    const code = errorCodeOf(text);
    const key = `${r.id}|${code}`;
    const times = noted.get(key) ?? [];
    if (r.waiting && times.includes(Number.POSITIVE_INFINITY)) continue;
    if (add(r, text, r.at, code)) noted.set(key, [...times, r.waiting ? Number.POSITIVE_INFINITY : Date.parse(r.at)]);
  }

  const rows = store.db
    .prepare(
      `SELECT ${columns}, e.error, e.updated_at AS at, json_extract(e.params, '$.errorCode') AS hint,
              json_extract(e.params, '$.limitHit') AS limit_hit, json_extract(e.params, '$.swapFailure') AS swap_failure FROM executions e
       WHERE e.created_at >= ? AND e.error IS NOT NULL AND e.status NOT IN ('confirmed', 'cancelled') AND (? IS NULL OR e.strategy_id = ?)
       ORDER BY e.created_at DESC LIMIT ${MAX_ROWS}`,
    )
    .all(since, q.strategyId ?? null, q.strategyId ?? null) as unknown as (FailedRow & {
    error: string;
    at: string;
    hint: string | null;
    limit_hit: string | null;
    swap_failure: string | null;
  })[];
  for (const r of rows) {
    const code = executionErrorCode({ error: r.error, errorCode: r.hint, swapFailure: kept(SwapFailure, r.swap_failure) });
    const same = noted.get(`${r.id}|${code}`)?.some((t) => t === Number.POSITIVE_INFINITY || Math.abs(t - Date.parse(r.at)) <= SAME_MS);
    if (!same) add(r, r.error, r.at, code, kept(LimitHit, r.limit_hit));
  }

  const succeededAt = new Map<string, string>();
  // +status: by date, the days asked for; by status SQLite would read every trade that ever confirmed.
  const done = store.db
    .prepare(
      `SELECT kind, chain, strategy_id, wallet_id, asset_in, asset_out, MAX(updated_at) AS at FROM executions
       WHERE created_at >= ? AND +status = 'confirmed' GROUP BY kind, chain, strategy_id, wallet_id, asset_in, asset_out`,
    )
    .all(since) as unknown as (FailedRow & { at: string })[];
  const succeeded = (subject: string, at: string) => {
    if ((succeededAt.get(subject) ?? "") < at) succeededAt.set(subject, at);
  };
  for (const r of done) succeeded(subjectOf(r), r.at);

  // Money in transit is asked for apart: neither its age nor newer transfers may push it out.
  const one = q.strategyId ? { strategyId: q.strategyId } : {};
  const transfers = new Map<string, BridgeOpRow>();
  for (const row of [
    ...listBridgeOps(store, { ...one, states: ["RECOVERY_REQUIRED"], limit: 1_000 }),
    ...listBridgeOps(store, { ...one, updatedSince: since, limit: 1_000 }),
  ])
    transfers.set(row.id, row);
  for (const row of transfers.values()) {
    const op = publicBridgeOp(store, row);
    const strategyId = op.strategyId ?? null;
    const lane = [strategyId ?? op.sourceWalletId, "transfer", op.sourceChain, op.destChain].join("|");
    // One still under way settles only itself: another transfer's delivery says nothing about its money.
    const subject = BRIDGE_TERMINAL.includes(op.state) ? lane : op.id;
    if (op.state === "DELIVERED") succeeded(subject, op.updatedAt);
    // Tried again by itself with nothing lost: not a failure anyone has to read about.
    else if (op.dvfCode && !op.retry)
      failures.push({
        code: op.dvfCode,
        operation: op.id,
        at: op.updatedAt,
        text: op.error ?? op.note ?? "",
        strategyId,
        chain: op.sourceChain,
        token: op.sourceAsset,
        subject,
        usd: null,
      });
  }

  const strategies = new Map(store.strategyRecords().map((s) => [s.id, s]));
  const baskets = store.basketRecords();
  const paid = store.db
    .prepare(
      `SELECT strategy_id, chain, MAX(fee_usd) AS fee FROM executions
       WHERE created_at >= ? AND status = 'confirmed' AND kind = 'auto_buy' AND fee_usd IS NOT NULL AND strategy_id IS NOT NULL GROUP BY strategy_id, chain`,
    )
    .all(since) as unknown as { strategy_id: string; chain: ChainKey; fee: number }[];
  const highestFee = new Map(paid.map((r) => [`${r.strategy_id}|${r.chain}`, r.fee]));
  const tokens = new Map<string, { symbol: string | null; stock: boolean; otherIssuers: boolean }>();
  return buildErrorReport({
    since,
    days: q.days,
    failures,
    succeededAt,
    strategy: (id) => {
      const s = strategies.get(id);
      return s ? reportStrategy(s, baskets, (chain) => highestFee.get(`${s.id}|${chain}`) ?? null) : null;
    },
    token: (chain, address) => {
      const key = `${chain}:${address}`;
      const known = tokens.get(key);
      if (known) return known;
      const t = store.getToken(chain, address);
      const found = {
        symbol: t?.symbol ?? null,
        stock: t?.assetClass === "stock",
        otherIssuers: Boolean(t?.stock && store.sameShare(t, chain).some((o) => o.address !== t.address && !isOwnerPicked(o))),
      };
      tokens.set(key, found);
      return found;
    },
  });
}

/** The smallest buy within the fee limit by the highest fee this strategy's buys paid, on its dearest chain; null when a chain has shown none. */
function feeFloor(s: StrategyRow, chains: readonly ChainKey[], highestFee: (chain: ChainKey) => number | null): number | null {
  if (s.maxFeePct === null) return 0;
  const fees = chains.map(highestFee);
  return fees.length === 0 || fees.includes(null) ? null : minBuyUsd(Math.max(...(fees as number[])) * FEE_ROOM, s.maxFeePct);
}

function reportStrategy(s: StrategyRow, baskets: readonly Basket[], highestFee: (chain: ChainKey) => number | null): ReportStrategy {
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds;
  const own = baskets.filter((b) => ids.includes(b.id));
  return {
    name: s.name,
    gone: s.lifecycle === "closing" || s.lifecycle === "archived",
    // The basket that holds the token; a token it no longer holds has nothing to replace, so the strategy's first one opens.
    basketOf: (chain, token) =>
      (own.find((b) => b.items.some((i) => itemChain(i, b) === chain && (i.token === token || i.alternatives?.includes(token)))) ?? own[0])?.id ?? null,
    settings: fixSettingsOf(s),
    feeFloorUsd: feeFloor(
      s,
      own.flatMap((b) => b.items.filter((i) => i.token !== CASH).map((i) => itemChain(i, b))),
      highestFee,
    ),
  };
}
