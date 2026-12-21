import { z } from "zod";
import { JUPITER_MIN_INTERVAL_MS } from "@diversify/shared";
import { noteWait } from "../../lib/wait-meter.ts";
import { currentRpcPriority } from "../../lib/rpc-priority.ts";

/**
 * Jupiter Metis Swap API v1 (GET /quote, POST /swap) and Token API v2 (search).
 *
 * Only public keys and quote data are sent. Jupiter returns an unsigned transaction and the driver
 * signs it locally, so no secret ever leaves the process.
 *
 * lite-api.jup.ag is being retired in favour of api.jup.ag, which is keyless at 0.5 RPS and takes an
 * optional `x-api-key` for higher limits (https://developers.jup.ag/docs/portal/migration).
 */
export const DEFAULT_JUPITER_BASE_URL = "https://api.jup.ag/swap/v1";
export const JUPITER_TOKEN_SEARCH_URL = "https://api.jup.ag/tokens/v2/search";
const REQUEST_TIMEOUT_MS = 10_000;
/** /execute lands the transaction and polls its confirmation before it answers. */
const EXECUTE_TIMEOUT_MS = 45_000;
const LABELS_TTL_MS = 24 * 3_600_000;
const NO_ROUTE_CODES = new Set(["NO_ROUTES_FOUND", "COULD_NOT_FIND_ANY_ROUTE", "TOKEN_NOT_TRADABLE"]);

export class JupiterError extends Error {
  readonly status: number | null;
  readonly code: string | null;
  constructor(message: string, status: number | null, code: string | null) {
    super(message);
    this.name = "JupiterError";
    this.status = status;
    this.code = code;
  }
  /** Jupiter answered, and the answer is "this pair cannot be routed" (as opposed to an outage or rate limit). */
  get noRoute(): boolean {
    return this.code !== null && NO_ROUTE_CODES.has(this.code);
  }
}

const QuoteResponse = z.looseObject({
  inputMint: z.string(),
  inAmount: z.string(),
  outputMint: z.string(),
  outAmount: z.string(),
  otherAmountThreshold: z.string(),
  swapMode: z.string(),
  slippageBps: z.number(),
  priceImpactPct: z.string(),
  routePlan: z.array(z.looseObject({ swapInfo: z.looseObject({ label: z.string().nullish() }) })),
});
export type JupiterQuote = z.infer<typeof QuoteResponse>;

const SwapResponse = z.looseObject({
  swapTransaction: z.string().min(1),
  lastValidBlockHeight: z.coerce.number().int().positive(),
  prioritizationFeeLamports: z.number().nullish(),
  /** Price per compute unit Jupiter picked; `estimated` is the uncapped market figure. */
  prioritizationType: z
    .looseObject({
      computeBudget: z.looseObject({ microLamports: z.number(), estimatedMicroLamports: z.number().nullish() }).nullish(),
    })
    .nullish(),
  simulationError: z.unknown().nullish(),
});
export type JupiterSwap = z.infer<typeof SwapResponse>;

const OrderResponse = z.looseObject({
  outAmount: z.string().regex(/^\d+$/).nullish(),
  priceImpactPct: z.union([z.string(), z.number()]).nullish(),
  router: z.string().nullish(),
  error: z.string().nullish(),
  errorMessage: z.string().nullish(),
});
export interface OrderQuote {
  outAmount: bigint | null;
  priceImpactBps: number | null;
  router: string | null;
  /** Why there is no amount, as Jupiter says it (e.g. outside market hours). */
  error: string | null;
}

/** GET /swap/v2/order with a taker: the quote and the transaction to sign. Fields as documented at developers.jup.ag/docs/api-reference/swap/order. */
const OrderTransactionResponse = z.looseObject({
  inputMint: z.string(),
  outputMint: z.string(),
  inAmount: z.string().regex(/^\d+$/),
  outAmount: z.string().regex(/^\d+$/),
  otherAmountThreshold: z.string().regex(/^\d+$/).nullish(),
  priceImpactPct: z.union([z.string(), z.number()]).nullish(),
  router: z.string(),
  requestId: z.string().min(1).nullish(),
  /** Base64 transaction. Absent without a taker; "" when the router priced the swap but could not build it (see errorCode). */
  transaction: z.string().nullish(),
  taker: z.string().nullish(),
  feeBps: z.number().nullish(),
  signatureFeePayer: z.string().nullish(),
  expireAt: z.union([z.string(), z.number()]).nullish(),
  errorCode: z.number().nullish(),
  errorMessage: z.string().nullish(),
  error: z.string().nullish(),
});
export type JupiterOrder = z.infer<typeof OrderTransactionResponse>;

/** POST /swap/v2/execute. `code` 0 is success, negative values are the documented failures (developers.jup.ag/docs/swap/order-and-execute). */
const ExecuteResponse = z.looseObject({
  status: z.enum(["Success", "Failed"]),
  signature: z.string().nullish(),
  code: z.number(),
  error: z.string().nullish(),
  totalInputAmount: z.string().nullish(),
  totalOutputAmount: z.string().nullish(),
});
export type JupiterExecution = z.infer<typeof ExecuteResponse>;

const TokenSearchResponse = z.array(
  z.looseObject({
    id: z.string(),
    name: z.string().nullish(),
    symbol: z.string().nullish(),
    decimals: z.number().nullish(),
    audit: z
      .looseObject({
        topHoldersPercentage: z.number().nullish(),
        isSus: z.boolean().nullish(),
      })
      .nullish(),
  }),
);
export interface JupiterToken {
  id: string;
  name: string | null;
  symbol: string | null;
  topHoldersPercentage: number | null;
  suspicious: boolean;
}

export interface QuoteParams {
  inputMint: string;
  outputMint: string;
  amount: bigint;
  slippageBps: number;
  /** Venue labels the route must not use (`swapInfo.label`), the documented `excludeDexes`. */
  excludeDexes?: readonly string[];
}

/**
 * Jupiter's priority levels are percentiles of the local fee market (the writable accounts of the
 * route) over the last 20 slots: medium = 25th, high = 50th, veryHigh = 75th. There is nothing below medium.
 */
export type JupiterPriorityLevel = "medium" | "high" | "veryHigh";

export interface SwapParams {
  /** The raw object returned by `quote()`, passed back untouched. */
  quoteResponse: unknown;
  userPublicKey: string;
  priority: { level: JupiterPriorityLevel; maxLamports: number };
  /** Simulate the swap to size the compute-unit limit (default true). The priority fee is price x limit. */
  dynamicComputeUnitLimit?: boolean;
  /**
   * Token account that receives the output instead of the wallet's own (direct delivery to another owner). Jupiter assumes
   * it is already initialized. Native SOL delivery (`nativeDestinationAccount`) is deliberately not offered: it needs
   * instructionVersion V2, which the v1 reference does not document.
   */
  destinationTokenAccount?: string;
}

export interface JupiterOptions {
  baseUrl?: string;
  apiKey?: string;
  /** Minimum gap between requests (default 2100 ms keyless, 1100 ms with a key; 0 = none). */
  minIntervalMs?: number;
}

export class JupiterClient {
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly minIntervalMs: number;
  /** Requests waiting for their turn, in the order they came. */
  private readonly waiters: { background: boolean; go: () => void }[] = [];
  private pumping = false;
  private labels: { at: number; byProgram: Record<string, string> } | null = null;
  private lastStart = 0;

  constructor(options: JupiterOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_JUPITER_BASE_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey || undefined;
    this.minIntervalMs = options.minIntervalMs ?? JUPITER_MIN_INTERVAL_MS[this.apiKey ? "keyed" : "keyless"];
  }

  async quote(params: QuoteParams): Promise<{ raw: unknown; data: JupiterQuote }> {
    const query = new URLSearchParams({
      inputMint: params.inputMint,
      outputMint: params.outputMint,
      amount: params.amount.toString(),
      slippageBps: String(params.slippageBps),
      restrictIntermediateTokens: "true",
    });
    if (params.excludeDexes?.length) query.set("excludeDexes", params.excludeDexes.join(","));
    const raw = await this.request(`${this.baseUrl}/quote?${query}`, { method: "GET" }, "quote");
    return { raw, data: parse(QuoteResponse, raw, "quote response") };
  }

  /** The label routes carry for a venue's program (GET /program-id-to-label), read once a day; null: not a venue, or not known now. */
  async venueLabel(programId: string): Promise<string | null> {
    if (!this.labels || Date.now() - this.labels.at > LABELS_TTL_MS) {
      try {
        const raw = await this.request(`${this.baseUrl}/program-id-to-label`, { method: "GET" }, "venue labels");
        this.labels = { at: Date.now(), byProgram: parse(z.record(z.string(), z.string()), raw, "venue labels") };
      } catch {
        // Only narrows what a retry leaves out: without it every venue of the failed route is.
        return this.labels?.byProgram[programId] ?? null;
      }
    }
    return this.labels.byProgram[programId] ?? null;
  }

  async swap(params: SwapParams): Promise<JupiterSwap> {
    parse(QuoteResponse, params.quoteResponse, "quote payload");
    const body = {
      quoteResponse: params.quoteResponse,
      userPublicKey: params.userPublicKey,
      wrapAndUnwrapSol: true,
      ...(params.destinationTokenAccount ? { destinationTokenAccount: params.destinationTokenAccount } : {}),
      dynamicComputeUnitLimit: params.dynamicComputeUnitLimit ?? true,
      prioritizationFeeLamports: {
        priorityLevelWithMaxLamports: { maxLamports: params.priority.maxLamports, priorityLevel: params.priority.level },
      },
    };
    const raw = await this.request(
      `${this.baseUrl}/swap`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      "swap",
    );
    return parse(SwapResponse, raw, "swap response");
  }

  /**
   * A quote from Jupiter's Swap API V2 order endpoint (GET /swap/v2/order without a taker: no transaction is built; it replaced
   * Ultra v1, which Jupiter no longer maintains). It also routes through
   * other aggregators and market makers (RFQ) that the Metis quote above doesn't reach, so it can price a token the Metis route
   * prices badly or not at all (seen: ASMLx 1 USDC at 76% impact on Metis, 2.5% here; Ondo tokens only here, in market
   * hours). Read-only here; the transaction the same endpoint builds for a taker is `order()`, which the driver only signs after order-guard.ts.
   * An answer with `error` and no amount ("not available outside of market hours") is returned, not thrown.
   */
  async orderQuote(params: { inputMint: string; outputMint: string; amount: bigint }): Promise<OrderQuote> {
    const query = new URLSearchParams({ inputMint: params.inputMint, outputMint: params.outputMint, amount: params.amount.toString() });
    const raw = await this.request(`${this.rootUrl()}/swap/v2/order?${query}`, { method: "GET" }, "order quote");
    const parsed = OrderResponse.safeParse(raw);
    if (!parsed.success) throw new JupiterError("Jupiter order quote has an unexpected shape", null, null);
    const d = parsed.data;
    const impact = d.priceImpactPct === undefined || d.priceImpactPct === null ? null : Number(d.priceImpactPct);
    // Third-party text: kept short and printable before it is stored or shown.
    const clean = (s: string | null | undefined, max: number) => (s ? s.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : null);
    return {
      outAmount: d.outAmount ? BigInt(d.outAmount) : null,
      priceImpactBps: impact !== null && Number.isFinite(impact) ? Math.round(Math.max(0, impact) * 10_000) : null,
      router: clean(d.router, 40),
      error: clean(d.error ?? d.errorMessage, 200),
    };
  }

  /**
   * The quote and the transaction to sign for `taker` (GET /swap/v2/order). `excludeRouters` leaves out routers whose transactions the
   * caller cannot verify. A router that priced the swap but could not build it (insufficient funds, no token account) answers with an
   * empty transaction and `errorCode`; that is returned, not thrown. HTTP errors ("Failed to get quotes" is a 400) throw.
   */
  async order(params: { inputMint: string; outputMint: string; amount: bigint; taker: string; excludeRouters?: readonly string[] }): Promise<JupiterOrder> {
    const query = new URLSearchParams({ inputMint: params.inputMint, outputMint: params.outputMint, amount: params.amount.toString(), taker: params.taker });
    if (params.excludeRouters?.length) query.set("excludeRouters", params.excludeRouters.join(","));
    const raw = await this.request(`${this.rootUrl()}/swap/v2/order?${query}`, { method: "GET" }, "order");
    return parse(OrderTransactionResponse, raw, "order response");
  }

  /**
   * POST /swap/v2/execute: Jupiter lands the signed transaction (adding the market maker's signature for an RFQ fill) and answers when it
   * is confirmed or has failed. Its own rate-limit bucket, so it is not queued behind quotes. A 400 carries `{ error, code }`
   * about the transaction or the order and is returned as a failed execution; anything else non-2xx throws.
   */
  async execute(params: { signedTransaction: string; requestId: string }): Promise<JupiterExecution> {
    const headers = new Headers({ accept: "application/json", "content-type": "application/json" });
    if (this.apiKey) headers.set("x-api-key", this.apiKey);
    let res: Response;
    try {
      res = await fetch(`${this.rootUrl()}/swap/v2/execute`, {
        method: "POST",
        headers,
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(EXECUTE_TIMEOUT_MS),
      });
    } catch (err) {
      throw new JupiterError(`Jupiter execute request failed: ${err instanceof Error ? err.message : String(err)}`, null, null);
    }
    if (!res.ok && res.status !== 400) throw await httpError(res, "execute");
    const body: unknown = await res.json().catch(() => null);
    if (res.status === 400) {
      const failed = z.looseObject({ error: z.string().nullish(), code: z.number().nullish() }).safeParse(body);
      const detail = failed.success ? failed.data : {};
      return { status: "Failed", code: detail.code ?? -3, error: (detail.error ?? "Jupiter refused the transaction").slice(0, 200) };
    }
    return parse(ExecuteResponse, body, "execute response");
  }

  /** The API root (https://api.jup.ag) the Swap API V1 base URL sits under. */
  private rootUrl(): string {
    return this.baseUrl.replace(/\/swap\/v1$/, "");
  }

  /** Token API lookup by mint. Null when Jupiter does not list the mint. */
  async findToken(mint: string): Promise<JupiterToken | null> {
    const raw = await this.request(`${JUPITER_TOKEN_SEARCH_URL}?${new URLSearchParams({ query: mint })}`, { method: "GET" }, "token search");
    const hit = parse(TokenSearchResponse, raw, "token search response").find((t) => t.id === mint);
    if (!hit) return null;
    return {
      id: hit.id,
      name: hit.name ?? null,
      symbol: hit.symbol ?? null,
      topHoldersPercentage: hit.audit?.topHoldersPercentage ?? null,
      suspicious: hit.audit?.isSus === true,
    };
  }

  /**
   * Requests start at least `minIntervalMs` apart, first come first served, except that background work (catalog, the liquidity
   * measurer: RPC priority 3) waits for every other request queued meanwhile: a buy never waits behind measuring (ADR 0007).
   */
  private waitForTurn(): Promise<void> {
    if (this.minIntervalMs <= 0) return Promise.resolve();
    const background = currentRpcPriority() >= 3;
    return new Promise<void>((go) => {
      this.waiters.push({ background, go });
      void this.pump();
    });
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.waiters.length > 0) {
        const wait = this.lastStart + this.minIntervalMs - Date.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        const first = this.waiters.findIndex((w) => !w.background);
        const [next] = this.waiters.splice(first === -1 ? 0 : first, 1);
        this.lastStart = Date.now();
        next?.go();
      }
    } finally {
      this.pumping = false;
    }
  }

  private async request(url: string, init: RequestInit, what: string): Promise<unknown> {
    const queued = Date.now();
    await this.waitForTurn();
    noteWait("pacing", Date.now() - queued);
    const headers = new Headers(init.headers);
    headers.set("accept", "application/json");
    if (this.apiKey) headers.set("x-api-key", this.apiKey);

    let res: Response;
    try {
      res = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
      throw new JupiterError(`Jupiter ${what} request failed: ${err instanceof Error ? err.message : String(err)}`, null, null);
    }
    if (!res.ok) throw await httpError(res, what);
    try {
      return await res.json();
    } catch {
      throw new JupiterError(`Jupiter ${what} returned invalid JSON`, res.status, null);
    }
  }
}

async function httpError(res: Response, what: string): Promise<JupiterError> {
  const text = await res.text().catch(() => "");
  let message = text.slice(0, 200);
  let code: string | null = null;
  try {
    const body: unknown = JSON.parse(text);
    if (body && typeof body === "object") {
      const { error, errorCode } = body as { error?: unknown; errorCode?: unknown };
      if (typeof error === "string") message = error.slice(0, 200);
      if (typeof errorCode === "string") code = errorCode;
    }
  } catch {
    // Not JSON: keep the raw text snippet.
  }
  if (res.status === 429) {
    return new JupiterError("Jupiter rate limit reached (HTTP 429); configure a Jupiter API key for a higher limit", 429, code);
  }
  return new JupiterError(`Jupiter ${what} failed (HTTP ${res.status}): ${message}`, res.status, code);
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new JupiterError(`Jupiter ${what} has an unexpected shape`, null, null);
  return result.data;
}
