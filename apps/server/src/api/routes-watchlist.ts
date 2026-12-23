import { ChainKey, MAX_WATCHED_KEPT, Watchlist } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { MarketStore } from "../db/market-store.ts";
import { HttpError, requireOwner, type ZodApi } from "./request.ts";

/**
 * The tokens the owner follows on Home.
 *
 *   GET    /api/watchlist                   the list, in the order added: any key may read it
 *   POST   /api/watchlist                   { tokens } adds them at the end, those already there left as they are: owner only. A
 *                                           browser's old list comes in this way too; sending it again changes nothing
 *   DELETE /api/watchlist/:chain/:address   owner only
 */
export function registerWatchlistRoutes(r: ZodApi, app: App): void {
  const lists = new MarketStore(app.store);
  const current = (): Watchlist => ({ tokens: lists.watchlist() });

  r.get("/api/watchlist", { schema: { response: { 200: Watchlist } } }, async () => current());

  r.post("/api/watchlist", { schema: { body: Watchlist, response: { 200: Watchlist } } }, async (req) => {
    requireOwner(req, "changing the watchlist");
    // Refused whole rather than cut short: a browser keeps its copy until the server has all of it.
    if (!lists.watch(req.body.tokens)) throw new HttpError(409, "watchlist_full", `The watchlist holds at most ${MAX_WATCHED_KEPT} tokens`);
    return current();
  });

  r.delete(
    "/api/watchlist/:chain/:address",
    { schema: { params: z.object({ chain: ChainKey, address: z.string().max(120) }), response: { 200: Watchlist } } },
    async (req) => {
      requireOwner(req, "changing the watchlist");
      lists.unwatch(req.params.chain, req.params.address);
      return current();
    },
  );
}
