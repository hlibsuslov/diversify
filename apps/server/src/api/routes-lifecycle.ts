import { CLOSE_CONFIRMATION, StrategyClosePreview, StrategyCloseRequest, Strategy } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { CloseError, archiveStrategy, closePreview, closeStrategy } from "../engine/lifecycle.ts";
import { HttpError, requireAdmin, type ZodApi } from "./http.ts";

/**
 * Strategy lifecycle: close (admin scope, confirmed by typing CLOSE_CONFIRMATION: it moves nothing on chain and pays no address)
 * and archive. Nothing is deleted and nothing
 * moves on chain: see engine/lifecycle.ts.
 *
 *   GET  /api/strategies/:id/close-preview   what closing would cancel, what the pot is and where it can go
 *   POST /api/strategies/:id/close           { pot: {action:"release"} | {action:"transfer", strategyId}, confirm }
 *   POST /api/strategies/:id/archive         a strategy that is off and holds nothing
 */
export function registerLifecycleRoutes(r: ZodApi, app: App, view: (id: string) => Promise<Strategy>): void {
  const IdParam = z.object({ id: z.string() });
  const strategyOr404 = (id: string) => {
    const s = app.store.getStrategy(id);
    if (!s) throw new HttpError(404, "not_found", "Strategy not found", "List strategies (list_strategies) for valid ids.");
    return s;
  };
  const asHttp = (err: unknown): never => {
    if (err instanceof CloseError) throw new HttpError(409, err.code, err.message, err.nextAction);
    throw err;
  };

  r.get("/api/strategies/:id/close-preview", { schema: { params: IdParam, response: { 200: StrategyClosePreview } } }, async (req) =>
    closePreview(app.store, strategyOr404(req.params.id)),
  );

  r.post(
    "/api/strategies/:id/close",
    {
      schema: {
        params: IdParam,
        body: StrategyCloseRequest,
        response: { 200: z.object({ strategy: Strategy, cancelled: z.number(), moved: z.number(), supersededRuns: z.number() }) },
      },
    },
    async (req) => {
      requireAdmin(req);
      if (req.body.confirm !== CLOSE_CONFIRMATION) {
        throw new HttpError(400, "confirmation_required", `Type ${CLOSE_CONFIRMATION} to close the strategy`, `Send confirm: "${CLOSE_CONFIRMATION}".`);
      }
      const s = strategyOr404(req.params.id);
      const result = (() => {
        try {
          return closeStrategy(app.store, s, req.body.pot);
        } catch (err) {
          return asHttp(err);
        }
      })();
      const where = req.body.pot.action === "release" ? "released to the wallet" : `transferred to '${app.store.getStrategy(req.body.pot.strategyId)?.name}'`;
      app.bus.log(
        "info",
        "strategies",
        `Strategy '${s.name}' closed: ${result.cancelled} unsigned buy${result.cancelled === 1 ? "" : "s"} cancelled, pot ${where}, ${result.lifecycle === "archived" ? "archived" : "waiting for buys already sent to settle"}`,
      );
      return { strategy: await view(s.id), cancelled: result.cancelled, moved: result.moved, supersededRuns: result.supersededRuns };
    },
  );

  r.post("/api/strategies/:id/archive", { schema: { params: IdParam, response: { 200: Strategy } } }, async (req) => {
    requireAdmin(req);
    const s = strategyOr404(req.params.id);
    try {
      archiveStrategy(app.store, s);
    } catch (err) {
      asHttp(err);
    }
    app.bus.log("info", "strategies", `Strategy '${s.name}' archived`);
    return view(s.id);
  });
}
