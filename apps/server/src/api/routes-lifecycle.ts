import { CHAINS, CLOSE_CONFIRMATION, normalizeAsset, Strategy, StrategyClosePreview, StrategyCloseRequest, StrategyCloseResult } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { CloseError, archiveStrategy, closePreview, closeStrategy, isClosed } from "../engine/lifecycle.ts";
import { HttpError, requireAdmin, requireOwner, type ZodApi } from "./http.ts";
import { getPrimary, isBlockedAddress } from "../engine/primary-wallet.ts";
import { isAllowedTransferDestination } from "../engine/address-book.ts";
import { queueWithdrawal } from "../engine/withdrawals.ts";

/**
 * Strategy lifecycle: close (admin scope, confirmed by typing CLOSE_CONFIRMATION; sending the pot off the wallet, to the primary
 * wallet or an allowed address, is the owner's alone and sends exactly the strategy's pot)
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
        response: { 200: StrategyCloseResult },
      },
    },
    async (req) => {
      requireAdmin(req);
      if (req.body.confirm !== CLOSE_CONFIRMATION) {
        throw new HttpError(400, "confirmation_required", `Type ${CLOSE_CONFIRMATION} to close the strategy`, `Send confirm: "${CLOSE_CONFIRMATION}".`);
      }
      const s = strategyOr404(req.params.id);
      const pot = req.body.pot;
      // Sending the pot off the wallet is a withdrawal: the owner's alone, to the primary wallet or an allowed recipient.
      let to: string | null = null;
      if (pot.action === "return_primary" || pot.action === "send") {
        requireOwner(req, "sending a closed strategy's money off its wallet");
        if (pot.action === "return_primary") {
          const primary = getPrimary(app.store, s.chain);
          if (!primary)
            throw new HttpError(
              409,
              "no_primary_wallet",
              `No primary wallet on ${CHAINS[s.chain].name}`,
              "Set one (PUT /api/primary-wallets/:chain), or keep the funds on the wallet.",
            );
          to = primary.address;
        } else {
          to = normalizeAsset(s.chain, pot.to);
          if (!app.chains.get(s.chain).isValidAddress(to)) throw new HttpError(400, "bad_address", "Invalid address for this network");
          if (isBlockedAddress(s.chain, to)) throw new HttpError(400, "blocked_address", "That is a zero, burn or system address");
          if (!isAllowedTransferDestination(app.store, s.chain, to)) {
            throw new HttpError(400, "not_in_address_book", "Send to an address-book address or one of your wallets", "Add it to the address book first.");
          }
        }
        const w = app.store.getWallet(s.walletId)!;
        if (normalizeAsset(s.chain, w.address) === to) throw new HttpError(400, "same_wallet", "That is the strategy's own wallet: keep the funds instead");
      }
      // What this strategy's pot holds now, per asset (real money only): exactly what is sent, never the wallet's whole balance.
      const share = new Map<string, bigint>();
      for (const c of app.store.openCredits(s.id)) if (!c.simulated) share.set(c.asset, (share.get(c.asset) ?? 0n) + BigInt(c.amount));
      let finalBuys = 0;
      if (pot.action === "final_investment") {
        if (isClosed(s)) throw new HttpError(409, "already_closed", "This strategy is already closed");
        // One last batch of the basket, with the strategy's own rules; the close then waits for its buys.
        finalBuys = (await app.scheduler.run(s, req.principal?.kind === "apikey" ? "agent" : "owner")).length;
      }
      const result = (() => {
        try {
          return closeStrategy(app.store, s, pot, { keepUnsigned: pot.action === "final_investment" });
        } catch (err) {
          return asHttp(err);
        }
      })();
      let withdrawals: { groupId: string; executionIds: string[] } | null = null;
      if (to) {
        const w = app.store.getWallet(s.walletId)!;
        const groupId = `close:${s.id}`;
        const ids: string[] = [];
        for (const [asset, amount] of share) {
          if (amount <= 0n) continue;
          ids.push(
            queueWithdrawal(app.store, app.bus, w, {
              asset,
              amount: amount.toString(),
              to,
              groupId,
              idempotencyKey: `${groupId}:${asset}`,
              note: `closing strategy '${s.name}'`,
              mode: app.store.getSettings().tradingMode,
            }).id,
          );
        }
        withdrawals = { groupId, executionIds: ids };
        if (ids.length) void app.executor.tick();
      }
      if (finalBuys) void app.executor.tick();
      const where =
        pot.action === "transfer"
          ? `transferred to '${app.store.getStrategy(pot.strategyId)?.name}'`
          : to
            ? `sent to ${to} (${withdrawals?.executionIds.length ?? 0} withdrawal(s))`
            : pot.action === "final_investment"
              ? `spent on a last batch (${finalBuys} buy(s)), the rest released`
              : "released to the wallet";
      app.bus.log(
        "info",
        "strategies",
        `Strategy '${s.name}' closed: ${result.cancelled} unsigned buy${result.cancelled === 1 ? "" : "s"} cancelled, pot ${where}, ${result.lifecycle === "archived" ? "archived" : "waiting for buys already sent to settle"}`,
        { strategyId: s.id, ...(withdrawals ? { groupId: withdrawals.groupId } : {}) },
      );
      return {
        strategy: await view(s.id),
        cancelled: result.cancelled,
        moved: result.moved,
        supersededRuns: result.supersededRuns,
        withdrawals,
        ...(pot.action === "final_investment" ? { finalBuys } : {}),
      };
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
