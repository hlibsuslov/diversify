import { randomUUID } from "node:crypto";
import { CHAINS, ConvertExecuteRequest, ConvertPreview, ConvertRequest, ConvertResult } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { BOOK_KEY, addressBook } from "../engine/address-book.ts";
import { convertResult, planHashHolds, queueConvert, resolveRecipient, type ResolvedRecipient } from "../engine/convert.ts";
import { asHttp, planConvert } from "./convert-preview.ts";
import { HttpError, requireOwner, type ZodApi } from "./http.ts";
import { walletTurn } from "./funding.ts";

/**
 * Convert and send (packages/shared/src/convert.ts): the owner turns selected free balances of a wallet into ONE asset and has it
 * delivered to a chosen recipient, using the engine's own manual buy, direct delivery and forward.
 *
 *   POST /api/convert/preview   per input the quote, impact, fees, reference deviation and the executor's checks; whether the recipient
 *                               can receive; and, when everything passes, the bounds and hash a confirmation covers. Nothing moves;
 *                               an API key may read it (an agent previews, the owner executes).
 *   POST /api/convert/execute   owner only: the previewed plan within its bounds, else 409 plan_changed; one group of buys, one per
 *                               input, each with an idempotency key; a recipient that is new needs the master password
 *   GET  /api/convert/:groupId  how the operation went, per input
 *
 * Closing a strategy with the pot action convert_send queues the same buys for exactly the pot it released (routes-lifecycle.ts).
 */
export function registerConvertRoutes(r: ZodApi, app: App): void {
  r.post(
    "/api/convert/preview",
    { schema: { body: ConvertRequest, response: { 200: ConvertPreview } } },
    async (req) => (await planConvert(app, req.body)).view,
  );

  r.post("/api/convert/execute", { schema: { body: ConvertExecuteRequest, response: { 200: ConvertResult } } }, async (req) => {
    requireOwner(req, "converting a wallet's balances and sending the result");
    const { groupId, confirm: _confirm, acknowledgeLive, confirmNewAddress, ...confirmation } = req.body;
    const w = app.store.getWallet(confirmation.walletId);
    if (!w) throw new HttpError(404, "not_found", "Wallet not found", "List wallets (list_wallets) for valid ids.");

    // The same operation again (a second click, a retried request): what it first created, nothing new.
    const again = convertResult(app.store, groupId, true);
    if (again) {
      if (again.walletId !== w.id) throw new HttpError(409, "group_exists", "That operation id belongs to another wallet", "Use a new operation id.");
      return again;
    }

    const { bounds } = confirmation;
    if (!planHashHolds(confirmation)) {
      throw new HttpError(409, "plan_mismatch", "The confirmation is not the plan that was previewed", "Preview again and confirm the plan as it is returned.");
    }
    if (Date.parse(bounds.expiresAt) <= Date.now()) {
      throw new HttpError(409, "plan_expired", "The previewed plan has expired: quotes move", "Preview again and confirm within a few minutes.");
    }
    const settings = app.store.getSettings();
    if (settings.killSwitch) throw new HttpError(409, "kill_switch", "The emergency stop is on", "Turn it off, then preview again.");
    if (bounds.mode === "live" && acknowledgeLive !== true) {
      throw new HttpError(
        409,
        "live_not_acknowledged",
        "This moves real funds (live mode)",
        "Confirm again with acknowledgeLive: true once you agree to a live operation.",
      );
    }
    if ((w.chain === "mock" || bounds.mode === "live") && !app.vault.unlocked) {
      throw new HttpError(423, "vault_locked", "The vault is locked: the buys can't be signed", "Unlock the vault; the plan stays valid until it expires.");
    }

    // Where it goes, as the server resolves it now. A new address is the owner's call with the master password, like a withdrawal.
    const d = app.chains.get(w.chain);
    let recipient: ResolvedRecipient;
    try {
      recipient = resolveRecipient(app.store, w, confirmation.to, (a) => d.isValidAddress(a));
    } catch (err) {
      return asHttp(err);
    }
    if (recipient.kind === "new_address") {
      if (!confirmNewAddress) {
        throw new HttpError(
          400,
          "not_in_address_book",
          `${recipient.address} is neither in the address book nor one of your wallets on ${CHAINS[w.chain].name}`,
          "Confirm the new address with the master password and a name (confirmNewAddress), or add it to the address book first.",
        );
      }
      await app.passwords.check(
        req,
        () => app.vault.verifyPassword(confirmNewAddress.password),
        (err) => {
          app.bus.log("warn", "convert", "Convert and send to a new address refused: wrong master password");
          return new HttpError(403, "bad_password", err instanceof Error ? err.message : "Wrong master password");
        },
      );
    }

    const queued = await walletTurn(w.id, async () => {
      // Quoted again inside the wallet's turn, with the free balance read in it: what another request already took is counted.
      const plan = await planConvert(app, {
        walletId: w.id,
        asset: confirmation.asset,
        to: confirmation.to,
        inputs: confirmation.inputs,
        slippageBps: confirmation.slippageBps,
        maxImpactBps: confirmation.maxImpactBps,
        maxFeePct: confirmation.maxFeePct,
      });
      const changed = (why: string): never => {
        throw new HttpError(409, "plan_changed", `The previewed plan no longer holds: ${why}`, "Preview again and confirm the new plan.");
      };
      if (plan.view.mode !== bounds.mode) changed(`trading mode is now ${plan.view.mode}, the plan was previewed for ${bounds.mode}`);
      if (plan.recipient.address !== bounds.recipient) changed("the recipient is now a different address");
      const floors = new Map(bounds.minOut.map((m) => [m.asset, BigInt(m.amount)]));
      for (const leg of plan.view.legs) {
        const name = leg.symbol ?? leg.asset;
        if (!leg.check.ok) changed(`${name}: ${leg.check.reason ?? leg.check.code ?? "refused"}`);
        const floor = floors.get(leg.asset);
        // What the transaction would guarantee now, against the minimum the owner confirmed.
        if (floor !== undefined && leg.quote && BigInt(leg.quote.minOut) < floor) {
          changed(`${name} would now guarantee ${leg.quote.minOut} instead of at least ${floor} (base units)`);
        }
      }
      const first = plan.view.blockers[0];
      if (first) changed(first.message);
      if (!plan.view.recipient.canReceive.ok) changed(plan.view.recipient.canReceive.reason ?? "the recipient can't receive it");
      const fees = plan.view.totals.feesUsd;
      // A confirmed fee limit that can't be checked now (no fee estimate in dollars) doesn't hold either.
      if (bounds.maxFeesUsd !== null && fees === null) changed("the network fees can't be valued right now");
      if (bounds.maxFeesUsd !== null && fees !== null && fees > bounds.maxFeesUsd) {
        changed(`network fees are now about $${fees.toFixed(4)}, over the confirmed $${bounds.maxFeesUsd.toFixed(4)}`);
      }
      // A new recipient is written down before anything is queued for it: the engine pays only the address book and one's own wallets.
      if (recipient.kind === "new_address" && confirmNewAddress) {
        const book = addressBook(app.store);
        if (!book.some((e) => e.chain === w.chain && e.address === recipient.address)) {
          app.store.setKv(BOOK_KEY, [
            ...book,
            { id: randomUUID(), chain: w.chain, address: recipient.address, label: confirmNewAddress.saveAs, createdAt: new Date().toISOString() },
          ]);
          app.bus.log("warn", "address-book", `Address added to the book: ${confirmNewAddress.saveAs} ${recipient.address} (${CHAINS[w.chain].name})`);
        }
        app.bus.log("warn", "convert", `Convert and send to a new address confirmed by the owner: ${recipient.address}`, { walletId: w.id });
      }
      return queueConvert(
        app.store,
        app.bus,
        w,
        {
          groupId,
          target: plan.target,
          to: plan.recipient.same ? null : plan.recipient.address,
          legs: plan.view.legs.map((l) => ({ asset: l.asset, amount: BigInt(l.amount), action: l.action, minOut: floors.get(l.asset) ?? null })),
          slippageBps: confirmation.slippageBps,
          maxImpactBps: confirmation.maxImpactBps,
          maxFeePct: confirmation.maxFeePct,
        },
        // The mode the plan was checked in, inside the wallet's turn (it equals the confirmed one), not the one read before it.
        plan.view.mode,
      );
    });
    void app.executor.tick();
    return convertResult(app.store, groupId, queued.repeated)!;
  });

  r.get("/api/convert/:groupId", { schema: { params: z.object({ groupId: z.string().min(8).max(100) }), response: { 200: ConvertResult } } }, async (req) => {
    const result = convertResult(app.store, req.params.groupId);
    if (!result)
      throw new HttpError(
        404,
        "not_found",
        "No conversion with this operation id",
        "The operation id is the groupId of the execute request (or close:<strategyId>).",
      );
    return result;
  });
}
