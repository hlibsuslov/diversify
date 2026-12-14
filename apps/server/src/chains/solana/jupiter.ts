import { z } from "zod";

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
/** Keyless access is 0.5 RPS and was seen to answer 429 at 1.2 s spacing; the free key tier is 1 RPS. */
const KEYLESS_MIN_INTERVAL_MS = 2_100;
const KEYED_MIN_INTERVAL_MS = 1_100;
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
  /** Requests queue behind this promise so they start at least `minIntervalMs` apart. */
  private turn: Promise<void> = Promise.resolve();
  private lastStart = 0;

  constructor(options: JupiterOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_JUPITER_BASE_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey || undefined;
    this.minIntervalMs = options.minIntervalMs ?? (this.apiKey ? KEYED_MIN_INTERVAL_MS : KEYLESS_MIN_INTERVAL_MS);
  }

  async quote(params: QuoteParams): Promise<{ raw: unknown; data: JupiterQuote }> {
    const query = new URLSearchParams({
      inputMint: params.inputMint,
      outputMint: params.outputMint,
      amount: params.amount.toString(),
      slippageBps: String(params.slippageBps),
      restrictIntermediateTokens: "true",
    });
    const raw = await this.request(`${this.baseUrl}/quote?${query}`, { method: "GET" }, "quote");
    return { raw, data: parse(QuoteResponse, raw, "quote response") };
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
   * hours). Read-only here: such a route is not executed by this engine (its transactions can't be checked by the swap guard).
   * An answer with `error` and no amount ("not available outside of market hours") is returned, not thrown.
   */
  async orderQuote(params: { inputMint: string; outputMint: string; amount: bigint }): Promise<OrderQuote> {
    const query = new URLSearchParams({ inputMint: params.inputMint, outputMint: params.outputMint, amount: params.amount.toString() });
    const base = this.baseUrl.replace(/\/swap\/v1$/, "");
    const raw = await this.request(`${base}/swap/v2/order?${query}`, { method: "GET" }, "order quote");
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

  private waitForTurn(): Promise<void> {
    if (this.minIntervalMs <= 0) return Promise.resolve();
    const mine = this.turn.then(async () => {
      const wait = this.lastStart + this.minIntervalMs - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastStart = Date.now();
    });
    this.turn = mine;
    return mine;
  }

  private async request(url: string, init: RequestInit, what: string): Promise<unknown> {
    await this.waitForTurn();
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
