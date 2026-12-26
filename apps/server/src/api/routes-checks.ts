import { AvailabilityCheck, AvailabilityCheckRequest, AvailabilityDepth, CHAINS, normalizeAsset, type ChainKey } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { TooManyChecksError } from "../engine/availability-checks.ts";
import { HttpError, type ZodApi } from "./request.ts";

/**
 * One token a person asks about: can it be bought now, and sold back (engine/availability-checks.ts). Quotes only, open to every key scope.
 *
 *   POST /api/tokens/:chain/:address/check   { depth: quick | full }: starts it, joins the one that runs, or gives the last minutes' answer
 *   GET  /api/tokens/:chain/:address/check   ?depth: how it stands; asks no venue
 */
export function registerCheckRoutes(r: ZodApi, app: App): void {
  const CheckParams = z.object({ chain: z.enum(Object.keys(CHAINS) as [ChainKey, ...ChainKey[]]), address: z.string().min(1).max(100) });
  const checked = (chain: ChainKey, address: string) => {
    const token = normalizeAsset(chain, address);
    if (!app.store.getToken(chain, token))
      throw new HttpError(404, "not_in_catalog", "This token is not in the catalog", "Find it with search_tokens, or have it imported first.");
    return { chain, token };
  };
  r.post(
    "/api/tokens/:chain/:address/check",
    {
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      schema: { params: CheckParams, body: AvailabilityCheckRequest, response: { 200: AvailabilityCheck } },
    },
    async (req) => {
      const { chain } = req.params;
      if (!app.chains.enabled(chain))
        throw new HttpError(400, "chain_disabled", `${CHAINS[chain].name} is disabled on this server`, "Pick an enabled chain (get_capabilities).");
      try {
        return app.checks.start({ ...checked(chain, req.params.address), depth: req.body.depth }, req.principal?.kind === "apikey");
      } catch (err) {
        if (!(err instanceof TooManyChecksError)) throw err;
        throw new HttpError(429, "too_many_operations", err.message, "Wait for some of them to end, then ask again.");
      }
    },
  );
  r.get(
    "/api/tokens/:chain/:address/check",
    { schema: { params: CheckParams, querystring: z.object({ depth: AvailabilityDepth.default("quick") }), response: { 200: AvailabilityCheck } } },
    async (req) => app.checks.view({ ...checked(req.params.chain, req.params.address), depth: req.query.depth }),
  );
}
