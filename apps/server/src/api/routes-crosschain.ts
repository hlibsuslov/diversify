import {
  BRIDGE_STATES,
  BRIDGE_TERMINAL,
  BridgeCapabilities,
  BridgeOp,
  BridgeOpApprove,
  BridgeOpCreate,
  BridgeOpList,
  BridgeOpRequote,
  BridgeOpResolve,
  CrossChainPreview,
  CrossChainPreviewRequest,
  LanePreview,
  LanePreviewRequest,
  previewLanes,
} from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { getBridgeOp, listBridgeOps, publicBridgeOp, usualTransferSec } from "../db/bridge-store.ts";
import { BridgeError } from "../engine/bridge.ts";
import { approveLaneProposal, LaneApprovalError } from "../engine/lane-approval.ts";
import { laneRoutesNow } from "../engine/lane-route-gas.ts";
import { laneCapUsage } from "../engine/lane-waits.ts";
import { PreviewError, previewCrossChain } from "../engine/crosschain.ts";
import { HttpError, requireOwner, type ZodApi } from "./request.ts";
import { walletResiduals } from "../engine/residuals.ts";

const Id = z.object({ id: z.string().min(1).max(100) });

/** A bridge refusal as an HTTP answer: what the caller can fix is a 400, what the state forbids is a 409. */
function asHttp(err: unknown): never {
  if (err instanceof BridgeError) {
    const status =
      err.code === "not_found"
        ? 404
        : ["bad_state", "plan_changed", "cross_chain_disabled", "not_live", "not_executable_yet", "not_free"].includes(err.code)
          ? 409
          : 400;
    throw new HttpError(status, err.code, err.message, err.nextAction);
  }
  if (err instanceof PreviewError) throw new HttpError(err.code === "not_found" ? 404 : 400, err.code, err.message, err.nextAction);
  throw err;
}

/**
 * Cross-chain: a read-only route planner, and bridge operations (USDC through CCTP) that the owner creates and approves.
 *
 *   GET  /api/crosschain/capabilities          what can be bridged between which chains, and what stops a pair
 *   POST /api/crosschain/preview               compare routes for putting money into an asset (read-only, any key scope)
 *   POST /api/crosschain/lanes/preview         split a deposit over a basket's chains, price each move (read-only, any key scope)
 *   GET  /api/crosschain/bridges[/:id]         bridge operations and where each stands
 *   POST /api/crosschain/bridges               plan a transfer (owner only; needs Settings > Cross-chain on)
 *   POST /api/crosschain/bridges/:id/approve   approve that exact plan, or a strategy's proposed lane transfer (owner only, ADR 0005)
 *   POST /api/crosschain/bridges/:id/cancel    stop one that has sent nothing (owner only)
 *   POST /api/crosschain/bridges/:id/resume    continue after a recovery stop (owner only)
 *   POST /api/crosschain/bridges/:id/resolve   say what became of a lane transfer that stopped for the owner (owner only)
 *   POST /api/crosschain/bridges/:id/requote   buy again after a stale or failed purchase, or keep the USDC (owner only)
 */
export function registerCrossChainRoutes(r: ZodApi, app: App): void {
  r.get("/api/crosschain/capabilities", { schema: { response: { 200: BridgeCapabilities } } }, async () => ({
    ...app.bridge.capabilities(),
    laneUsage: laneCapUsage(app.store, Date.now()),
  }));

  // Each answer reads fees from the chains and from Circle (40 requests a second, then five minutes of refusals): bounded.
  r.post(
    "/api/crosschain/preview",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } }, schema: { body: CrossChainPreviewRequest, response: { 200: CrossChainPreview } } },
    async (req) => {
      try {
        return await previewCrossChain(
          { store: app.store, chains: app.chains, prices: app.prices, adapter: app.bridgeAdapter, residuals: (w) => walletResiduals(app, w) },
          req.body,
        );
      } catch (err) {
        return asHttp(err);
      }
    },
  );

  // Arithmetic over the route model (packages/shared/src/lane-routes.ts) at the network fees the engine reads anyway: no provider is asked.
  r.post("/api/crosschain/lanes/preview", { schema: { body: LanePreviewRequest, response: { 200: LanePreview } } }, async (req) => {
    for (const c of [req.body.deposit.chain, ...req.body.shares.map((s) => s.chain)])
      if (!app.chains.enabled(c)) throw new HttpError(400, "chain_disabled", `${c} is disabled on this server`, "Enable it with DIVERSIFY_CHAINS.");
    try {
      const of = [req.body.deposit.chain, ...req.body.shares.map((s) => s.chain)];
      return previewLanes(req.body, await laneRoutesNow(app.chains, of), app.store.getSettings().crossChain.maxBridgeFeePct);
    } catch (err) {
      throw new HttpError(400, "bad_shares", err instanceof Error ? err.message : String(err), "Give each chain once, 100% in all.");
    }
  });

  // Filters apply before the list's row cap, so an old operation still open is never cut off by newer finished ones.
  const ListQuery = z.object({ open: z.enum(["true", "false"]).optional(), strategyId: z.string().min(1).max(100).optional() });
  r.get("/api/crosschain/bridges", { schema: { querystring: ListQuery, response: { 200: BridgeOpList } } }, async (req) => {
    const usual = new Map<string, number | null>(); // one read per route, not per transfer
    return listBridgeOps(app.store, {
      ...(req.query.open === "true" ? { states: BRIDGE_STATES.filter((s) => !BRIDGE_TERMINAL.includes(s)) } : {}),
      ...(req.query.strategyId ? { strategyId: req.query.strategyId } : {}),
    }).map((op) => {
      const view = publicBridgeOp(app.store, op);
      if (op.kind !== "lane") return view;
      const route = `${op.sourceChain}>${op.destChain}`;
      if (!usual.has(route)) usual.set(route, usualTransferSec(app.store, op.sourceChain, op.destChain));
      return { ...view, usualSec: usual.get(route) ?? undefined };
    });
  });

  r.get("/api/crosschain/bridges/:id", { schema: { params: Id, response: { 200: BridgeOp } } }, async (req) => {
    const op = getBridgeOp(app.store, req.params.id);
    if (!op) throw new HttpError(404, "not_found", "Bridge operation not found", "List them with GET /api/crosschain/bridges.");
    return publicBridgeOp(app.store, op);
  });

  const who = (req: Parameters<typeof requireOwner>[0]) => req.principal?.address ?? "local";

  r.post("/api/crosschain/bridges", { schema: { body: BridgeOpCreate, response: { 200: BridgeOp } } }, async (req) => {
    requireOwner(req, "planning a bridge");
    try {
      return publicBridgeOp(app.store, await app.bridge.create(req.body, who(req)));
    } catch (err) {
      return asHttp(err);
    }
  });

  r.post("/api/crosschain/bridges/:id/approve", { schema: { params: Id, body: BridgeOpApprove, response: { 200: BridgeOp } } }, async (req) => {
    requireOwner(req, "approving a bridge");
    // A lane transfer's money is already set aside by its credits: its approval is the strategy's, recorded once (ADR 0005).
    if (getBridgeOp(app.store, req.params.id)?.kind === "lane") {
      try {
        return publicBridgeOp(app.store, await approveLaneProposal(app, req.params.id, req.body.planHash, who(req), req.ip));
      } catch (err) {
        if (err instanceof LaneApprovalError) throw new HttpError(err.status, err.code, err.message);
        throw err;
      } finally {
        // Approved: the strategy's other transfers may start. Ended (a stale quote, changed limits): its money is owed again, and a
        // fresh proposal follows. Either way now, not at the funder's next tick.
        app.laneFunder.wake();
      }
    }
    try {
      return publicBridgeOp(app.store, await app.bridge.approve(req.params.id, req.body.planHash, who(req)));
    } catch (err) {
      return asHttp(err);
    }
  });

  r.post("/api/crosschain/bridges/:id/cancel", { schema: { params: Id, response: { 200: BridgeOp } } }, async (req) => {
    requireOwner(req, "cancelling a bridge");
    try {
      const op = app.bridge.cancel(req.params.id, who(req));
      // The money of a lane transfer the owner cancelled, or said "Not now" to, is owed again: the books are settled now.
      if (op.kind === "lane") app.laneFunder.wake();
      return publicBridgeOp(app.store, op);
    } catch (err) {
      return asHttp(err);
    }
  });

  r.post("/api/crosschain/bridges/:id/resume", { schema: { params: Id, response: { 200: BridgeOp } } }, async (req) => {
    requireOwner(req, "resuming a bridge");
    try {
      return publicBridgeOp(app.store, app.bridge.resume(req.params.id, who(req)));
    } catch (err) {
      return asHttp(err);
    }
  });

  r.post("/api/crosschain/bridges/:id/resolve", { schema: { params: Id, body: BridgeOpResolve, response: { 200: BridgeOp } } }, async (req) => {
    requireOwner(req, "settling a lane transfer by hand");
    try {
      return publicBridgeOp(app.store, app.bridge.resolveLane(req.params.id, req.body, who(req)));
    } catch (err) {
      return asHttp(err);
    }
  });

  r.post("/api/crosschain/bridges/:id/requote", { schema: { params: Id, body: BridgeOpRequote, response: { 200: BridgeOp } } }, async (req) => {
    requireOwner(req, "re-quoting a bridge's purchase");
    try {
      return publicBridgeOp(app.store, app.bridge.requote(req.params.id, req.body, who(req)));
    } catch (err) {
      return asHttp(err);
    }
  });
}
