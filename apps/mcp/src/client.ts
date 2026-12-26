import { DOOR_HEADER, EnvConflictError, ErrorBody, resolveEnv, type ResolvedEnv } from "@diversify/shared";
import type { z } from "zod";
import pkg from "../package.json" with { type: "json" };

export const DEFAULT_URL = "http://127.0.0.1:8787";
const DEFAULT_TIMEOUT_MS = 15_000;

export interface ClientConfig {
  baseUrl: string;
  /** An API key; or `session`, the owner's own sign-in (the CLI after `diversify login`); or neither, for an engine without sign-in. */
  apiKey?: string;
  session?: string;
  userAgent?: string;
  /** The public door asks: the engine then takes only a key made for the internet (ADR 0023). */
  door?: boolean;
  timeoutMs?: number;
}

/** What a request is sent with: it decides what a refusal means and what to do about it. */
type Credential = "key" | "session" | "none";

export class ConfigError extends Error {
  /** The key is missing, or another setting is wrong. */
  readonly reason: "key" | "setting";
  constructor(message: string, reason: "key" | "setting" = "setting") {
    super(message);
    this.name = "ConfigError";
    this.reason = reason;
  }
}

/** Environment variables the MCP server reads; until 0.4.0 their former ACCRUE_* names work too (with a warning). */
const ENV_NAMES = ["DIVERSIFY_URL", "DIVERSIFY_API_KEY"] as const;

/**
 * Reads DIVERSIFY_URL (default http://127.0.0.1:8787) and DIVERSIFY_API_KEY (required), or their former names
 * ACCRUE_URL and ACCRUE_API_KEY. `deprecatedEnv` lists the former names in use, for one warning on stderr. `keyHint` says
 * where this program expects the key.
 */
export function loadConfig(
  env: Record<string, string | undefined>,
  keyHint = "Pass it in the MCP server's environment.",
): ClientConfig & { apiKey: string; deprecatedEnv: string[] } {
  let resolved: ResolvedEnv<(typeof ENV_NAMES)[number]>;
  try {
    resolved = resolveEnv(ENV_NAMES, env);
  } catch (error) {
    if (error instanceof EnvConflictError) throw new ConfigError(error.message);
    throw error;
  }
  const { values, deprecated } = resolved;
  const apiKey = values.DIVERSIFY_API_KEY?.trim();
  if (!apiKey) {
    throw new ConfigError(`DIVERSIFY_API_KEY is not set. Create an API key in the diversify admin panel under Settings > Agents & API keys. ${keyHint}`, "key");
  }
  // A header can't carry these, and the error fetch gives for it quotes the key.
  if (!/^[\x21-\x7e]+$/.test(apiKey)) {
    throw new ConfigError("DIVERSIFY_API_KEY has a line break, a space or another character no key has. Copy the key again, in one piece.", "key");
  }
  return { baseUrl: parseBaseUrl(values.DIVERSIFY_URL?.trim() || DEFAULT_URL), apiKey, deprecatedEnv: deprecated };
}

/** The engine's address alone, for a server that gets its keys from its clients (MCP over HTTP). */
export function loadUrl(env: Record<string, string | undefined>): { baseUrl: string; deprecatedEnv: string[] } {
  try {
    const { values, deprecated } = resolveEnv(["DIVERSIFY_URL"], env);
    return { baseUrl: parseBaseUrl(values.DIVERSIFY_URL?.trim() || DEFAULT_URL), deprecatedEnv: deprecated };
  } catch (error) {
    if (error instanceof EnvConflictError) throw new ConfigError(error.message);
    throw error;
  }
}

const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = { darwin: "Mac OS X", win32: "Windows", linux: "Linux" };
/** How the panel's list of sign-ins names a terminal. */
export const cliUserAgent = (): string => `diversify-cli/${pkg.version} (${SYSTEMS[process.platform] ?? process.platform})`;

/** How the MCP server names itself: the engine remembers when an AI client last called (ADR 0030). The CLI's own calls are not that. */
export const mcpUserAgent = (): string => `diversify-mcp/${pkg.version}`;

/** The engine's address as given, checked and without a trailing slash. */
export function parseBaseUrl(raw: string, name = "DIVERSIFY_URL"): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    // Not repeated: with the two variables swapped it would be the key.
    throw new ConfigError(`${name} is not a valid URL. It looks like http://127.0.0.1:8787.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ConfigError(`${name} must start with http:// or https://, got ${url.protocol}//`);
  return url.origin + url.pathname.replace(/\/+$/, "");
}

/** True when sending the API key to this URL would expose it on the network in clear text. */
export function isInsecureRemote(baseUrl: string): boolean {
  const url = new URL(baseUrl);
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  return url.protocol === "http:" && !loopback;
}

/** The connection was never made, so the request was never sent and nothing can have changed. */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);
function neverSent(error: unknown): boolean {
  const cause = (error instanceof Error ? error.cause : undefined) as { code?: unknown; syscall?: unknown } | undefined;
  // An unreachable host can also break a connection that was open: only while connecting is it proof.
  const unreachable = cause?.code === "EHOSTUNREACH" || cause?.code === "ENETUNREACH";
  return NOT_SENT.has(String(cause?.code)) || (unreachable && cause?.syscall === "connect");
}

export type ApiErrorKind = "auth" | "forbidden" | "not_found" | "invalid" | "rejected" | "rate_limited" | "server" | "network" | "timeout" | "protocol";

/** Every failure of a call to the diversify API, with a message that is safe and useful to show to the model. */
export class DiversifyApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | null;
  /** The API's own error code (plan_changed, vault_locked, …), when it gave one. */
  readonly code: string | null;
  /** What to do about it, from the API or worked out from the kind of failure. */
  readonly nextAction: string | null;
  /** When a retry makes sense (from Retry-After), ISO; null when the server didn't say. */
  readonly nextRetryAt: string | null;
  /** False only when the request surely never left: repeating a write is then safe. */
  readonly sent: boolean;

  constructor(
    kind: ApiErrorKind,
    message: string,
    status: number | null = null,
    extra: { code?: string | null; nextAction?: string | null; nextRetryAt?: string | null; sent?: boolean } = {},
  ) {
    super(message);
    this.name = "DiversifyApiError";
    this.kind = kind;
    this.status = status;
    this.code = extra.code ?? null;
    this.nextAction = extra.nextAction ?? null;
    this.nextRetryAt = extra.nextRetryAt ?? null;
    this.sent = extra.sent ?? true;
  }

  /** Worth retrying the same call later, unchanged. */
  get retryable(): boolean {
    return this.kind === "rate_limited" || this.kind === "server" || this.kind === "network" || this.kind === "timeout" || this.status === 423;
  }
}

/** Who asks, as the engine reads it. */
export const requestHeaders = (c: ClientConfig): Record<string, string> => ({
  ...(c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : c.session ? { cookie: `diversify_session=${c.session}` } : {}),
  ...(c.userAgent && { "user-agent": c.userAgent }),
  ...(c.door && { [DOOR_HEADER]: "1" }),
});

/** The same refusal in the words of whoever is signed in: an owner has no key to check and no scope to widen. */
function forCredential(err: DiversifyApiError, credential: Credential, raw: string, baseUrl: string): DiversifyApiError {
  const body = serverBody(raw);
  // A wrong master password answers 401 too, and says nothing about the sign-in.
  if (err.status === 401 && body.code === "wrong_password")
    return new DiversifyApiError("rejected", "Wrong master password.", 401, {
      code: body.code,
      nextAction: "Type it again; five wrong ones pause it for a minute.",
    });
  if (credential === "key") return err;
  const { host } = new URL(baseUrl);
  if (err.status === 401)
    return new DiversifyApiError("auth", credential === "session" ? `Your sign-in to ${host} has ended.` : `Not signed in to ${host}.`, 401, {
      code: body.code,
      nextAction: credential === "session" ? "Run diversify login." : "Run diversify login, or set DIVERSIFY_API_KEY.",
    });
  if (err.status === 403)
    return new DiversifyApiError("forbidden", `Refused (403)${body.message ? `: ${body.message}` : ""}`, 403, { code: body.code, nextAction: body.nextAction });
  return err;
}

export type Query = Record<string, string | number | boolean | undefined>;

export interface RequestOptions {
  query?: Query;
  timeoutMs?: number;
  /** A DELETE that needs one (the master password). */
  body?: unknown;
}

export interface DiversifyClient {
  get<S extends z.ZodType>(path: string, schema: S, opts?: RequestOptions): Promise<z.output<S>>;
  post<S extends z.ZodType>(path: string, body: unknown, schema: S, opts?: RequestOptions): Promise<z.output<S>>;
  patch<S extends z.ZodType>(path: string, body: unknown, schema: S, opts?: RequestOptions): Promise<z.output<S>>;
  put<S extends z.ZodType>(path: string, body: unknown, schema: S, opts?: RequestOptions): Promise<z.output<S>>;
  delete<S extends z.ZodType>(path: string, schema: S, opts?: RequestOptions): Promise<z.output<S>>;
}

function snippet(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 200 ? `${flat.slice(0, 200)}...` : flat;
}

function serverBody(raw: string): { message: string; code: string | null; nextAction: string | null } {
  try {
    const parsed = ErrorBody.safeParse(JSON.parse(raw));
    if (parsed.success) {
      const { error, message, nextAction, about } = parsed.data;
      // What the refusal asks to be looked at: without it there is nothing to check.
      const listed = (about?.transactions ?? []).map((t) => t.url);
      return { message: [message || error, ...listed].join("\n"), code: error, nextAction: nextAction ?? null };
    }
  } catch {
    // Not JSON: fall through to the raw text.
  }
  return { message: snippet(raw), code: null, nextAction: null };
}

export function mapHttpError(status: number, raw: string, retryAfter: string | null): DiversifyApiError {
  const body = serverBody(raw);
  const err = mapStatus(status, body.message, retryAfter, body.code);
  const seconds = retryAfter !== null && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter) : null;
  return new DiversifyApiError(err.kind, err.message, err.status, {
    code: body.code,
    nextAction: body.nextAction ?? (body.code ? NEXT_BY_CODE[body.code] : undefined) ?? defaultNextAction(err.kind, retryAfter),
    nextRetryAt: seconds === null ? null : new Date(Date.now() + seconds * 1000).toISOString(),
  });
}

/** New strategies get their wallets from it, so an agent meets this refusal while everything else says "ready". */
export const NO_SEED =
  "Every new wallet comes from the owner's recovery phrase, and there is none yet. Only the owner can create it: in the panel, or with diversify login and diversify create-seed-phrase. Ask them, then repeat this.";

/** What to do about a refusal the engine names but gives no advice for, by its code. */
const NEXT_BY_CODE: Record<string, string> = {
  no_seed: NO_SEED,
  kill_switch: "Only the owner can turn the emergency stop off (the panel or Telegram). Tell them; repeating this changes nothing until then.",
  strategy_disabled: "Turn it on with set_strategy_enabled once the owner agreed, or buy once without that: prepare_run.",
  nothing_to_do: "get_strategy_readiness says what each token waits for; get_strategy_funding shows wallet money fund_strategy can add to the pot.",
  returned_to_pot: "Leave this execution. get_strategy_readiness says when its token is tried again; run_strategy_now spends the pot now.",
  in_use: "Give the strategies that use it another one (list_strategies, update_strategy) first. An archived one is not in the way.",
  live_disabled: "Only the owner can allow live trading on the server. Paper mode works without it.",
};

/** What an agent can do about a failure the API gave no advice for. */
function defaultNextAction(kind: ApiErrorKind, retryAfter: string | null): string | null {
  switch (kind) {
    case "auth":
      return "Check DIVERSIFY_API_KEY, or ask the owner for a new key.";
    case "forbidden":
      return "Ask the owner for a key with the needed scope, or for the owner to do it in the panel.";
    case "not_found":
      return "List the resources again to get valid ids.";
    case "invalid":
      return "Fix the arguments as the message says and call again.";
    case "rate_limited":
      return `Retry after ${retryAfter ?? "a few"} seconds.`;
    case "server":
    case "network":
    case "timeout":
      return "Retry the same call later; if it keeps failing, check get_provider_status.";
    default:
      return null;
  }
}

function mapStatus(status: number, message: string, retryAfter: string | null, code: string | null): DiversifyApiError {
  const detail = message ? `: ${message}` : "";
  if (status === 401) {
    return new DiversifyApiError(
      "auth",
      "Authentication failed (401): the API key was rejected. Check DIVERSIFY_API_KEY or create a new key in the admin panel under Settings > Agents & API keys.",
      status,
    );
  }
  // A recipient outside the address book, or a decision that is the owner's: no scope would change it.
  if (status === 403 && (code === "not_in_address_book" || code === "owner_required"))
    return new DiversifyApiError("forbidden", `Refused (403)${detail}`, status);
  if (status === 403) {
    return new DiversifyApiError(
      "forbidden",
      `Forbidden (403)${detail}. This API key's scope does not allow the action: set_strategy_enabled, emergency_stop and ask_owner need the "control" scope, and the create, update, delete, import, settings, wallet and run tools need the "admin" scope, and the sending tools (preview_send, send_assets, execute_convert) need the "full" scope. Some actions are reserved for the owner and no key can do them.`,
      status,
    );
  }
  if (status === 404) return new DiversifyApiError("not_found", `Not found${detail || ": the requested resource does not exist"}`, status);
  if (status === 400 || status === 422) return new DiversifyApiError("invalid", `Invalid request (${status})${detail}`, status);
  if (status === 429) {
    const wait = retryAfter ? ` Retry after ${retryAfter} s.` : "";
    return new DiversifyApiError("rate_limited", `Rate limited by the diversify API (429).${wait}`, status);
  }
  if (status >= 500) return new DiversifyApiError("server", `diversify server error (${status})${detail}`, status);
  return new DiversifyApiError("rejected", `Request rejected (${status})${detail}`, status);
}

export function createClient(config: ClientConfig, fetchImpl: typeof fetch = (...args) => fetch(...args)): DiversifyClient {
  const credential: Credential = config.apiKey ? "key" : config.session ? "session" : "none";

  async function request<S extends z.ZodType>(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    body: unknown,
    schema: S,
    opts: RequestOptions = {},
  ): Promise<z.output<S>> {
    const url = new URL(config.baseUrl + path);
    for (const [key, value] of Object.entries(opts.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const timeoutMs = opts.timeoutMs ?? config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const label = `${method} ${path}`;
    const headers: Record<string, string> = { accept: "application/json", ...requestHeaders(config) };
    // Fastify rejects a JSON content type with an empty body, so writes always send an object.
    const hasBody = method === "POST" || method === "PATCH" || method === "PUT" || body !== undefined;
    if (hasBody) headers["content-type"] = "application/json";

    let res: Response;
    let text: string;
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        body: hasBody ? JSON.stringify(body ?? {}) : undefined,
        // A redirect could carry the bearer token to another host.
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
    } catch (error) {
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        throw new DiversifyApiError("timeout", `diversify did not answer ${label} within ${Math.round(timeoutMs / 1000)} s.`, null, {
          nextAction: "Read the state before repeating a change (for a run: get_run_status); then retry.",
        });
      }
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : error instanceof Error ? error.message : "unknown error";
      throw new DiversifyApiError(
        "network",
        `Cannot reach diversify at ${config.baseUrl} (${cause}). Check that the server is running and DIVERSIFY_URL is correct.`,
        null,
        { nextAction: "Check that the server is running and DIVERSIFY_URL is right, then retry.", sent: !neverSent(error) },
      );
    }

    if (!res.ok) throw forCredential(mapHttpError(res.status, text, res.headers.get("retry-after")), credential, text, config.baseUrl);

    let json: unknown;
    try {
      json = text === "" ? null : JSON.parse(text);
    } catch {
      throw new DiversifyApiError("protocol", `${label} returned a non-JSON response: ${snippet(text)}`, res.status);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      throw new DiversifyApiError(
        "protocol",
        `${label} returned an unexpected response (${where}${issue?.message ?? "invalid"}). The MCP server and the diversify API may be out of sync.`,
        res.status,
      );
    }
    return parsed.data;
  }

  return {
    get: (path, schema, opts) => request("GET", path, undefined, schema, opts),
    post: (path, body, schema, opts) => request("POST", path, body, schema, opts),
    patch: (path, body, schema, opts) => request("PATCH", path, body, schema, opts),
    put: (path, body, schema, opts) => request("PUT", path, body, schema, opts),
    delete: (path, schema, opts) => request("DELETE", path, opts?.body, schema, opts),
  };
}
