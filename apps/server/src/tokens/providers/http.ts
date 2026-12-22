import type { z } from "zod";
import pkg from "../../../package.json" with { type: "json" };

/** Sent with every request to a market-data provider, so they can tell this client apart. */
export const USER_AGENT = `diversify/${pkg.version}`;

export interface ProviderOptions {
  /** Receives a short message for every failed request or unexpected response. Providers never throw. */
  onError?: (message: string) => void;
  /** Per-request timeout in milliseconds. */
  timeoutMs?: number;
}

export type JsonResult<T> = { ok: true; data: T } | { ok: false; status: number | null; error: string };

function describeFetchError(error: unknown, timeoutMs: number): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return `timed out after ${timeoutMs} ms`;
    const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
    return `${error.message}${cause}`;
  }
  return "request failed";
}

/** Ceiling for a provider response unless the caller passes its own: a hostile or broken API can't make us buffer more. */
export const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
/** Whole token lists (CoinGecko's per-chain list, Jupiter's verified set) are legitimately several MB. */
export const LIST_MAX_BYTES = 32 * 1024 * 1024;

export interface GetJsonExtra {
  /** Added to the default request headers: only the public-API key a provider documents, never wallet or user data. */
  headers?: Record<string, string>;
  /** Fail instead of buffering a response body larger than this many bytes (default {@link DEFAULT_MAX_BYTES}). */
  maxBytes?: number;
}

/** Reads a body, stopping the download as soon as it exceeds `maxBytes`. */
async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const tooLarge = () => new Error(`response larger than ${maxBytes} bytes`);
  if (Number(res.headers.get("content-length")) > maxBytes) {
    void res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  const reader = res.body?.getReader();
  if (!reader) throw new Error("empty response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      void reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** GET a public JSON document and validate it. Only public data is ever requested; credentials are limited to the optional API-key header a caller passes. */
export async function getJson<S extends z.ZodType>(
  url: string,
  schema: S,
  label: string,
  timeoutMs: number,
  extra: GetJsonExtra = {},
): Promise<JsonResult<z.output<S>>> {
  let json: unknown;
  let status: number;
  try {
    const res = await fetch(url, {
      headers: { accept: "application/json", "user-agent": USER_AGENT, ...extra.headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = res.status;
    if (!res.ok) {
      void res.body?.cancel().catch(() => undefined);
      return { ok: false, status, error: `${label}: HTTP ${status}` };
    }
    json = JSON.parse(await readCapped(res, extra.maxBytes ?? DEFAULT_MAX_BYTES));
  } catch (error) {
    return { ok: false, status: null, error: `${label}: ${describeFetchError(error, timeoutMs)}` };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return { ok: false, status, error: `${label}: unexpected response (${where}${issue?.message ?? "invalid"})` };
  }
  return { ok: true, data: parsed.data };
}

/** GET a public text file; its reader validates it. */
export async function getText(url: string, label: string, timeoutMs: number, maxBytes = DEFAULT_MAX_BYTES): Promise<JsonResult<string>> {
  try {
    const res = await fetch(url, { headers: { accept: "text/plain", "user-agent": USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
      void res.body?.cancel().catch(() => undefined);
      return { ok: false, status: res.status, error: `${label}: HTTP ${res.status}` };
    }
    return { ok: true, data: await readCapped(res, maxBytes) };
  } catch (error) {
    return { ok: false, status: null, error: `${label}: ${describeFetchError(error, timeoutMs)}` };
  }
}

/**
 * Spaces request start times so concurrent callers share one rate budget. Call the returned function
 * before each request; it resolves once the caller's slot is due.
 */
export function createPacer(): (minIntervalMs: number) => Promise<void> {
  let nextFreeAt = 0;
  let waiting = 0;
  return async (minIntervalMs) => {
    const now = Date.now();
    // The queue is never longer than the callers waiting in it: a slot further ahead means the clock went back (NTP, a manual
    // change), and the old slots would make every caller wait that long.
    if (nextFreeAt - now > (waiting + 1) * minIntervalMs) nextFreeAt = now;
    const start = Math.max(now, nextFreeAt);
    nextFreeAt = start + minIntervalMs;
    if (start > now) {
      waiting++;
      try {
        await new Promise<void>((resolve) => setTimeout(resolve, start - now));
      } finally {
        waiting--;
      }
    }
  };
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Strips control, format (bidi override, zero-width) and other invisible characters from third-party text. */
export function cleanText(value: string, maxLength: number): string {
  return value
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
    .trim()
    .slice(0, maxLength);
}

export function httpsUrlOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const url = value.trim();
  if (url.startsWith("ipfs://")) {
    const path = url.slice("ipfs://".length).replace(/^ipfs\//, "");
    return path ? `https://ipfs.io/ipfs/${path}` : null;
  }
  return url.startsWith("https://") && url.length <= 2048 ? url : null;
}
