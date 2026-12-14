import { isSolanaError, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR } from "@solana/kit";
import { redactSecrets } from "./redact.ts";

/**
 * One reading of any failure, for people and agents: a stable code, whether waiting helps and how long, a short sentence a
 * person can act on, and the technical detail kept apart (for a Details section and the logs, secrets redacted).
 *
 * Errors of the Solana SDK are read from their structured fields (code, HTTP status, headers), never from their text: in
 * production builds that text is "Solana error #8100002; Decode this error by running npx …", which is neither shown nor run.
 */

export type ErrorCode = "RPC_RATE_LIMITED" | "RPC_FORBIDDEN" | "RPC_UNAVAILABLE" | "RPC_TIMEOUT" | "RPC_REFUSED" | "TX_NOT_FOUND" | "SOLANA_ERROR" | "ERROR";

export interface NormalizedError {
  code: ErrorCode;
  httpStatus: number | null;
  retryable: boolean;
  retryAfterSeconds: number | null;
  /** The wait the provider itself asked for (Retry-After), when it did; retryAfterSeconds may be a default. */
  serverRetryAfter: number | null;
  /** Short and plain: what happened, and what happens next. */
  message: string;
  /** For developers: the underlying error, secrets redacted, no instructions from outside text. */
  detail: string;
}

/** The Retry-After of a response, in seconds (both forms: delta-seconds and an HTTP date); null when absent or unreadable. */
export function retryAfterSeconds(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Math.min(Number(v), 3_600);
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.min(Math.ceil((at - now) / 1000), 3_600));
}

function headerOf(headers: unknown, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name);
  const rec = headers as Record<string, unknown>;
  const v = rec[name] ?? rec[name.toLowerCase()];
  return typeof v === "string" ? v : null;
}

/** "Decode this error by running npx …" and similar: instructions in third-party text are dropped, never followed. */
const INSTRUCTION = /;?\s*Decode this error by running[\s\S]*$/i;

function plainDetail(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const text = redactSecrets(raw.replace(INSTRUCTION, "")).trim();
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

function http(status: number, retryAfter: number | null, detail: string): NormalizedError {
  if (status === 429) {
    const wait = retryAfter ?? 30;
    return {
      code: "RPC_RATE_LIMITED",
      httpStatus: 429,
      retryable: true,
      retryAfterSeconds: wait,
      serverRetryAfter: retryAfter,
      message: `The RPC provider is rate limiting requests; checking again in ${wait} s.`,
      detail,
    };
  }
  if (status === 401 || status === 403) {
    return {
      code: "RPC_FORBIDDEN",
      httpStatus: status,
      retryable: false,
      retryAfterSeconds: null,
      serverRetryAfter: null,
      message: "The RPC provider refused the request (access denied). Check the connection settings or its API key.",
      detail,
    };
  }
  if (status >= 500 || status === 408) {
    return {
      code: "RPC_UNAVAILABLE",
      httpStatus: status,
      retryable: true,
      retryAfterSeconds: retryAfter,
      serverRetryAfter: retryAfter,
      message: "The RPC provider is unavailable right now; another one is tried, then this again shortly.",
      detail,
    };
  }
  return {
    code: "RPC_REFUSED",
    httpStatus: status,
    retryable: false,
    retryAfterSeconds: null,
    serverRetryAfter: null,
    message: `The RPC provider rejected the request (HTTP ${status}).`,
    detail,
  };
}

export function normalizeError(err: unknown, depth = 0): NormalizedError {
  if (isSolanaError(err, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)) {
    const ctx = err.context as { statusCode?: number; headers?: unknown; message?: string };
    const status = typeof ctx.statusCode === "number" ? ctx.statusCode : 0;
    const detail = `Solana RPC HTTP ${status}${ctx.message ? ` ${redactSecrets(ctx.message)}` : ""}`;
    return http(status, retryAfterSeconds(headerOf(ctx.headers, "retry-after")), detail);
  }
  if (isSolanaError(err)) {
    const ctx = (err as { context?: { __code?: number } }).context;
    const code = ctx?.__code ?? null;
    const cause = (err as { cause?: unknown }).cause;
    if (cause && depth < 3) {
      const inner = normalizeError(cause, depth + 1);
      if (inner.code !== "ERROR" && inner.code !== "SOLANA_ERROR") return inner;
    }
    return {
      code: "SOLANA_ERROR",
      httpStatus: null,
      retryable: false,
      retryAfterSeconds: null,
      serverRetryAfter: null,
      message: `The Solana network answered with an error${code !== null ? ` (code ${code})` : ""}.`,
      detail: `SolanaError ${code ?? "?"}: ${plainDetail(err)}`,
    };
  }
  const detail = plainDetail(err);
  const status = typeof (err as { status?: unknown })?.status === "number" ? ((err as { status: number }).status as number) : null;
  if (status !== null && (status === 429 || status === 401 || status === 403 || status >= 500)) return http(status, null, detail);
  if (/listed but not retrievable|transaction .* not found/i.test(detail)) {
    return {
      code: "TX_NOT_FOUND",
      httpStatus: null,
      retryable: true,
      retryAfterSeconds: 30,
      serverRetryAfter: null,
      message: "The transaction's data couldn't be read yet; it is checked again.",
      detail,
    };
  }
  if (/\b429\b|too many requests|rate.?limit/i.test(detail)) return http(429, null, detail);
  if (/\b403\b|forbidden|access denied/i.test(detail)) return http(403, null, detail);
  if (/timed? ?out|timeout|aborted due to timeout/i.test(detail)) {
    return {
      code: "RPC_TIMEOUT",
      httpStatus: null,
      retryable: true,
      retryAfterSeconds: null,
      serverRetryAfter: null,
      message: "The network didn't answer in time; trying again.",
      detail,
    };
  }
  if (/ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up/i.test(detail)) {
    return {
      code: "RPC_UNAVAILABLE",
      httpStatus: null,
      retryable: true,
      retryAfterSeconds: null,
      serverRetryAfter: null,
      message: "The network can't be reached right now; trying again.",
      detail,
    };
  }
  return { code: "ERROR", httpStatus: null, retryable: true, retryAfterSeconds: null, serverRetryAfter: null, message: detail, detail };
}

/** Whether a failure is about the infrastructure (an RPC or the network), not about the operation itself. */
export function isInfrastructureError(n: NormalizedError): boolean {
  return n.code === "RPC_RATE_LIMITED" || n.code === "RPC_FORBIDDEN" || n.code === "RPC_UNAVAILABLE" || n.code === "RPC_TIMEOUT" || n.code === "TX_NOT_FOUND";
}
