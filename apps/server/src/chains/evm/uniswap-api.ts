import { z } from "zod";
import { UNIVERSAL_ROUTER_VERSION, type UniswapSwapTx } from "./uniswap-guard.ts";

/**
 * Uniswap Trading API (https://trade-api.gateway.uniswap.org/v1), as documented at developers.uniswap.org/docs/trading/swapping-api and
 * in its OpenAPI document (/v1/api.json): POST /quote returns the route, and for a classic route the ready-to-send transaction (`swapTransaction`);
 * when it is absent (the wallet has no allowance yet) POST /swap builds it from the quote. Only a key is sent with the request, and the
 * wallet's address: no secret, no signature. The transaction is checked by uniswap-guard.ts before anything is signed.
 */
export const UNISWAP_API_URL = "https://trade-api.gateway.uniswap.org/v1";
const REQUEST_TIMEOUT_MS = 10_000;
/** The free tier allows about six requests a second (docs FAQ); this stays under it. */
const MIN_INTERVAL_MS = 200;
const NATIVE_ADDRESS = "0x0000000000000000000000000000000000000000";

export class UniswapApiError extends Error {
  readonly status: number | null;
  readonly code: string | null;
  constructor(message: string, status: number | null, code: string | null) {
    super(message);
    this.name = "UniswapApiError";
    this.status = status;
    this.code = code;
  }
  /** Uniswap answered, and the answer is "no route for this" (a 404 with an errorCode), as opposed to an outage, a bad key or a rate limit. */
  get noRoute(): boolean {
    return this.status === 404;
  }
}

const Amount = z.string().regex(/^\d+$/);
const SwapTx = z.looseObject({ to: z.string(), from: z.string().nullish(), data: z.string(), value: z.string(), chainId: z.number() });
const PoolInRoute = z.looseObject({ type: z.string().nullish() });
const QuoteResponse = z.looseObject({
  routing: z.string(),
  requestId: z.string().nullish(),
  quote: z.looseObject({
    input: z.looseObject({ token: z.string().nullish(), amount: Amount }),
    output: z.looseObject({ token: z.string().nullish(), amount: Amount, recipient: z.string().nullish() }),
    swapper: z.string().nullish(),
    chainId: z.number().nullish(),
    priceImpact: z.number().nullish(),
    /** The swap's network fee, wei. */
    gasFee: z.string().nullish(),
    route: z.array(z.array(PoolInRoute)).nullish(),
  }),
  swapTransaction: SwapTx.nullish(),
});
export type UniswapQuote = z.infer<typeof QuoteResponse>;
const SwapResponse = z.looseObject({ swap: SwapTx });

export interface UniswapQuoteParams {
  chainId: number;
  /** Token addresses; null is the chain's native coin. */
  tokenIn: string | null;
  tokenOut: string | null;
  amount: bigint;
  /** Absent: a price-only quote. */
  swapper?: string;
  slippageBps: number;
  /**
   * An executable quote: classic routes through V2 and V3 pools only (the protocols the guard reads), with the Permit2 allowance as a
   * transaction of the wallet's own, for the exact amount. Otherwise the API chooses freely, UniswapX included.
   */
  executable: boolean;
}

export interface UniswapApiOptions {
  apiKey: string;
  baseUrl?: string;
  /** Minimum gap between requests (default 200 ms; 0 = none). */
  minIntervalMs?: number;
}

export class UniswapApiClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly minIntervalMs: number;
  private turn: Promise<void> = Promise.resolve();
  private lastStart = 0;

  constructor(options: UniswapApiOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? UNISWAP_API_URL).replace(/\/+$/, "");
    this.minIntervalMs = options.minIntervalMs ?? MIN_INTERVAL_MS;
  }

  async quote(params: UniswapQuoteParams): Promise<UniswapQuote> {
    const body = {
      type: "EXACT_INPUT",
      amount: params.amount.toString(),
      tokenInChainId: params.chainId,
      tokenOutChainId: params.chainId,
      tokenIn: params.tokenIn ?? NATIVE_ADDRESS,
      tokenOut: params.tokenOut ?? NATIVE_ADDRESS,
      slippageTolerance: params.slippageBps / 100,
      ...(params.swapper ? { swapper: params.swapper } : {}),
      ...(params.executable ? { protocols: ["V2", "V3"], routingPreference: "BEST_PRICE", permitAmount: "EXACT", generatePermitAsTransaction: true } : {}),
    };
    return parse(QuoteResponse, await this.post("/quote", body), "quote");
  }

  /** The transaction for a quote (POST /swap), when the quote answer carried none. The quote is sent back untouched. */
  async swap(quote: UniswapQuote["quote"]): Promise<UniswapSwapTx> {
    return parse(SwapResponse, await this.post("/swap", { quote }), "swap").swap;
  }

  private async waitForTurn(): Promise<void> {
    if (this.minIntervalMs <= 0) return;
    const mine = this.turn.then(async () => {
      const wait = this.lastStart + this.minIntervalMs - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastStart = Date.now();
    });
    this.turn = mine;
    await mine;
  }

  private async post(path: string, body: unknown): Promise<unknown> {
    await this.waitForTurn();
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: {
          "x-api-key": this.apiKey,
          "x-universal-router-version": UNIVERSAL_ROUTER_VERSION,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new UniswapApiError(`Uniswap API ${path} request failed: ${err instanceof Error ? err.message : String(err)}`, null, null);
    }
    if (!res.ok) throw await httpError(res, path);
    try {
      return await res.json();
    } catch {
      throw new UniswapApiError(`Uniswap API ${path} returned invalid JSON`, res.status, null);
    }
  }
}

async function httpError(res: Response, path: string): Promise<UniswapApiError> {
  const text = await res.text().catch(() => "");
  let message = text.slice(0, 200);
  let code: string | null = null;
  try {
    const body: unknown = JSON.parse(text);
    if (body && typeof body === "object") {
      const { detail, message: m, error, errorCode } = body as Record<string, unknown>;
      const said = [detail, m, error].find((v): v is string => typeof v === "string");
      if (said) message = said.slice(0, 200);
      if (typeof errorCode === "string") code = errorCode;
    }
  } catch {
    // Not JSON: keep the raw text snippet.
  }
  if (res.status === 429) return new UniswapApiError("Uniswap API rate limit reached (HTTP 429)", 429, code);
  if (res.status === 401 || res.status === 403) return new UniswapApiError(`Uniswap API refused the key (HTTP ${res.status})`, res.status, code);
  return new UniswapApiError(`Uniswap API ${path} failed (HTTP ${res.status})${code ? ` ${code}` : ""}: ${message}`, res.status, code);
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new UniswapApiError(`Uniswap API ${what} has an unexpected shape`, null, null);
  return result.data;
}
