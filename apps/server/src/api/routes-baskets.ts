import { Basket, BasketCheck, BasketCheckRequest, basketDiffIsEmpty, BasketInput, basketChains, diffBasket } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import type { StrategyRow } from "../db/store.ts";
import { HttpError, requireAdmin, type ZodApi } from "./request.ts";
import { returnRemovedLegs } from "../engine/basket-edit.ts";
import { leaseFacts } from "../engine/wallet-pool.ts";
import { releaseStrandedReservations, movesOffOnNewChain, strategyChains } from "../engine/lanes.ts";
import { isClosed } from "../engine/lifecycle.ts";
import { keyTransaction, walletsFor } from "./key-reach.ts";
import { replanAfterChange } from "./routes-replan.ts";
import { configVersion } from "../engine/replan.ts";
import { namesOf, usedBy, assertDeliveryFamilies, assertMayErase, promisedBy, assertNotOverAllocated, ensureLanes, logMovesOff } from "./strategy-rules.ts";
import { checkBasket } from "./basket-check.ts";
import { validateBasket, savedAnswer, alternativesOf, describeDiff } from "./basket-rules.ts";

const Ok = z.object({ ok: z.literal(true) });
const IdParam = z.object({ id: z.string() });

/** Baskets: what to buy, and in which shares. */
export function registerBasketRoutes(r: ZodApi, app: App): void {
  r.get("/api/baskets", { schema: { response: { 200: z.array(Basket) } } }, async () => app.store.listBaskets());

  r.post("/api/baskets", { schema: { body: BasketInput, response: { 200: Basket } } }, async (req) => {
    requireAdmin(req);
    const b = app.store.saveBasket(null, await validateBasket(app, req.body));
    app.bus.log("info", "baskets", `Basket '${b.name}' created (${b.items.length} tokens)`);
    return savedAnswer(app, b, null);
  });

  // The same rules without saving, and what is known about each token (basket-check.ts). Reads chains for fees and unknown tokens: bounded.
  r.post(
    "/api/baskets/check",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } }, schema: { body: BasketCheckRequest, response: { 200: BasketCheck } } },
    async (req) => checkBasket(app, req.body),
  );

  r.put("/api/baskets/:id", { schema: { params: IdParam, body: BasketInput, response: { 200: Basket } } }, async (req) => {
    requireAdmin(req);
    const editable = (): Basket => {
      const b = app.store.getBasket(req.params.id);
      if (!b) throw new HttpError(404, "not_found", "Basket not found");
      if (b.chain !== req.body.chain && usedBy(app, b.id).length)
        throw new HttpError(409, "in_use", "Strategies use this basket; its network can't change", null, { strategies: namesOf(usedBy(app, b.id)) });
      return b;
    };
    const seen = editable();
    const checked = await validateBasket(app, req.body, seen);
    const added = basketChains(checked).filter((c) => !basketChains(seen).includes(c));
    const facts = await leaseFacts(app, added, walletsFor(app, req));
    // Read again: it may have been edited, deleted or taken into use while the network answered. Nothing waits from here to the commit.
    const existing = editable();
    // The version each strategy's plans were made with, written down before the edit (replan.ts counts the change).
    for (const s of usedBy(app, existing.id)) configVersion(app.store, s);
    // A new chain in a basket in use gives each strategy that uses it a wallet there, or the edit is refused as a whole.
    const { saved, movesOff } = keyTransaction(app, req, () => {
      const chainsBefore = new Map(usedBy(app, req.params.id).map((s) => [s.id, strategyChains(app.store, s)]));
      const promised = new Map(usedBy(app, req.params.id).map((s) => [s.id, promisedBy(app, s)]));
      const movesOff: StrategyRow[] = [];
      const b = app.store.saveBasket(req.params.id, checked);
      for (const s of usedBy(app, b.id)) {
        // A closed strategy buys nothing more: no wallet is made for it (a locked vault would refuse the edit for a strategy that is gone),
        // and what it owes its lanes goes with its pot.
        if (isClosed(s)) continue;
        // A forwarding strategy whose basket gains a chain family needs that family's address first: nothing bought is left without one.
        try {
          assertDeliveryFamilies(app, s);
          ensureLanes(app, s, facts);
          // A strategy takes no token of its own basket: one that left the basket is a coin it takes from now on.
          assertNotOverAllocated(app, s, promised.get(s.id));
        } catch (err) {
          // The basket is being saved, so the refusal says which strategy it comes from.
          if (err instanceof HttpError) err.about = { ...err.about, strategies: namesOf([s]) };
          throw err;
        }
        if (movesOffOnNewChain(app.store, s.id, chainsBefore.get(s.id) ?? [])) movesOff.push(s);
        // A chain the basket no longer touches no longer waits for the money owed to it.
        else releaseStrandedReservations(app.store, s);
      }
      return { saved: b, movesOff };
    });
    for (const s of movesOff) logMovesOff(app, req, s);
    const diff = diffBasket(saved.chain, existing.items, saved.items);
    // A change of an item's alternatives changes what plans are made of, though no token or weight of the basket moved.
    const alternativesChanged = alternativesOf(existing.items) !== alternativesOf(saved.items);
    if (!basketDiffIsEmpty(diff) || alternativesChanged) {
      // The strategies keep what they bought (statistics come from their trades). Buys not signed yet for a token that left are
      // undone first (with that reason); then every other plan made with the old tokens or weights is retired too, and the next
      // batch splits the pot by the basket as it is now.
      const users = usedBy(app, saved.id);
      const returned = users.reduce((n, s) => n + returnRemovedLegs(app.store, app.bus, s).length, 0);
      for (const s of users) replanAfterChange(app, s, `basket '${saved.name}' changed`);
      app.bus.log(
        "info",
        "baskets",
        `Basket '${saved.name}' changed: ${[describeDiff(app, saved.chain, diff), alternativesChanged ? "alternatives changed" : ""].filter(Boolean).join("; ")}${returned ? `; ${returned} unsigned buy${returned > 1 ? "s" : ""} returned to the pot` : ""}`,
        {
          basketId: saved.id,
          strategyIds: users.map((s) => s.id),
          added: diff.added,
          removed: diff.removed,
          reweighted: diff.reweighted,
          returnedBuys: returned,
        },
      );
      if (returned) void app.scheduler.tick();
    }
    return { ...savedAnswer(app, saved, existing), ...(movesOff.length ? { movesTurnedOff: movesOff.map((s) => ({ strategyId: s.id, name: s.name })) } : {}) };
  });

  r.delete("/api/baskets/:id", { schema: { params: IdParam, response: { 200: Ok } } }, async (req) => {
    requireAdmin(req);
    const users = usedBy(app, req.params.id);
    if (users.length)
      throw new HttpError(409, "in_use", `Used by: ${users.map((s) => s.name).join(", ")}`, "Give the strategy another basket, or close it.", {
        strategies: namesOf(users),
      });
    assertMayErase(app, req, true);
    if (app.store.getSettings().history.onRemove === "erase") app.store.deleteBasket(req.params.id);
    else app.store.removeBasket(req.params.id);
    return { ok: true as const };
  });
}
