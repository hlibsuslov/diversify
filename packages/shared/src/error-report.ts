import { z } from "zod";
import { ChainKey } from "./chains.ts";
import { errorCodeInfo, errorCodePath, ErrorFamily } from "./error-codes.ts";
import { ErrorFixOption, MONEY_IN_TRANSIT, suggestFixes, type FixContext } from "./error-fixes.ts";
import { groupErrors } from "./error-groups.ts";
import { FailureFacts, failureFactsOf } from "./failure-facts.ts";
import type { LimitHit } from "./limits.ts";
import { isUsMarketOpen } from "./market-hours.ts";

const Seen = {
  count: z.number().int(),
  chains: z.array(ChainKey),
  firstAt: z.string(),
  lastAt: z.string(),
  /** Every buy or transfer it stopped has gone through since. */
  resolved: z.boolean(),
};

export const ErrorReportStrategy = z.object({
  /** Null: not a strategy's (a manual buy, a withdrawal, a bridge of the owner's). */
  strategyId: z.string().nullable(),
  name: z.string().nullable(),
  ...Seen,
  /** How many different buys or transfers it happened to: `count` has every attempt. */
  operations: z.number().int(),
  /** What it happened to, most often first. */
  assets: z.array(z.object({ chain: ChainKey, token: z.string(), symbol: z.string().nullable(), count: z.number().int() })),
  /** Up to three original texts, newest first. */
  details: z.array(z.string()),
  /** Measured against the limit, from the latest failure of the token that fails most; null when no limit was hit. */
  facts: FailureFacts.nullable(),
  /** One to three things to do, the best marked; empty when nothing needs doing, or the strategy is gone. */
  fixes: z.array(ErrorFixOption),
});
export type ErrorReportStrategy = z.infer<typeof ErrorReportStrategy>;

export const ErrorReportCode = z.object({
  code: z.string(),
  title: z.string(),
  family: ErrorFamily,
  /** The entry's stable address in the panel. */
  link: z.string(),
  ...Seen,
  strategies: z.array(ErrorReportStrategy),
});
export type ErrorReportCode = z.infer<typeof ErrorReportCode>;

/** GET /api/errors: which errors hit which strategies in the last days, and what the owner can do about each. Suggestions only. */
export const ErrorReport = z.object({ days: z.number().int(), since: z.string(), codes: z.array(ErrorReportCode) });
export type ErrorReport = z.infer<typeof ErrorReport>;

export const ErrorReportQuery = z.object({
  days: z.coerce.number().int().min(1).max(90).default(30),
  strategyId: z.string().optional(),
});
export type ErrorReportQuery = z.infer<typeof ErrorReportQuery>;

export interface FailureSeen {
  code: string;
  /** The execution or transfer that failed; its attempts share it. */
  operation: string;
  at: string;
  text: string;
  strategyId: string | null;
  chain: ChainKey;
  /** What was being bought or moved; `subject` says which later success settles it. */
  token: string;
  subject: string;
  /** The buy's size, when it was known. */
  usd: number | null;
  /** The limit it ran into, in the engine's own numbers; absent on old rows and on the notes of single attempts. */
  limitHit?: LimitHit | null;
}
export interface ReportStrategy {
  name: string;
  basketOf: (chain: ChainKey, token: string) => string | null;
  settings: FixContext["settings"];
  feeFloorUsd: number | null;
  /** Closing or archived: its failures are listed, with nothing to do about them. */
  gone: boolean;
}
export interface ReportSources {
  since: string;
  days: number;
  failures: readonly FailureSeen[];
  /** When each subject last succeeded (ISO). */
  succeededAt: ReadonlyMap<string, string>;
  strategy: (id: string) => ReportStrategy | null;
  token: (chain: ChainKey, token: string) => { symbol: string | null; stock: boolean; otherIssuers: boolean };
}

function by<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of items) {
    const list = out.get(key(item));
    if (list) list.push(item);
    else out.set(key(item), [item]);
  }
  return out;
}

const operationsOf = (list: readonly FailureSeen[]) => new Set(list.map((f) => f.operation)).size;

export function buildErrorReport(src: ReportSources): ErrorReport {
  const resolved = (f: FailureSeen) => f.code !== MONEY_IN_TRANSIT && (src.succeededAt.get(f.subject) ?? "") > f.at;
  const seen = (list: readonly FailureSeen[]) => {
    const g = groupErrors(list.map((f) => ({ code: f.code, chain: f.chain, at: f.at, detail: f.text })))[0]!;
    return { count: g.count, chains: g.chains, firstAt: g.firstAt!, lastAt: g.lastAt!, resolved: list.every(resolved), details: g.details };
  };
  const ofStrategy = (code: string, strategyId: string | null, list: readonly FailureSeen[]): ErrorReportStrategy => {
    const tokens = [...by(list, (f) => `${f.chain}:${f.token}`).values()].sort((a, b) => b.length - a.length);
    // Advice follows the token that fails in most buys, not the one buy that retried most.
    const worst = tokens.reduce((a, b) => (operationsOf(b) > operationsOf(a) ? b : a));
    const latest = worst.reduce((a, b) => (b.at > a.at ? b : a));
    const s = strategyId === null ? null : src.strategy(strategyId);
    const token = src.token(latest.chain, latest.token);
    const facts = failureFactsOf(latest);
    return {
      strategyId,
      name: s?.name ?? null,
      ...seen(list),
      assets: tokens.map((t) => ({ chain: t[0]!.chain, token: t[0]!.token, symbol: src.token(t[0]!.chain, t[0]!.token).symbol, count: t.length })),
      operations: operationsOf(list),
      facts,
      fixes: suggestFixes(
        code,
        facts,
        strategyId === null || !s || s.gone
          ? null
          : {
              strategyId,
              basketId: s.basketOf(latest.chain, latest.token),
              repeats: operationsOf(worst),
              outsideSession: token.stock && worst.filter((f) => !isUsMarketOpen(new Date(f.at))).length * 2 > worst.length,
              otherIssuers: token.otherIssuers,
              feeFloorUsd: s.feeFloorUsd,
              settings: s.settings,
            },
      ),
    };
  };
  const byTime = (a: { lastAt: string }, b: { lastAt: string }) => b.lastAt.localeCompare(a.lastAt);
  const codes = [...by(src.failures, (f) => f.code)].map(([code, list]): ErrorReportCode => {
    const info = errorCodeInfo(code);
    const { details: _, ...totals } = seen(list);
    return {
      code,
      title: info.title,
      family: info.family,
      link: errorCodePath(code),
      ...totals,
      strategies: [...by(list, (f) => f.strategyId)].map(([id, own]) => ofStrategy(code, id, own)).sort((a, b) => b.count - a.count || byTime(a, b)),
    };
  });
  return {
    days: src.days,
    since: src.since,
    // By how often it happens: what costs the owner most comes first.
    codes: codes.sort((a, b) => b.count - a.count || byTime(a, b)),
  };
}

export interface HealthProblem extends ErrorReportStrategy {
  code: string;
  best: ErrorFixOption;
}

/**
 * The few problems of one strategy worth its owner's attention: money in transit first and at once, then what is still open in more
 * than one buy, or solved each time but so often that a change would help. Waiting for the market to open is the plan, not a problem. Empty when all is well.
 */
export function strategyHealth(report: ErrorReport, strategyId: string, limit = 3): HealthProblem[] {
  const found: HealthProblem[] = [];
  for (const c of report.codes) {
    const own = c.strategies.find((s) => s.strategyId === strategyId);
    const best = own?.fixes.find((f) => f.best);
    if (!own || !best || c.code === "DVF-BUY-010") continue;
    const worth = own.resolved ? own.operations >= 5 && best.href !== null : own.operations >= 2;
    if (worth || c.code === MONEY_IN_TRANSIT) found.push({ ...own, code: c.code, best });
  }
  const first = (p: HealthProblem) => Number(p.code === MONEY_IN_TRANSIT);
  return found.sort((a, b) => first(b) - first(a) || Number(a.resolved) - Number(b.resolved) || b.count - a.count).slice(0, limit);
}
