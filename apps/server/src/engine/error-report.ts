import {
  type Basket,
  buildErrorReport,
  type ChainKey,
  errorCodeOf,
  type ErrorReport,
  type ErrorReportQuery,
  type FailureSeen,
  itemChain,
  redactSecrets,
  type ReportStrategy,
} from "@diversify/shared";
import type { App } from "../app.ts";
import { listBridgeOps, publicBridgeOp } from "../db/bridge-store.ts";
import type { StrategyRow } from "../db/store.ts";

const DAY_MS = 86_400_000;
/** Newest first: a month of a busy strategy is a few thousand rows; more than this would only grow the counts. */
const MAX_ROWS = 20_000;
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

/** What a later success settles: the same strategy (or wallet) doing the same thing with the same token. */
const subjectOf = (r: FailedRow) => [r.strategy_id ?? r.wallet_id, r.kind, r.chain, r.asset_out ?? r.asset_in].join("|");

/** The errors of the last days, read from what the engine recorded: executions, their attempts' events and transfers. Reads only. */
export function errorReport(app: App, q: ErrorReportQuery, now = Date.now()): ErrorReport {
  const { store } = app;
  const since = new Date(now - q.days * DAY_MS).toISOString();
  const failures: FailureSeen[] = [];
  const mine = (id: string | null) => !q.strategyId || id === q.strategyId;
  const columns = "e.id, e.kind, e.chain, e.strategy_id, e.wallet_id, e.asset_in, e.asset_out, e.usd_value";
  const add = (r: FailedRow, text: string, at: string, hint: string | null): string | null => {
    const code = errorCodeOf(text, hint);
    if (code)
      failures.push({
        code,
        at,
        text: redactSecrets(text),
        strategyId: r.strategy_id,
        chain: r.chain,
        token: r.asset_out ?? r.asset_in,
        subject: subjectOf(r),
        usd: r.usd_value,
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
    const key = `${r.id}|${errorCodeOf(text)}`;
    const times = noted.get(key) ?? [];
    if (r.waiting && times.includes(Number.POSITIVE_INFINITY)) continue;
    if (add(r, text, r.at, null)) noted.set(key, [...times, r.waiting ? Number.POSITIVE_INFINITY : Date.parse(r.at)]);
  }

  const rows = store.db
    .prepare(
      `SELECT ${columns}, e.error, e.updated_at AS at, json_extract(e.params, '$.errorCode') AS hint FROM executions e
       WHERE e.created_at >= ? AND e.error IS NOT NULL AND e.status NOT IN ('confirmed', 'cancelled') AND (? IS NULL OR e.strategy_id = ?)
       ORDER BY e.created_at DESC LIMIT ${MAX_ROWS}`,
    )
    .all(since, q.strategyId ?? null, q.strategyId ?? null) as unknown as (FailedRow & { error: string; at: string; hint: string | null })[];
  for (const r of rows) {
    const same = noted.get(`${r.id}|${errorCodeOf(r.error, r.hint)}`)?.some((t) => t === Number.POSITIVE_INFINITY || Math.abs(t - Date.parse(r.at)) <= SAME_MS);
    if (!same) add(r, r.error, r.at, r.hint);
  }

  const succeededAt = new Map<string, string>();
  const done = store.db
    .prepare(
      `SELECT kind, chain, strategy_id, wallet_id, asset_in, asset_out, MAX(updated_at) AS at FROM executions
       WHERE created_at >= ? AND status = 'confirmed' GROUP BY kind, chain, strategy_id, wallet_id, asset_in, asset_out`,
    )
    .all(since) as unknown as (FailedRow & { at: string })[];
  const succeeded = (subject: string, at: string) => {
    if ((succeededAt.get(subject) ?? "") < at) succeededAt.set(subject, at);
  };
  for (const r of done) succeeded(subjectOf(r), r.at);

  for (const row of listBridgeOps(store, { limit: 1_000 })) {
    const op = publicBridgeOp(row);
    const strategyId = op.strategyId ?? null;
    if (op.updatedAt < since || !mine(strategyId)) continue;
    const subject = [strategyId ?? op.sourceWalletId, "transfer", op.sourceChain, op.destChain].join("|");
    if (op.state === "DELIVERED") succeeded(subject, op.updatedAt);
    else if (op.dvfCode)
      failures.push({
        code: op.dvfCode,
        at: op.updatedAt,
        text: op.error ?? op.note ?? "",
        strategyId,
        chain: op.sourceChain,
        token: op.sourceAsset,
        subject,
        usd: null,
      });
  }

  const strategies = new Map(store.listStrategies().map((s) => [s.id, s]));
  const baskets = store.listBaskets();
  const tokens = new Map<string, { symbol: string | null; stock: boolean; otherIssuers: boolean }>();
  return buildErrorReport({
    since,
    days: q.days,
    failures,
    succeededAt,
    strategy: (id) => {
      const s = strategies.get(id);
      return s ? reportStrategy(s, baskets) : null;
    },
    token: (chain, address) => {
      const key = `${chain}:${address}`;
      const known = tokens.get(key);
      if (known) return known;
      const t = store.getToken(chain, address);
      const found = {
        symbol: t?.symbol ?? null,
        stock: t?.assetClass === "stock",
        otherIssuers: Boolean(t?.stock && store.sameShareOnChain(chain, t.stock.ticker, t.stock.isin ?? null).some((o) => o.address !== t.address)),
      };
      tokens.set(key, found);
      return found;
    },
  });
}

function reportStrategy(s: StrategyRow, baskets: readonly Basket[]): ReportStrategy {
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds;
  const own = baskets.filter((b) => ids.includes(b.id));
  return {
    name: s.name,
    gone: s.lifecycle === "closing" || s.lifecycle === "archived",
    // The basket that holds the token; a token it no longer holds has nothing to replace, so the strategy's first one opens.
    basketOf: (chain, token) =>
      (own.find((b) => b.items.some((i) => itemChain(i, b) === chain && (i.token === token || i.alternatives?.includes(token)))) ?? own[0])?.id ?? null,
    settings: {
      slippageBps: s.slippageBps,
      maxPriceImpactBps: s.maxPriceImpactBps,
      maxFeePct: s.maxFeePct,
      maxTradeUsd: s.maxTradeUsd,
      minTradeUsd: s.minTradeUsd,
      dailyCapUsd: s.dailyCapUsd,
      minLiquidityUsd: s.minLiquidityUsd,
      "stockRules.maxPremiumPct": s.stockRules.maxPremiumPct,
      "stockRules.maxLastClosePremiumPct": s.stockRules.maxLastClosePremiumPct,
    },
  };
}
