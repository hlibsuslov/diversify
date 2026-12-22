import { CHAINS, ErrorAbout } from "@diversify/shared";
import { tNow } from "./i18n";
import { loadServerTexts, serverText } from "./i18n/server-text";

/** Small typed fetch client for the diversify server. All routes live under /api. */

/** A request that failed. `message` is in the panel's language and ready to show; `original` is what the server wrote. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly original: string;
  readonly about: ErrorAbout | null;

  constructor(status: number, code: string, message: string, original = message, about: ErrorAbout | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.original = original;
    this.about = about;
  }
}

/** The server's refusal in the panel's language; one that comes from an object on another screen names it. */
function refusal(original: string, about: ErrorAbout | null): string {
  const strategies = about?.strategies ?? [];
  if (strategies.length === 0) return serverText(original, "api.serverSaid");
  const names = strategies.map((s) => tNow("common.quoted", { text: s.name })).join(", ");
  if (about?.missingAddressOn) return tNow("api.strategyLacksAddress", { name: names, chain: CHAINS[about.missingAddressOn].name });
  return `${tNow.plural("api.usedByStrategies", strategies.length, { names })} ${serverText(original, "api.serverSaid")}`;
}

// A list goes as one comma-separated value (TokenQuery.held).
type Query = Record<string, string | number | boolean | readonly string[] | null | undefined>;

interface RequestOptions {
  query?: Query;
  body?: unknown;
  signal?: AbortSignal;
}

function buildUrl(path: string, query?: Query): string {
  const url = `/api${path}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

async function parseError(res: Response): Promise<ApiError> {
  let code = "http_error";
  let message = tNow("api.requestFailed", { status: res.status });
  let original = message;
  let about: ErrorAbout | null = null;
  try {
    const data: unknown = await res.json();
    if (data && typeof data === "object") {
      const d = data as { error?: unknown; message?: unknown; about?: unknown };
      if (typeof d.error === "string") code = d.error;
      about = ErrorAbout.safeParse(d.about).data ?? null;
      if (typeof d.message === "string") {
        original = d.message;
        message = refusal(original, about);
      }
    }
  } catch {
    // Non-JSON error body (proxy error, server down): keep the generic message.
    if (res.status >= 502) message = tNow("api.notReachable");
  }
  return new ApiError(res.status, code, message, original, about);
}

async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  let res: Response;
  const wordings = loadServerTexts();
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method,
      credentials: "include",
      signal: opts.signal ?? null,
      headers: opts.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : null,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "network", tNow("api.cannotReach"));
  }
  await wordings;
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const api = {
  get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>("GET", path, { query, signal }),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, { body: body ?? {} }),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, { body }),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, { body }),
  delete: <T>(path: string, body?: unknown) => request<T>("DELETE", path, { body }),
};
