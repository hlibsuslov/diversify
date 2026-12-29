import { BasketChange, DEFAULT_EXECUTION_MODE, Strategy, StrategyCreate, type StrategyInput, StrategyUpdate } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import type { StrategyRow } from "../db/store.ts";
import { HttpError, requireAdmin, requireOwner, type ZodApi } from "./request.ts";
import { returnRemovedLegs } from "../engine/basket-edit.ts";
import { expectPickUp, pickUpMissed, switchOn } from "../engine/switch-on.ts";
import { openLeases } from "../db/lease-store.ts";
import { releaseStrandedReservations, movesOffOnNewChain, switchLaneTransfers, strategyChains } from "../engine/lanes.ts";
import { isClosed } from "../engine/lifecycle.ts";
import { removeStrategy } from "../engine/removal.ts";
import { creationByKey, keyTransaction } from "./key-reach.ts";
import { registerLifecycleRoutes } from "./routes-lifecycle.ts";
import { registerReplanRoutes, replanAfterChange } from "./routes-replan.ts";
import { registerPricingRoutes, releaseStaleHolds } from "./routes-pricing.ts";
import { configFingerprint, configVersion } from "../engine/replan.ts";
import {
  assertMayErase,
  strategyOr404,
  basketIdsOf,
  chainFor,
  validateStrategy,
  describeDestination,
  saveFacts,
  normalize,
  promisedBy,
  assertNotOverAllocated,
  overAllocated,
  ensureLanes,
  freeWallet,
  logMovesOff,
} from "./strategy-rules.ts";
import { view } from "./strategy-view.ts";
import { registerGasRoutes } from "./routes-gas.ts";
import { registerAnalyticsRoutes } from "./routes-analytics.ts";
import { registerBatchPreviewRoutes } from "./routes-batch-preview.ts";
import { registerStrategyFundingRoutes } from "./routes-strategy-funding.ts";
import { registerDepositSplitRoute } from "./routes-deposit-split.ts";
import { registerBasketRoutes } from "./routes-baskets.ts";

const Ok = z.object({ ok: z.literal(true) });
const IdParam = z.object({ id: z.string() });

/** An edit that doesn't name the execution mode, the retry time, the wait for a cheaper network fee or the deposit chains leaves them as they are. */
const keptUnnamed = (body: Partial<Pick<StrategyUpdate, "executionMode" | "retryMinutes" | "gasWaitHours" | "depositChains">>, existing: StrategyRow) => ({
  executionMode: body.executionMode ?? existing.executionMode,
  retryMinutes: body.retryMinutes ?? existing.retryMinutes,
  gasWaitHours: body.gasWaitHours ?? existing.gasWaitHours,
  depositChains: body.depositChains ?? existing.depositChains,
});

/**
 * Strategies (when and how to buy), and the routes around them in the order they are registered: baskets (routes-baskets.ts), a deposit's
 * split, closing, replanning, pricing, the pot's money, the batch before it happens, gas and analytics.
 */
/** What an edit asks for, with what it leaves out as the strategy has it. */
function editOf(sent: StrategyInput, existing: StrategyRow): StrategyInput {
  const kept = { ...sent, ...keptUnnamed(sent, existing) };
  // A client that sends the strategy back with only the older stock rules changed (tradingHours, closedMarket) means those: the policy
  // it echoes is the old one, so it is read from the rules. A policy that differs from the saved one is the client's choice and wins.
  const rulesEdited = sent.stockRules.tradingHours !== existing.stockRules.tradingHours || sent.stockRules.closedMarket !== existing.stockRules.closedMarket;
  const { pricingPolicy: echoed, ...unpolicied } = kept;
  return rulesEdited && echoed === existing.pricingPolicy ? unpolicied : kept;
}

export function registerStrategyRoutes(r: ZodApi, app: App): void {
  registerBasketRoutes(r, app);

  r.get("/api/strategies", { schema: { response: { 200: z.array(Strategy) } } }, async () => Promise.all(app.store.listStrategies().map((s) => view(app, s))));

  r.get("/api/strategies/:id", { schema: { params: IdParam, response: { 200: Strategy } } }, async (req) => view(app, strategyOr404(app, req.params.id)));

  registerDepositSplitRoute(r, app);

  // Whether the client named a pricing policy, itself or in the older stock rules (tradingHours): read from the body as sent,
  // since the schema fills tradingHours in when it is left out.
  const namesPolicy = new WeakSet<object>();
  r.post(
    "/api/strategies",
    {
      schema: { body: StrategyCreate, response: { 200: Strategy } },
      preValidation: async (req) => {
        const raw = req.body as { pricingPolicy?: unknown; stockRules?: { tradingHours?: unknown } } | null;
        if (raw && (raw.pricingPolicy !== undefined || raw.stockRules?.tradingHours !== undefined)) namesPolicy.add(req);
      },
    },
    async (req) => {
      requireAdmin(req);
      // A new strategy starts on the adaptive mode and on the owner's default pricing policy (Settings › Buying; ANY_TIME_DEX until
      // changed) unless it asks for others (older ones keep what they always did). The default is filled in before the checks, so a
      // default that needs a premium limit is refused without one like a named policy is.
      const { laneTransfers, shareWallet, laneWallets, ...given } = req.body;
      if (laneTransfers) requireOwner(req, "creating a strategy with moves between chains on");
      const body = namesPolicy.has(req) ? given : { ...given, pricingPolicy: app.store.getSettings().defaultPricingPolicy };
      const { facts, assertDestination } = await saveFacts(app, req, strategyChains(app.store, { ...body, chain: chainFor(app, body) }));
      // Nothing waits from here to the commit: the wallet that is free now is still free when it is leased.
      const chain = validateStrategy(app, body);
      assertDestination(chain, { mode: "hold" }, body.destination);
      const s = creationByKey(app, req, () => {
        const walletId = body.walletId ?? freeWallet(app, chain, body, facts);
        if (shareWallet === false && openLeases(app.store.db, walletId).length > 0)
          throw new HttpError(409, "wallet_in_use", "Another strategy has this wallet now", "Leave the choice to the engine, or share the wallet.");
        const saved = app.store.saveStrategy(
          null,
          chain,
          normalize(chain, { ...body, walletId, executionMode: body.executionMode ?? DEFAULT_EXECUTION_MODE }),
          laneTransfers,
          facts.from.get(chain),
        );
        ensureLanes(app, saved, facts, laneWallets);
        assertNotOverAllocated(app, saved);
        return saved;
      });
      app.bus.log(
        "info",
        "strategies",
        `Strategy '${s.name}' created (${s.enabled ? "enabled" : "disabled"}${laneTransfers ? ", moves between chains on" : ""})`,
      );
      return view(app, s);
    },
  );

  r.put("/api/strategies/:id", { schema: { params: IdParam, body: StrategyUpdate, response: { 200: Strategy } } }, async (req) => {
    requireAdmin(req);
    const { laneWallets, ...sent } = req.body;
    const editable = (): StrategyRow => {
      const s = strategyOr404(app, req.params.id);
      if (isClosed(s)) throw new HttpError(409, "strategy_closed", "This strategy is closed: it can't be changed", "Create a new strategy.");
      return s;
    };
    const seen = editable();
    const leased = [seen.chain, ...app.store.lanesOf(seen).map((l) => l.chain)];
    const wanted = strategyChains(app.store, { ...sent, chain: chainFor(app, sent), depositChains: sent.depositChains ?? seen.depositChains });
    const added = wanted.filter((c) => req.body.walletId !== seen.walletId || !leased.includes(c));
    const { facts, assertDestination } = await saveFacts(app, req, added);
    // Read again: it may have been closed or edited while the network answered. Nothing waits from here to the commit.
    const existing = editable();
    const body = editOf(sent, existing);
    const chain = validateStrategy(app, body, existing);
    assertDestination(chain, existing.destination, body.destination);
    // Where a strategy's buys are paid from decides who sends to a forward destination: moving it to another wallet is the owner's call too.
    if (body.walletId !== existing.walletId && (existing.destination.mode === "forward" || body.destination.mode === "forward")) {
      requireOwner(req, "only the owner can move a strategy that forwards to a destination to another wallet");
    }
    // The pot, the open trades and every number in the statistics belong to the address the strategy runs on.
    if (body.walletId !== existing.walletId && app.store.strategyHasHistory(existing.id)) {
      throw new HttpError(
        409,
        "wallet_locked",
        "This strategy already has deposits or trades on its address, so it can't move to another one. Create a new strategy for that address; this one keeps its history.",
      );
    }
    // An edit that names neither the catch-up speed nor its older form leaves the split as it is.
    const speed = body.catchUpBps === undefined && body.rebalance === undefined ? { catchUpBps: existing.catchUpBps } : {};
    const before = configVersion(app.store, existing).fingerprint;
    // Its lanes follow the wallet it started on: a strategy with lanes keeps it, like one with history.
    if (body.walletId !== existing.walletId && app.store.lanesOf(existing).length > 0)
      throw new HttpError(
        409,
        "wallet_locked",
        "This strategy has a wallet on each of its chains, so it can't move to another address",
        "Create a new strategy for that address.",
      );
    let movesOff = false;
    const s = keyTransaction(app, req, () => {
      editable();
      const chainsBefore = strategyChains(app.store, existing);
      const promised = promisedBy(app, existing);
      const saved = app.store.saveStrategy(req.params.id, chain, normalize(chain, { ...body, ...speed }), undefined, facts.from.get(chain));
      ensureLanes(app, saved, facts, laneWallets);
      assertNotOverAllocated(app, saved, promised);
      if (saved.enabled && !existing.enabled) expectPickUp(app.store, saved.id);
      movesOff = movesOffOnNewChain(app.store, saved.id, chainsBefore);
      if (!movesOff) releaseStrandedReservations(app.store, saved);
      return app.store.getStrategy(saved.id)!;
    });
    if (movesOff) logMovesOff(app, req, s);
    app.bus.log("info", "strategies", `Strategy '${s.name}' updated`);
    const oldDest = describeDestination(existing.destination);
    const newDest = describeDestination(s.destination);
    // Buys planned before the edit keep the recipient and policy they were planned with.
    if (oldDest !== newDest)
      app.bus.log("warn", "strategies", `Strategy '${s.name}' delivery changed: ${oldDest} → ${newDest}`, {
        strategyId: s.id,
        by: req.principal?.kind ?? "unknown",
      });
    const was = basketIdsOf(existing.allocation);
    const now = basketIdsOf(s.allocation);
    if (was.join() !== now.join()) {
      const returned = returnRemovedLegs(app.store, app.bus, s).length;
      const names = (ids: string[]) => ids.map((id) => app.store.basketRecord(id)?.name ?? "deleted basket").join(", ");
      app.bus.log(
        "info",
        "strategies",
        `Strategy '${s.name}' now buys ${names(now)} (was ${names(was)})${returned ? `; ${returned} unsigned buy${returned > 1 ? "s" : ""} returned to the pot` : ""}`,
        { strategyId: s.id, from: was, to: now, returnedBuys: returned },
      );
      if (returned) void app.scheduler.tick();
    }
    // A change of what a plan depends on (basket, weights, how many tokens a batch buys, price and session rules, fees, DEX,
    // wallet, destination) retires the plans made before it; a new name or schedule changes nothing (replan.ts).
    if (configFingerprint(app.store, s) !== before) replanAfterChange(app, s, "a change of its configuration");
    // Tokens set aside under the old stock pricing rules are looked at again now, not at the old rules' next check.
    releaseStaleHolds(app, existing, s);
    if (s.enabled && !existing.enabled) await pickUpMissed(app, s.id);
    return { ...(await view(app, app.store.getStrategy(s.id)!)), ...(movesOff ? { movesTurnedOff: [{ strategyId: s.id, name: s.name }] } : {}) };
  });

  /** Edits of the baskets a strategy buys, newest first: the story behind holdings that differ from today's targets. */
  r.get(
    "/api/strategies/:id/basket-changes",
    {
      schema: {
        params: IdParam,
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }),
        response: { 200: z.array(BasketChange) },
      },
    },
    async (req) => {
      const s = strategyOr404(app, req.params.id);
      return app.store.basketChanges(basketIdsOf(s.allocation), s.chain, req.query.limit);
    },
  );

  // strict: enabling or disabling is all this takes. A body that also carries a destination is refused, never silently half-applied.
  r.patch("/api/strategies/:id", { schema: { params: IdParam, body: z.strictObject({ enabled: z.boolean() }), response: { 200: Strategy } } }, async (req) => {
    const s = strategyOr404(app, req.params.id);
    if (isClosed(s)) throw new HttpError(409, "strategy_closed", "This strategy is closed: it can't be turned on again", "Create a new strategy.");
    const turnsOn = req.body.enabled && !s.enabled;
    const refused = turnsOn ? switchOn(app.store, s) : null;
    if (refused?.refused === "over_allocated") throw overAllocated(refused.over);
    if (!turnsOn) app.store.setStrategyEnabled(s.id, req.body.enabled);
    app.bus.log("info", "strategies", `Strategy '${s.name}' ${req.body.enabled ? "enabled" : "disabled"}`);
    if (turnsOn) await pickUpMissed(app, s.id);
    return view(app, app.store.getStrategy(s.id)!);
  });

  // "Moves between chains" for one strategy (ADR 0005): the owner's switch, like the global ones; never an API key of any scope.
  r.patch(
    "/api/strategies/:id/lane-transfers",
    { schema: { params: IdParam, body: z.strictObject({ on: z.boolean() }), response: { 200: Strategy } } },
    async (req) => {
      requireOwner(req, "switching a strategy's moves between chains");
      const s = strategyOr404(app, req.params.id);
      if (s.laneTransfers !== req.body.on) {
        const { freed } = switchLaneTransfers(app.store, s.id, req.body.on);
        app.bus.log("warn", "strategy.lane_transfers", `Moves between chains of '${s.name}' turned ${req.body.on ? "ON" : "off"}`, {
          by: req.principal?.address ?? "local",
          ip: req.ip,
          strategyId: s.id,
          before: s.laneTransfers,
          after: req.body.on,
          freed,
        });
      }
      return view(app, app.store.getStrategy(s.id)!);
    },
  );

  r.delete("/api/strategies/:id", { schema: { params: IdParam, response: { 200: Ok } } }, async (req) => {
    requireAdmin(req);
    const s = strategyOr404(app, req.params.id);
    assertMayErase(app, req, app.store.strategyHasHistory(s.id));
    const { erased } = removeStrategy(app.store, s);
    if (erased !== null) app.bus.log("warn", "strategies", `Strategy '${s.name}' deleted${erased ? "; its history was erased" : ""}`);
    return { ok: true as const };
  });

  registerLifecycleRoutes(r, app, async (id) => view(app, strategyOr404(app, id)));
  registerReplanRoutes(r, app);
  registerPricingRoutes(r, app);
  registerStrategyFundingRoutes(r, app);
  registerBatchPreviewRoutes(r, app);
  registerGasRoutes(r, app);
  registerAnalyticsRoutes(r, app);
}
