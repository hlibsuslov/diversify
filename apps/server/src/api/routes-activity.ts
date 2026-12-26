import { ActivityFeedPage, ActivityFeedQuery, ActivityTrace, HistoryNames, type ActivityFeedItem } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { retriedMoveIds } from "../db/bridge-store.ts";
import { publicExecution } from "../db/store.ts";
import { depositSummaries } from "../engine/deposit-summary.ts";
import { moveView } from "../engine/move-view.ts";
import { batchIdFor, buildTrace, summarizeBatch, summaryContext, toDepositView } from "../engine/trace.ts";
import { HttpError, type ZodApi } from "./request.ts";

/** Read-only views of the money's path. Same access as every other read: any signed-in owner or API key. */
export function registerActivityRoutes(r: ZodApi, app: App): void {
  r.get("/api/activity/feed", { schema: { querystring: ActivityFeedQuery, response: { 200: ActivityFeedPage } } }, async (req) => {
    const page = app.store.activityFeed(req.query, () => retriedMoveIds(app.store));
    const items: ActivityFeedItem[] = [];
    const ctx = summaryContext(app.store);
    const deposits = new Map(
      page.items.flatMap((ref) => (ref.kind === "deposit" ? [app.store.getDeposit(ref.id)] : [])).flatMap((d) => (d ? [[d.id, d]] : [])),
    );
    const summaries = depositSummaries(app.store, [...deposits.values()]);
    for (const ref of page.items) {
      if (ref.kind === "batch") {
        const batch = summarizeBatch(app.store, ref.id, ctx);
        if (batch) items.push({ kind: "batch", at: ref.at, batch });
      } else if (ref.kind === "deposit") {
        const deposit = deposits.get(ref.id);
        if (deposit) items.push({ kind: "deposit", at: ref.at, deposit: { ...toDepositView(app.store, deposit), summary: summaries.get(ref.id) } });
      } else if (ref.kind === "move") {
        const move = moveView(app.store, ref.id);
        if (move) items.push({ kind: "move", at: ref.at, move });
      } else {
        const execution = app.store.getExecution(ref.id);
        if (execution) items.push({ kind: "execution", at: ref.at, execution: publicExecution(execution) });
      }
    }
    return { items, total: page.total };
  });

  r.get("/api/activity/names", { schema: { response: { 200: HistoryNames } } }, () => ({
    wallets: app.store.walletRecords().filter((w) => w.label !== ""),
    strategies: app.store.strategyRecords(),
  }));

  // :id is a batch, one of its buys, or the transfer that followed a buy: all three tell the same story.
  r.get("/api/activity/trace/:id", { schema: { params: z.object({ id: z.string() }), response: { 200: ActivityTrace } } }, async (req) => {
    const batchId = batchIdFor(app.store, req.params.id);
    if (!batchId) {
      const known = app.store.getExecution(req.params.id);
      if (known) throw new HttpError(404, "no_batch", "This transaction is not part of a batch (a manual trade or a withdrawal), so there is no path to show");
      throw new HttpError(404, "not_found", "No batch or transaction with this id");
    }
    const trace = await buildTrace(app.store, app.prices, batchId);
    if (!trace) throw new HttpError(404, "not_found", "Batch not found");
    return trace;
  });
}
