import { z } from "zod";

/**
 * KyberSwap Aggregator API, as documented at docs.kyberswap.com (read 2026-12-18): GET /{chain}/api/v1/routes prices a swap and returns the
 * `routeSummary` with the router's address; POST /{chain}/api/v1/route/build turns that summary, untouched, into the transaction. Nothing but
 * the tokens, the amount, the wallet's address and the slippage is sent: no secret, no signature, no fee or referral parameters.
 *
 * Without a key the public host answers at about three requests a second and wants an `x-client-id` (a generic name, no personal data); an API
 * key is sent as `X-Api-Key` to the gateway (docs.kyberswap.com/developer-guide/start-here/rate-limits-and-client-id). The keyed gateway was not
 * reachable with a key when this was written: only its path shape was checked (a keyless call answers 401 "missing api key").
 * The transaction is checked by kyber-guard.ts before anything is signed.
 */
export const KYBER_API_URL = "https://aggregator-api.kyberswap.com";
export const KYBER_GATEWAY_URL = "https://api.kyberswap.com/swap";
export const KYBER_CLIENT_ID = "diversify-selfhosted";
/** Kyber's stand-in for a chain's native coin (the docs' tokenIn/tokenOut description). */
export const KYBER_NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
/** Chain names in the API's paths, by EVM chain id. */
export const KYBER_CHAIN: Readonly<Record<number, string>> = { 1: "ethereum", 56: "bsc" };

const REQUEST_TIMEOUT_MS = 10_000;
/** The public limit is three requests a second (docs); this stays under it. */
const MIN_INTERVAL_MS = 350;
/** After a 429 the client stays away this long, doubling with each one in a row up to the maximum; a Retry-After header wins. */
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
/** A request that would have to wait longer than this for its turn (a cool-down) fails at once instead: the caller has a fallback. */
const MAX_WAIT_MS = 5_000;

export class KyberApiError extends Error {
  readonly status: number | null;
  /** Kyber's own code (4008 route not found, 4011 token not found, ...), or null. */
  readonly code: number | null;
  constructor(message: string, status: number | null, code: number | null) {
    super(message);
    this.name = "KyberApiError";
    this.status = status;
    this.code = code;
  }
  /** Kyber answered, and the answer is "nothing for this" (route not found, no pool eligible, amount above the maximum, unknown token). */
  get noRoute(): boolean {
    return this.code !== null && [4008, 4009, 4010, 4011].includes(this.code);
  }
  /**
   * Kyber could not answer: an outage, a timeout, a rate limit or a refused client. That says nothing about the token's liquidity, so a
   * measurement reads it as "not measured", never as "no liquidity".
   */
  get transient(): boolean {
    if (this.noRoute) return false;
    return this.status === null || this.status === 429 || this.status === 401 || this.status === 403 || this.status >= 500;
  }
}

const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const Amount = z.string().regex(/^\d+$/);
const Hex = z.string().regex(/^0x([0-9a-fA-F]{2})*$/);
const Envelope = z.looseObject({ code: z.number(), message: z.string().nullish(), data: z.unknown().optional(), requestId: z.string().nullish() });

const RouteSummary = z.looseObject({
  tokenIn: Address,
  tokenOut: Address,
  amountIn: Amount,
  amountOut: Amount,
  amountInUsd: z.string().nullish(),
  amountOutUsd: z.string().nullish(),
  extraFee: z.looseObject({ feeAmount: z.string().nullish(), feeReceiver: z.string().nullish() }).nullish(),
  route: z.array(z.array(z.looseObject({ exchange: z.string().nullish() }))),
  routerAddress: Address.nullish(),
});
/** The summary as Kyber sent it: the build call gives it back unchanged. */
export type KyberRouteSummary = z.infer<typeof RouteSummary>;
const RoutesData = z.looseObject({ routeSummary: RouteSummary, routerAddress: Address });
export interface KyberRoute {
  routeSummary: KyberRouteSummary;
  routerAddress: string;
}
const BuildData = z.looseObject({ amountIn: Amount, amountOut: Amount, data: Hex, routerAddress: Address, transactionValue: Amount });
export interface KyberBuild {
  amountIn: string;
  amountOut: string;
  /** The router's calldata. */
  data: string;
  routerAddress: string;
  /** Wei to send with the call. */
  transactionValue: string;
}

export interface KyberRoutesParams {
  chainId: number;
  /** Token addresses; null is the chain's native coin. */
  tokenIn: string | null;
  tokenOut: string | null;
  amount: bigint;
}
export interface KyberBuildParams {
  chainId: number;
  routeSummary: KyberRouteSummary;
  sender: string;
  recipient: string;
  slippageBps: number;
}

export interface KyberApiOptions {
  /** Optional: sent as X-Api-Key to the gateway (higher limits). */
  apiKey?: string;
  clientId?: string;
  baseUrl?: string;
  /** Minimum gap between requests (default 350 ms; 0 = none). */
  minIntervalMs?: number;
  /** First wait after a 429 (default 1 s). */
  backoffMs?: number;
}

export class KyberApiClient {
  private readonly apiKey: string | undefined;
  private readonly clientId: string;
  private readonly baseUrl: string;
  private readonly minIntervalMs: number;
  private readonly backoffBaseMs: number;
  private turn: Promise<void> = Promise.resolve();
  private lastStart = 0;
  private coolUntil = 0;
  private throttled = 0;

  constructor(options: KyberApiOptions = {}) {
    this.apiKey = options.apiKey || undefined;
    this.clientId = options.clientId ?? KYBER_CLIENT_ID;
    this.baseUrl = (options.baseUrl ?? (this.apiKey ? KYBER_GATEWAY_URL : KYBER_API_URL)).replace(/\/+$/, "");
    this.minIntervalMs = options.minIntervalMs ?? MIN_INTERVAL_MS;
    this.backoffBaseMs = options.backoffMs ?? BACKOFF_BASE_MS;
  }

  async routes(params: KyberRoutesParams): Promise<KyberRoute> {
    const query = new URLSearchParams({
      tokenIn: params.tokenIn ?? KYBER_NATIVE,
      tokenOut: params.tokenOut ?? KYBER_NATIVE,
      amountIn: params.amount.toString(),
    });
    const data = await this.request("GET", params.chainId, `/api/v1/routes?${query}`, undefined);
    const route = parse(RoutesData, data, "routes");
    // Both copies of the router's address come from one answer: they have to agree.
    if (route.routeSummary.routerAddress && route.routeSummary.routerAddress.toLowerCase() !== route.routerAddress.toLowerCase())
      throw new KyberApiError("KyberSwap routes name two different routers", null, null);
    return route;
  }

  async build(params: KyberBuildParams): Promise<KyberBuild> {
    const body = { routeSummary: params.routeSummary, sender: params.sender, recipient: params.recipient, slippageTolerance: params.slippageBps };
    return parse(BuildData, await this.request("POST", params.chainId, "/api/v1/route/build", body), "build");
  }

  private async waitForTurn(): Promise<void> {
    const mine = this.turn.then(async () => {
      const wait = Math.max(this.lastStart + this.minIntervalMs, this.coolUntil) - Date.now();
      if (wait > MAX_WAIT_MS) throw new KyberApiError(`KyberSwap rate limit reached: cooling down for ${Math.ceil(wait / 1000)} s`, 429, null);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastStart = Date.now();
    });
    // A refusal to queue behind a cool-down belongs to this request only.
    this.turn = mine.catch(() => undefined);
    await mine;
  }

  private cool(retryAfter: string | null): void {
    const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
    const backoff = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : Math.min(this.backoffBaseMs * 2 ** this.throttled, BACKOFF_MAX_MS);
    this.throttled++;
    this.coolUntil = Date.now() + Math.min(backoff, BACKOFF_MAX_MS);
  }

  private async request(method: "GET" | "POST", chainId: number, path: string, body: unknown): Promise<unknown> {
    const chain = KYBER_CHAIN[chainId];
    if (!chain) throw new KyberApiError(`KyberSwap has no pinned chain name for chain ${chainId}`, null, null);
    await this.waitForTurn();
    const label = path.split("?")[0]!;
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/${chain}${path}`, {
        method,
        headers: {
          "x-client-id": this.clientId,
          accept: "application/json",
          ...(this.apiKey ? { "x-api-key": this.apiKey } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new KyberApiError(`KyberSwap ${label} request failed: ${err instanceof Error ? err.message : String(err)}`, null, null);
    }
    if (res.status === 429) this.cool(res.headers.get("retry-after"));
    else this.throttled = 0;
    const text = await res.text().catch(() => "");
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      // Not JSON: an error page, reported below with its status.
    }
    const envelope = Envelope.safeParse(json);
    if (res.status === 429) throw new KyberApiError("KyberSwap rate limit reached (HTTP 429)", 429, envelope.success ? envelope.data.code : null);
    if (res.status === 401 || res.status === 403) throw new KyberApiError(`KyberSwap refused the request (HTTP ${res.status})`, res.status, null);
    if (!envelope.success) {
      if (!res.ok) throw new KyberApiError(`KyberSwap ${label} failed (HTTP ${res.status}): ${text.slice(0, 200)}`, res.status, null);
      throw new KyberApiError(`KyberSwap ${label} returned an answer that is not JSON`, null, null);
    }
    const { code, message, data } = envelope.data;
    if (!res.ok || code !== 0) {
      throw new KyberApiError(`KyberSwap ${label} failed (HTTP ${res.status}, code ${code}): ${(message ?? "").slice(0, 200)}`, res.status, code);
    }
    return data;
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new KyberApiError(`KyberSwap ${what} has an unexpected shape`, null, null);
  return result.data;
}
