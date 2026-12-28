import { randomUUID } from "node:crypto";
import { FundingSource, NATIVE, normalizeAsset, StrategyFund, StrategyFundResult } from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.ts";
import { HttpError, isOwner, requireAdmin, type ZodApi } from "./request.ts";
import { assertStillFree, auditKeyFunding, fundingSources, keyBuyer, keyBuyUsd, walletTurn } from "./funding.ts";
import { keyTransaction } from "./key-reach.ts";
import { countKeyFunding, KeyBuyLimitError } from "../engine/key-buys.ts";
import { takeFromScanGap } from "../engine/scan-gaps.ts";
import type { RunForce } from "../engine/scheduler.ts";
import { isClosed } from "../engine/lifecycle.ts";
import { strategyOr404 } from "./strategy-rules.ts";

const IdParam = z.object({ id: z.string() });

/** Who forces a run decides whether it may buy stock legs outside the US session: only the owner's own session may. */
const forcedBy = (req: FastifyRequest): RunForce => (isOwner(req) ? "owner" : "agent");

/** Spend the pot now, and put money that is already on the wallet into it. */
export function registerStrategyFundingRoutes(r: ZodApi, app: App): void {
  /** Spend the pot now, ignoring the schedule, minimum batch and fee guard. */
  r.post("/api/strategies/:id/run-now", { schema: { params: IdParam, response: { 200: z.object({ executions: z.number() }) } } }, async (req) => {
    requireAdmin(req);
    if (app.store.getSettings().killSwitch) throw new HttpError(409, "kill_switch", "Emergency stop is on");
    const s = strategyOr404(app, req.params.id);
    if (isClosed(s)) throw new HttpError(409, "strategy_closed", "This strategy is closed", "Create a new strategy.");
    // Only the owner's own press: an agent asking again and again must not wear the waits down.
    if (isOwner(req)) app.scheduler.releaseFailed(s);
    const ids = await app.scheduler.run(s, forcedBy(req), keyBuyer(app, req));
    if (!ids.length) throw new HttpError(409, "nothing_to_do", app.scheduler.state(s).waitingReason ?? "The pot is empty");
    void app.executor.tick();
    return { executions: ids.length };
  });

  // ---------------- spend money already on the wallet ----------------

  r.get("/api/strategies/:id/funding", { schema: { params: IdParam, response: { 200: z.array(FundingSource) } } }, async (req) =>
    fundingSources(app, strategyOr404(app, req.params.id)),
  );

  r.post("/api/strategies/:id/fund", { schema: { params: IdParam, body: StrategyFund, response: { 200: StrategyFundResult } } }, async (req) => {
    requireAdmin(req);
    const settings = app.store.getSettings();
    if (settings.killSwitch) throw new HttpError(409, "kill_switch", "Emergency stop is on");
    const s = strategyOr404(app, req.params.id);
    if (!s.enabled) throw new HttpError(409, "strategy_disabled", "Turn the strategy on first");
    const w = app.store.getWallet(s.walletId)!;
    const asset = req.body.asset === NATIVE ? NATIVE : normalizeAsset(w.chain, req.body.asset);
    const key = keyBuyer(app, req);
    const amount = await walletTurn(w.id, async () => {
      // Availability is read inside the turn: the request ahead of this one has already credited what it took.
      const source = (await fundingSources(app, s, asset)).find((f) => f.asset === asset);
      if (!source) throw new HttpError(400, "bad_asset", "Nothing of this asset can be spent by this strategy");
      const available = BigInt(source.available);
      const wanted = req.body.amount === "max" ? available : BigInt(req.body.amount);
      if (wanted <= 0n) throw new HttpError(400, "bad_amount", "Nothing available to add");
      if (wanted > available) throw new HttpError(400, "bad_amount", "More than is available on the wallet");
      const usd = key ? await keyBuyUsd(app, w.chain, asset, wanted) : 0;
      keyTransaction(app, req, () => {
        // Checked again: the balance and the price were waited for, and a closed strategy's wallet may be another's by now.
        const current = strategyOr404(app, s.id);
        if (isClosed(current)) throw new HttpError(409, "strategy_closed", "This strategy is closed", "Create a new strategy.");
        if (!current.enabled) throw new HttpError(409, "strategy_disabled", "Turn the strategy on first");
        if (current.walletId !== w.id) throw new HttpError(409, "strategy_changed", "The strategy moved to another wallet; nothing was added", "Try again.");
        assertStillFree(app, w, source);
        const id = randomUUID();
        app.store.addCredit({ id, strategyId: s.id, walletId: w.id, depositId: null, asset, amount: wanted.toString(), note: "From wallet balance" });
        takeFromScanGap(app.store, w.id, asset, wanted);
        if (key) countKeyFunding(app.store, id, { ...key, usd });
        auditKeyFunding(app, req, s, { walletId: w.id, asset, amount: wanted });
      });
      return wanted;
    });
    app.bus.log("info", "strategy.fund", `${s.name}: added wallet balance to the pot`, {
      strategyId: s.id,
      asset,
      amount: amount.toString(),
      by: req.principal?.kind ?? "unknown",
    });
    let executions = 0;
    let refused: string | null = null;
    if (req.body.runNow) {
      // The pot may hold more than what was just added, and more than the key may spend: then nothing is bought, and the money added stays.
      const ids = await app.scheduler.run(s, forcedBy(req), key).catch((err: unknown) => {
        if (!(err instanceof KeyBuyLimitError)) throw err;
        refused = `${err.message}. ${err.nextAction}`;
        return [] as string[];
      });
      executions = ids.length;
      if (executions) void app.executor.tick();
    }
    const after = app.store.getStrategy(s.id)!;
    return { added: amount.toString(), executions, waitingReason: executions ? null : (refused ?? app.scheduler.state(after).waitingReason ?? null) };
  });
}
