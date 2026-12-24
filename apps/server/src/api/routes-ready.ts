import { z } from "zod";
import type { App } from "../app.ts";
import type { ZodApi } from "./request.ts";

const Ready = z.object({
  mode: z.enum(["always", "on_demand"]),
  ready: z.boolean(),
  idle: z.boolean(),
  idleForSec: z.number(),
  uptimeSec: z.number(),
  activeExecutions: z.number(),
  chains: z.array(z.object({ chain: z.string(), state: z.enum(["no_wallets", "starting", "catching_up", "caught_up", "error"]), lag: z.string() })),
});

/**
 * Readiness for on-demand runs: 200 once every chain is scanned up to its safe height, 503 until then. Public like
 * /api/health, so scripts can poll it (`curl -f`); it carries states and block counts only, never error texts (RPC URLs may hold keys).
 */
export function registerReadyRoute(r: ZodApi, app: App): void {
  r.get("/api/ready", { schema: { response: { 200: Ready, 503: Ready } } }, async (_req, reply) => {
    const { chains, ...rest } = app.readiness.report();
    const body = { ...rest, chains: chains.map(({ chain, state, lag }) => ({ chain, state, lag })) };
    return reply.code(body.ready ? 200 : 503).send(body);
  });
}
