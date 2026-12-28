import { z } from "zod";
import { CHAINS } from "@diversify/shared";
import { QUOTE_ONLY_WALLET } from "../types.ts";

/**
 * CoW Protocol's order book API, its quote alone: POST /{network}/api/v1/quote (docs.cow.fi/cow-protocol/integrate/api and
 * cowprotocol/services, crates/orderbook/openapi.yml, both read 2026-12-28). It answers what solvers would pay for an order, after the
 * network's and the protocol's fees. No key. Only the tokens and the amount are sent: `from` is required and names nobody, never a wallet
 * of ours. Nothing here signs or places an order, and no transaction comes back.
 *
 * `priceQuality: "verified"` asks CoW to simulate the answer; its `verified` says whether that worked. With "optimal" CoW skips the
 * simulation, so `verified` is always false and says nothing (openapi.yml, PriceQuality). Read 2026-12-28: true for WETH and BTCB, false
 * for each of 18 quotes of tokenized stocks and 150 more the same morning (docs/research/2026-12-28-stock-routes.md).
 */
export const COW_API_URL = "https://api.cow.fi";
/** Network names in the API's paths, by EVM chain id. */
export const COW_NETWORK: Readonly<Record<number, string>> = Object.fromEntries(
  Object.values(CHAINS).flatMap((c) => (c.evmChainId !== undefined && c.slugs?.cow ? [[c.evmChainId, c.slugs.cow]] : [])),
);
/** CoW's stand-in for a chain's native coin; it can be bought, not sold. */
export const COW_NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

/** Shorter than a venue that is bought at gets: a measurement waits for this answer and needs none of it. */
const REQUEST_TIMEOUT_MS = 5_000;
/** The answers' headers allow 120 quotes a minute (x-ratelimit-limit-minute, 2026-12-28) and 1,000 an hour, which the measuring budget stays far under. */
const MIN_INTERVAL_MS = 500;
/** After a 429, a refusal or an outage the client stays away this long, doubling with each one in a row up to the maximum; a Retry-After header wins. */
const BACKOFF_BASE_MS = 2_000;
const BACKOFF_MAX_MS = 60_000;
/** A request that would have to wait longer than this for its turn fails at once: a price that is only shown holds nobody up. */
const MAX_WAIT_MS = 5_000;

/** CoW's answers that say "nothing for this swap now" (PriceEstimationError in openapi.yml). */
const NO_ROUTE = new Set([
  "NoLiquidity",
  "InsufficientLiquidity",
  "UnsupportedToken",
  "SellAmountDoesNotCoverFee",
  "TokenTemporarilySuspended",
  "TradingOutsideAllowedWindow",
]);

export class CowApiError extends Error {
  readonly status: number | null;
  /** CoW's `errorType` (NoLiquidity, SellAmountDoesNotCoverFee, ...), or null. */
  readonly code: string | null;
  constructor(message: string, status: number | null, code: string | null) {
    super(message);
    this.name = "CowApiError";
    this.status = status;
    this.code = code;
  }
  /** CoW answered, and the answer is "nothing for this": no solver takes the token, the size or the hour. */
  get noRoute(): boolean {
    return this.code !== null && NO_ROUTE.has(this.code);
  }
  /** CoW could not answer, or refuses this client (403): that says nothing about the token. */
  get transient(): boolean {
    if (this.noRoute) return false;
    return this.status === null || this.status === 429 || this.status === 401 || this.status === 403 || this.status >= 500;
  }
}

const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const Amount = z.string().regex(/^\d+$/);
const QuoteAnswer = z.looseObject({
  quote: z.looseObject({
    sellToken: Address,
    buyToken: Address,
    /** What is sold once the network costs are taken; with `feeAmount` it makes up the amount asked for. */
    sellAmount: Amount,
    /** What arrives, after the network costs and the protocol's fee. */
    buyAmount: Amount,
    feeAmount: Amount,
    kind: z.literal("sell"),
  }),
  verified: z.boolean(),
});
const Failure = z.looseObject({ errorType: z.string(), description: z.string().nullish() });

export interface CowQuote {
  sellToken: string;
  buyToken: string;
  /** The whole input, network costs included. */
  amountIn: bigint;
  amountOut: bigint;
  /** CoW simulated the answer and it held; false: it couldn't. */
  verified: boolean;
}

export interface CowApiOptions {
  baseUrl?: string;
  /** Minimum gap between requests (default 500 ms; 0 = none). */
  minIntervalMs?: number;
  /** First wait after a 429 (default 2 s). */
  backoffMs?: number;
}

export class CowApiClient {
  private readonly baseUrl: string;
  private readonly minIntervalMs: number;
  private readonly backoffBaseMs: number;
  private turn: Promise<void> = Promise.resolve();
  private lastStart = 0;
  private coolUntil = 0;
  private throttled = 0;

  constructor(options: CowApiOptions = {}) {
    this.baseUrl = (options.baseUrl ?? COW_API_URL).replace(/\/+$/, "");
    this.minIntervalMs = options.minIntervalMs ?? MIN_INTERVAL_MS;
    this.backoffBaseMs = options.backoffMs ?? BACKOFF_BASE_MS;
  }

  /** What an order selling `amount` of `sellToken` would get. `buyToken` null: the chain's native coin. */
  async quote(params: { chainId: number; sellToken: string; buyToken: string | null; amount: bigint }): Promise<CowQuote> {
    const network = COW_NETWORK[params.chainId];
    if (!network) throw new CowApiError(`CoW Protocol has no pinned network name for chain ${params.chainId}`, null, null);
    await this.waitForTurn();
    const { status, json } = await this.post(`/${network}/api/v1/quote`, {
      sellToken: params.sellToken,
      buyToken: params.buyToken ?? COW_NATIVE,
      from: QUOTE_ONLY_WALLET.evm,
      kind: "sell",
      sellAmountBeforeFee: params.amount.toString(),
      priceQuality: "verified",
    });
    if (status !== 200) throw failureOf(status, json);
    const answer = QuoteAnswer.safeParse(json);
    if (!answer.success) throw new CowApiError("CoW Protocol quote has an unexpected shape", null, null);
    const { quote, verified } = answer.data;
    return {
      sellToken: quote.sellToken,
      buyToken: quote.buyToken,
      amountIn: BigInt(quote.sellAmount) + BigInt(quote.feeAmount),
      amountOut: BigInt(quote.buyAmount),
      verified,
    };
  }

  private async waitForTurn(): Promise<void> {
    const mine = this.turn.then(async () => {
      const wait = Math.max(this.lastStart + this.minIntervalMs, this.coolUntil) - Date.now();
      if (wait > MAX_WAIT_MS) throw new CowApiError(`CoW Protocol rate limit reached: cooling down for ${Math.ceil(wait / 1000)} s`, 429, null);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastStart = Date.now();
    });
    // A refusal to queue behind a cool-down belongs to this request only.
    this.turn = mine.catch(() => undefined);
    await mine;
  }

  private cool(retryAfter: string | null): void {
    const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
    const backoff = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : this.backoffBaseMs * 2 ** this.throttled;
    this.throttled++;
    this.coolUntil = Date.now() + Math.min(backoff, BACKOFF_MAX_MS);
  }

  private async post(path: string, body: unknown): Promise<{ status: number; json: unknown }> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      this.cool(null);
      throw new CowApiError(`CoW Protocol quote request failed: ${err instanceof Error ? err.message : String(err)}`, null, null);
    }
    if (res.status === 429 || res.status === 403 || res.status >= 500) this.cool(res.headers.get("retry-after"));
    else this.throttled = 0;
    // An error page instead of JSON reads as null and is reported with its status.
    return { status: res.status, json: await res.json().catch(() => null) };
  }
}

function failureOf(status: number, json: unknown): CowApiError {
  if (status === 429) return new CowApiError("CoW Protocol rate limit reached (HTTP 429)", 429, null);
  const failure = Failure.safeParse(json);
  const code = failure.success ? failure.data.errorType : null;
  if (status === 401 || status === 403) return new CowApiError(`CoW Protocol refused the request (HTTP ${status})`, status, code);
  const said = failure.success ? `, ${code}): ${(failure.data.description ?? "").slice(0, 200)}` : ")";
  return new CowApiError(`CoW Protocol quote failed (HTTP ${status}${said}`, status, code);
}
