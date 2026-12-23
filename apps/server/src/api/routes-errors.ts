import { ErrorReport, ErrorReportQuery } from "@diversify/shared";
import type { App } from "../app.ts";
import { errorReport } from "../engine/error-report.ts";
import type { ZodApi } from "./request.ts";

/** The report runs in the engine's process and changes slowly: a burst of requests is answered from one reading. */
const KEEP_MS = 10_000;

/** Which errors hit which strategies, and what the owner can do about each. Read only: a suggestion changes nothing. */
export function registerErrorRoutes(r: ZodApi, app: App): void {
  const kept = new Map<string, { at: number; report: ErrorReport }>();
  r.get("/api/errors", { schema: { querystring: ErrorReportQuery, response: { 200: ErrorReport } } }, async (req) => {
    const key = `${req.query.days}|${req.query.strategyId ?? ""}`;
    const now = Date.now();
    for (const [k, v] of kept) if (now - v.at >= KEEP_MS) kept.delete(k);
    const report = kept.get(key)?.report ?? errorReport(app, req.query, now);
    if (!kept.has(key)) kept.set(key, { at: now, report });
    return report;
  });
}
