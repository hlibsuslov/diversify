import { isSolanaError, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED } from "@solana/kit";
import { NoRouteError } from "../chains/evm/errors.ts";
import { isInfrastructureError, normalizeError } from "../lib/errors.ts";
import { JupiterError } from "../chains/solana/jupiter.ts";
import { VenueUnavailableError } from "../chains/venue.ts";
import { SwapSimulationError } from "../chains/solana/program-error.ts";

/**
 * What kind of failure an error is, so the engine reacts to it in one deterministic way:
 * - transient: may pass on its own; retried with a growing delay.
 * - infrastructure: an outside service (RPC, aggregator, price source) is down, slow or rate-limiting; retried with a longer delay.
 * - asset: this token can't be bought right now (no route, not tradable); the token is set aside, the rest of the basket goes on.
 * - market: market conditions (price impact, premium, halt, no reference price, session); the token waits and is checked again.
 * - financial: the strategy's own limits or the wallet's funds (fee limit, caps, gas); the strategy waits.
 * - permanent: retrying the same buy can't help (bad config, revert in simulation, watch-only wallet).
 */
export type FailureClass = "transient" | "infrastructure" | "asset" | "market" | "financial" | "permanent";

export interface Failure {
  class: FailureClass;
  /** Stable machine-readable code (no_route, rate_limited, …). */
  code: string;
  /** Whether the same buy may succeed if tried again soon. */
  retryable: boolean;
}

/** Jupiter answers 400 with these codes when the pair has no route at all, or the token is not tradable. */
const NOT_TRADABLE = new Set(["TOKEN_NOT_TRADABLE"]);

const INFRA_TEXT =
  /\b(429|502|503|504)\b|rate.?limit|too many requests|timed? ?out|timeout|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|network/i;

export function classifyFailure(err: unknown): Failure {
  if (err instanceof JupiterError) {
    if (err.noRoute) return { class: "asset", code: err.code && NOT_TRADABLE.has(err.code) ? "not_tradable" : "no_route", retryable: false };
    if (err.status === 429) return { class: "infrastructure", code: "rate_limited", retryable: true };
    if (err.status === null || err.status >= 500) return { class: "infrastructure", code: "aggregator_unavailable", retryable: true };
    // Any other 4xx: Jupiter refused this exact request (an amount below its minimum, a mint it rejects). Asking again won't change it.
    return { class: "asset", code: "quote_rejected", retryable: false };
  }
  if (err instanceof NoRouteError) return { class: "asset", code: "no_route", retryable: false };
  // A venue that could not answer says nothing about the token: try again later, never set the token aside for it.
  if (err instanceof VenueUnavailableError) return { class: "infrastructure", code: "venue_unavailable", retryable: true };
  // A simulated swap that fails, by the program that failed it (chains/solana/program-error.ts).
  if (err instanceof SwapSimulationError) {
    switch (err.failure.kind) {
      case "token_account":
        return { class: "asset", code: "token_account", retryable: false };
      case "funds":
        return { class: "financial", code: "insufficient_funds", retryable: false };
      default:
        // Slippage, a venue in the route, or unknown: a fresh quote may pass; after a few the token waits (never the whole strategy).
        return { class: "market", code: `swap_${err.failure.kind}`, retryable: true };
    }
  }
  // Every node asked is behind the block the wallet's last transaction landed in.
  if (isSolanaError(err, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED))
    return { class: "infrastructure", code: "unreachable", retryable: true };
  // RPC failures (HTTP 429/403/5xx, timeouts, a transaction no node returns yet) are about the infrastructure, not the operation.
  const n = normalizeError(err);
  if (isInfrastructureError(n))
    return {
      class: "infrastructure",
      code: n.code === "RPC_RATE_LIMITED" ? "rate_limited" : n.code === "RPC_FORBIDDEN" ? "forbidden" : "unreachable",
      retryable: true,
    };
  const text = err instanceof Error ? err.message : String(err);
  if (INFRA_TEXT.test(text)) return { class: "infrastructure", code: "unreachable", retryable: true };
  return { class: "transient", code: "error", retryable: true };
}

export { backoffMs } from "../lib/backoff.ts";
