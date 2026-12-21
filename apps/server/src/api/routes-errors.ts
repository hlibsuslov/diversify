import { ErrorReport, ErrorReportQuery } from "@diversify/shared";
import type { App } from "../app.ts";
import { errorReport } from "../engine/error-report.ts";
import type { ZodApi } from "./http.ts";

/** Which errors hit which strategies, and what the owner can do about each. Read only: a suggestion changes nothing. */
export function registerErrorRoutes(r: ZodApi, app: App): void {
  r.get("/api/errors", { schema: { querystring: ErrorReportQuery, response: { 200: ErrorReport } } }, async (req) => errorReport(app, req.query));
}
