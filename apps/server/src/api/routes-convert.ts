import { coinText } from "../engine/coin-text.ts";
import { randomUUID } from "node:crypto";
import { CHAINS, NATIVE, ConvertExecuteRequest, ConvertPreview, ConvertRequest, ConvertResult } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { BOOK_KEY, addressBook } from "../engine/address-book.ts";
import { convertResult, groupExecutions, planHashHolds, queueConvert, resolveRecipient, type ResolvedRecipient } from "../engine/convert.ts";
import { asHttp, planConvert } from "./convert-preview.ts";
import { assertKeySendLimit, keyOperationId, keySendOf, KeySendLimitError, requestPrint, sendProblem } from "../engine/key-sends.ts";
import { assertKeyBuyLimit, buyProblem, fundsStrategy, type KeyBuy, type KeyBuyer, KeyBuyLimitError } from "../engine/key-buys.ts";
import { keyTransaction } from "./key-reach.ts";
import { HttpError, isOwner, requireSender, type ZodApi } from "./request.ts";
import { keyBuyUsd, walletTurn } from "./funding.ts";
import { auditKeySend, keyRecipient, keySource, limitAsHttp } from "./routes-send.ts";

/**
 * Convert and send (packages/shared/src/convert.ts): the owner turns selected free balances of a wallet into ONE asset and has it
 * delivered to a chosen recipient, using the engine's own manual buy, direct delivery and forward.
 *
 *   POST /api/convert/preview   per input the quote, impact, fees, reference deviation and the executor's checks; whether the recipient
 *                               can receive; and, when everything passes, the bounds and hash a confirmation covers. Nothing moves;
 *                               any API key may read it.
 *   POST /api/convert/execute   the owner, or a full API key within its bounds (ADR 0009: no new address, the daily cap): the previewed plan within its bounds, else 409 plan_changed; one group of buys, one per
 *                               input, each with an idempotency key; a recipient that is new needs the master password
 *   GET  /api/convert/:groupId  how the operation went, per input
 *
 * Closing a strategy with the pot action convert_send queues the same buys for exactly the pot it released (routes-lifecycle.ts).
 */
/** What each input of a conversion that leaves the wallet counts toward the keys' cap: its value, its fees, and (once) the account rent. */
async function countedUsd(app: App, view: ConvertPreview): Promise<Map<string, number> | null> {
  const out = new Map<string, number>();
  const value = (asset: string, amount: bigint) => app.prices.limitValueUsd(view.chain, asset, amount).catch(() => null);
  // The fees and the rent were priced with the coin's price: it must be usable too.
  if ((await value(NATIVE, 1n)) === null) return null;
  for (const [i, leg] of view.legs.entries()) {
    const usd = await value(leg.asset, BigInt(leg.amount));
    if (usd === null || leg.feeUsd === null || view.totals.rentUsd === null) return null;
    out.set(leg.asset, usd + leg.feeUsd + (i === 0 ? view.totals.rentUsd : 0));
  }
  return out;
}
const NO_PRICE = {
  code: "price_unknown",
  message: "No current USD price for an input or its network fee: the daily limit can't be checked",
  nextAction: "Leave that input out, or the owner converts it in the panel.",
};
/** What a key's conversion counts toward the limit for buying, by asset: every input that is swapped, or goes as it is into a strategy. */
async function buysOf(app: App, view: ConvertPreview, to: ResolvedRecipient, key: KeyBuyer): Promise<Map<string, KeyBuy>> {
  const out = new Map<string, KeyBuy>();
  for (const leg of view.legs) {
    const amount = BigInt(leg.amount);
    const counts =
      leg.action === "convert" || (leg.action === "send" && !to.same && fundsStrategy(app.store, key.keyId, view.chain, to.address, leg.asset, amount));
    if (counts && amount > 0n) out.set(leg.asset, { ...key, usd: await keyBuyUsd(app, view.chain, leg.asset, amount) });
  }
  return out;
}
const boughtUsd = (m: ReadonlyMap<string, KeyBuy>): number => [...m.values()].reduce((a, b) => a + b.usd, 0);

const total = (m: ReadonlyMap<string, number>): number => [...m.values()].reduce((a, v) => a + v, 0);

/** What a full key would be refused at execute, said at the preview: it never holds a confirmation it can't use. */
async function keyBlockers(app: App, plan: Awaited<ReturnType<typeof planConvert>>, asked: ConvertRequest, key: KeyBuyer): Promise<ConvertPreview["blockers"]> {
  const blockers: ConvertPreview["blockers"] = [];
  try {
    if (!plan.recipient.same) keyRecipient(app, keySource(app, asked.walletId), asked.to);
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    blockers.push({ code: err.code, message: err.message, nextAction: err.nextAction ?? "" });
  }
  const usd = plan.recipient.same ? new Map<string, number>() : await countedUsd(app, plan.view);
  if (!usd) blockers.push(NO_PRICE);
  const buys = await buysOf(app, plan.view, plan.recipient, key).catch((err: unknown) => {
    if (!(err instanceof KeyBuyLimitError)) throw err;
    blockers.push({ code: err.code, message: err.message, nextAction: err.nextAction });
    return null;
  });
  const overBuys = buys?.size && buyProblem(app.store, key, boughtUsd(buys));
  if (overBuys) blockers.push({ code: "buy_limit", message: overBuys, nextAction: new KeyBuyLimitError(overBuys).nextAction });
  const over = usd && sendProblem(app.store, key.keyId, key.mode, total(usd));
  if (over) blockers.push({ code: "send_limit", message: over, nextAction: new KeySendLimitError().nextAction });
  return blockers;
}

export function registerConvertRoutes(r: ZodApi, app: App): void {
  r.post("/api/convert/preview", { schema: { body: ConvertRequest, response: { 200: ConvertPreview } } }, async (req) => {
    const plan = await planConvert(app, req.body);
    const p = req.principal;
    if (p?.kind !== "apikey" || p.scope !== "full") return plan.view;
    const refused = await keyBlockers(app, plan, req.body, { keyId: p.keyId ?? "unknown", mode: plan.view.mode });
    return refused.length === 0 ? plan.view : { ...plan.view, ready: false, blockers: [...plan.view.blockers, ...refused], confirmation: null };
  });

  r.post("/api/convert/execute", { schema: { body: ConvertExecuteRequest, response: { 200: ConvertResult } } }, async (req) => {
    const sender = isOwner(req) ? null : requireSender(req);
    const { groupId: requestedId, confirm: _confirm, acknowledgeLive, confirmNewAddress, ...confirmation } = req.body;
    const groupId = sender ? keyOperationId(sender.keyId, requestedId) : requestedId;
    if (sender && confirmNewAddress) throw new HttpError(403, "owner_required", "An API key can't confirm a new address: the owner adds it in the panel");
    const w = sender ? keySource(app, confirmation.walletId) : app.store.getWallet(confirmation.walletId);
    if (!w) throw new HttpError(404, "not_found", "Wallet not found", "List wallets (list_wallets) for valid ids.");

    // The same operation again (a second click, a retried request): what it first created, nothing new.
    const request = requestPrint([w.id, confirmation.asset, confirmation.to, confirmation.inputs]);
    const assertSameRequest = (): void => {
      const [first] = groupExecutions(app.store, groupId);
      if (sender && first && keySendOf(first)?.request !== request) {
        throw new HttpError(409, "idempotency_conflict", "That operation id was used for a different conversion", "Use a new id for a new conversion.");
      }
    };
    assertSameRequest();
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
    if (sender && !recipient.same) keyRecipient(app, w, confirmation.to);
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
          const coin = (v: bigint | string) => coinText(app.store, w.chain, plan.view.target.asset, v);
          changed(`${name} would now guarantee ${coin(leg.quote.minOut)} instead of at least ${coin(floor)}`);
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
      const queue = {
        groupId,
        target: plan.target,
        to: plan.recipient.same ? null : plan.recipient.address,
        legs: plan.view.legs.map((l) => ({
          asset: l.asset,
          amount: BigInt(l.amount),
          action: l.action,
          minOut: floors.get(l.asset) ?? null,
          feeReserve: plan.feeReserves.get(l.asset) ?? null,
        })),
        slippageBps: confirmation.slippageBps,
        maxImpactBps: confirmation.maxImpactBps,
        maxFeePct: confirmation.maxFeePct,
      };
      // The mode the plan was checked in, inside the wallet's turn (it equals the confirmed one), not the one read before it.
      const mode = plan.view.mode;
      if (!sender) return queueConvert(app.store, app.bus, w, queue, mode);

      const leaves = queue.to !== null;
      const usd = leaves ? await countedUsd(app, plan.view) : new Map<string, number>();
      if (!usd) {
        throw new HttpError(409, NO_PRICE.code, NO_PRICE.message, NO_PRICE.nextAction);
      }
      const keyBuys = await buysOf(app, plan.view, plan.recipient, { keyId: sender.keyId, mode });
      try {
        // One transaction: the cap is read, the operation queued and the audit row written together, or none of it.
        return keyTransaction(app, req, () => {
          assertSameRequest();
          const existing = groupExecutions(app.store, groupId);
          if (existing.length) return { executions: existing, repeated: true };
          if (leaves) assertKeySendLimit(app.store, sender.keyId, mode, total(usd));
          if (keyBuys.size) assertKeyBuyLimit(app.store, { keyId: sender.keyId, mode }, boughtUsd(keyBuys));
          const q = queueConvert(app.store, app.bus, w, { ...queue, keySend: { keyId: sender.keyId, request, usd }, keyBuys }, mode);
          if (leaves) auditKeySend(app, { ...sender, w, to: plan.recipient, groupId, executionIds: q.executions.map((e) => e.id), usd: total(usd), mode });
          return q;
        });
      } catch (err) {
        return limitAsHttp(err);
      }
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
