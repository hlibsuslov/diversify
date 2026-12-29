import { coinText } from "../engine/coin-text.ts";
import {
  CHAINS,
  CLOSE_CONFIRMATION,
  NATIVE,
  normalizeAsset,
  Strategy,
  StrategyClosePreview,
  StrategyCloseRequest,
  StrategyCloseResult,
} from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.ts";
import type { ExecutionRow, StrategyRow } from "../db/store.ts";
import { CloseError, archiveStrategy, assertLaneClose, closePreview, closeStrategy, isClosed } from "../engine/lifecycle.ts";
import { askedNow, assertAsAsked, keyBuyer } from "./funding.ts";
import { assertKeyReach } from "./key-reach.ts";
import { assertNotLookalike, HttpError, requireAdmin, requireOwner, type ZodApi } from "./request.ts";
import { getPrimary, isBlockedAddress } from "../engine/primary-wallet.ts";
import { isAllowedTransferDestination } from "../engine/address-book.ts";
import { queueWithdrawal } from "../engine/withdrawals.ts";
import { walletTurn } from "../lib/wallet-turn.ts";
import { transferFeeReserve } from "./fee-reserve.ts";
import { walletResiduals } from "../engine/residuals.ts";
import { queueConvert, resolveRecipient, type ResolvedRecipient } from "../engine/convert.ts";
import { asHttp as convertHttp } from "./convert-preview.ts";

/**
 * Strategy lifecycle: close (admin scope, confirmed by typing CLOSE_CONFIRMATION; sending the pot off the wallet, to the primary
 * wallet or an allowed address, is the owner's alone and sends exactly the strategy's pot; convert_send turns exactly that pot into one asset first, by the same buys as POST /api/convert/execute)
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
      const asked = askedNow(app);
      try {
        assertLaneClose(app.store, s, pot);
      } catch (err) {
        asHttp(err);
      }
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
      // Converting the pot: the asset and the recipient are checked before anything is closed, like a send's address.
      let conversion: Conversion | null = null;
      if (pot.action === "convert_send") {
        requireOwner(req, "converting a closed strategy's money and sending it off its wallet");
        const w = app.store.getWallet(s.walletId)!;
        const d = app.chains.get(s.chain);
        if (pot.asset !== NATIVE && !d.isValidAddress(pot.asset)) throw new HttpError(400, "bad_asset", `Invalid token address: ${pot.asset}`);
        const target = pot.asset === NATIVE ? NATIVE : normalizeAsset(s.chain, pot.asset);
        if (target !== NATIVE && !(await app.catalog.ensure(s.chain, target).catch(() => null))) {
          throw new HttpError(
            422,
            "unknown_token",
            "That asset couldn't be read on this network",
            "Check the address, or import the token first (import_token).",
          );
        }
        assertNotLookalike(s.chain, target);
        let recipient: ResolvedRecipient;
        try {
          recipient = resolveRecipient(app.store, w, pot.to, (a) => d.isValidAddress(a));
        } catch (err) {
          return convertHttp(err);
        }
        // A new address is confirmed with the master password, which a close doesn't ask for: add it to the address book first.
        if (recipient.kind === "new_address") {
          throw new HttpError(400, "not_in_address_book", "Send to an address-book address or one of your wallets", "Add it to the address book first.");
        }
        conversion = { recipient, target };
      }
      const finalBuys = pot.action === "final_investment" ? await lastBatch(app, req, s) : 0;
      // Closing and sending the pot off the wallet happen in the wallet's turn, like any withdrawal (ADR 0006): the transfers' network
      // fees must come out of the coin that is free before anything closes, never out of other strategies' money.
      const closeAndSend = async () => {
        const fees = to || conversion ? await requireCloseFees(app, s, to ?? conversion!) : null;
        if (to || conversion) assertAsAsked(app, asked, s.chain, to ?? conversion!.recipient.address);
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
          // Exactly what the close released from this strategy's pot (refunds of the unsigned buys it cancelled included), per asset:
          // never the wallet's whole balance, which other strategies on a shared wallet may own.
          for (const [asset, amount] of result.released) {
            if (amount <= 0n) continue;
            ids.push(
              queueWithdrawal(app.store, app.bus, w, {
                asset,
                amount: amount.toString(),
                to,
                groupId,
                idempotencyKey: `${groupId}:${asset}`,
                note: `closing strategy '${s.name}'`,
                mode: asked.mode,
                feeReserve: fees?.get(asset),
              }).id,
            );
          }
          withdrawals = { groupId, executionIds: ids };
          if (ids.length) void app.executor.tick();
        }
        const converted = conversion ? convertPot(app, s, conversion, result.released, fees!, asked.mode) : null;
        return { result, withdrawals, converted };
      };
      const { result, withdrawals, converted } = to || conversion ? await walletTurn(s.walletId, closeAndSend) : await closeAndSend();
      if (finalBuys) void app.executor.tick();
      const where =
        pot.action === "transfer"
          ? `transferred to '${app.store.getStrategy(pot.strategyId)?.name}'`
          : to
            ? `sent to ${to} (${withdrawals?.executionIds.length ?? 0} withdrawal(s))`
            : conversion
              ? `converted into ${pot.action === "convert_send" ? pot.asset : ""} (${converted?.executionIds.length ?? 0} buy(s)), ${conversion.recipient.same ? "kept on the wallet" : `sent to ${conversion.recipient.address}`}`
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
        conversion: converted,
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

/** One last batch of the basket, with the strategy's own rules; the close then waits for its buys. */
async function lastBatch(app: App, req: FastifyRequest, s: StrategyRow): Promise<number> {
  if (isClosed(s)) throw new HttpError(409, "already_closed", "This strategy is already closed");
  const ids = await app.scheduler.run(s, req.principal?.kind === "apikey" ? "agent" : "owner", keyBuyer(app, req));
  // Nothing else is waited for before a key's close: a key that ended or lost the strategy during the batch closes nothing.
  assertKeyReach(app, req);
  return ids.length;
}

/** The pot turned into `target` for `recipient`. */
interface Conversion {
  recipient: ResolvedRecipient;
  target: string;
}

/**
 * Queues the conversion of exactly what the close released from this strategy's pot (refunds of the unsigned buys it cancelled included),
 * per asset: nothing else of the wallet, which other strategies on a shared wallet may own. A pot asset that already is the target is sent
 * as it is; one that is to stay on this wallet stays.
 */
function convertPot(
  app: App,
  s: StrategyRow,
  { target, recipient }: Conversion,
  released: ReadonlyMap<string, bigint>,
  fees: ReadonlyMap<string, bigint>,
  mode: ExecutionRow["mode"],
): { groupId: string; executionIds: string[] } | null {
  const legs = [...released]
    .filter(([asset, amount]) => amount > 0n && !(asset === target && recipient.same))
    .map(([asset, amount]) => ({
      asset,
      amount,
      action: asset === target ? ("send" as const) : ("convert" as const),
      minOut: null,
      feeReserve: fees.get(asset) ?? null,
    }));
  if (!legs.length) return null;
  const groupId = `close:${s.id}`;
  const to = recipient.same ? null : recipient.address;
  const queued = queueConvert(
    app.store,
    app.bus,
    app.store.getWallet(s.walletId)!,
    { groupId, target, to, legs, slippageBps: 100, maxImpactBps: 500, maxFeePct: 2 },
    mode,
  );
  void app.executor.tick();
  return { groupId, executionIds: queued.executions.map((e) => e.id) };
}

/**
 * A close that sends the pot off the wallet queues one withdrawal per asset of the pot: their network fees are paid in the chain's
 * coin, out of what is free now (the pot's own coin is sent in full). 409 `fee_not_free` before anything is closed otherwise.
 * Of a conversion only what already is its target is a withdrawal.
 */
async function requireCloseFees(app: App, s: StrategyRow, goes: string | Conversion): Promise<Map<string, bigint>> {
  const w = app.store.getWallet(s.walletId)!;
  const assets = new Set(
    (
      app.store.db
        .prepare(
          "SELECT asset FROM credits WHERE strategy_id = ? AND wallet_id = ? AND batch_id IS NULL AND simulated = 0 UNION SELECT asset_in FROM executions WHERE strategy_id = ? AND wallet_id = ? AND status IN ('pending', 'quoted', 'held')",
        )
        .all(s.id, w.id, s.id, w.id) as { asset: string }[]
    ).map((r) => r.asset),
  );
  const fees = new Map<string, bigint>();
  for (const asset of assets) {
    if (typeof goes === "string") fees.set(asset, await transferFeeReserve(app, w, asset, goes));
    else if (asset === goes.target && !goes.recipient.same) fees.set(asset, await transferFeeReserve(app, w, asset, goes.recipient.address));
  }
  const need = [...fees.values()].reduce((sum, f) => sum + f, 0n);
  const coin = (await walletResiduals(app, w)).assets.find((a) => a.asset === NATIVE);
  const free = coin && BigInt(coin.free) > 0n ? BigInt(coin.free) : 0n;
  if (need > free) {
    throw new HttpError(
      409,
      "fee_not_free",
      `Sending the pot needs ${coinText(app.store, w.chain, NATIVE, need)} for network fees; only ${coinText(app.store, w.chain, NATIVE, free)} of it is free on the wallet`,
      "Top up the wallet's coin, or keep the pot on the wallet.",
    );
  }
  return fees;
}
