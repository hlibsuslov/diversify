import { ChainKey, normalizeAsset } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { IconService } from "../tokens/icons.ts";
import type { ZodApi } from "./request.ts";

/** A real logo changes at most when its 7-day cache entry is refreshed; the drawn fallback may be replaced by a logo any day. */
const LOGO_CACHE = "public, max-age=604800";
const DRAWN_CACHE = "public, max-age=3600";

export function registerIconRoutes(r: ZodApi, app: App): void {
  const icons = new IconService(app.config.dataDir, app.store, {
    onError: (message) => app.bus.logThrottled("icons:cache", 3_600_000, "warn", "tokens.icons", message),
  });

  r.get("/api/icons/:chain/:address", { schema: { params: z.object({ chain: ChainKey, address: z.string().max(64) }) } }, async (req, reply) => {
    const { chain, address } = req.params;
    const icon = await icons.get(chain, normalizeAsset(chain, address));
    // A token the catalog does not know gets no answer at all: the caller keeps its own placeholder.
    if (!icon) return reply.code(404).header("cache-control", "public, max-age=60").send({ error: "not_found", message: "Unknown token" });
    return (
      reply
        .header("content-type", icon.type)
        .header("cache-control", icon.generated ? DRAWN_CACHE : LOGO_CACHE)
        .header("x-content-type-options", "nosniff")
        // The icon can be opened as a page of its own on the panel's origin: nothing in it may load or run anything.
        .header("content-security-policy", "default-src 'none'; sandbox")
        .send(icon.body)
    );
  });
}
