import { z } from "zod";
import { RELAY_CHAIN_INFO, RELAY_CHAINS, type RelayMove } from "./contracts.ts";
import { cleanText, type RelayQuote, RelayQuoteSchema, RelayQuoteV3Schema, type RelayStatusAnswer, RelayStatusSchema } from "./schema.ts";

/**
 * Relay's HTTP API, read only: it asks for quotes and reads the status of a request. It signs and sends nothing, and it believes
 * nothing it reads: the quote it returns is parsed down to the fields this adapter uses and then goes through `verifyRelayQuote`
 * (checks.ts) before any part of it is signed.
 *
 *   POST /quote/v3                     docs.relay.link/references/api/get-quote-v3 (an API key is required), asked when there is a key
 *   POST /quote/v2                     docs.relay.link/references/api/get-quote-v2, asked when there is none
 *   GET  /intents/status/v3?requestId  docs.relay.link/references/api/get-intents-status-v3 (no key needed)
 *
 * /quote/v2 is the endpoint that still answers without an API key (checked 2026-12-18). Relay deprecated it on 2026-11-25, throttles
 * keyless calls to it since 2026-12-11, cuts its rate in stages from 2027-01-09 and retires it on 2027-02-23; its successor
 * /quote/v3 requires a key (docs.relay.link/references/api/api_guides/migrating-to-quote-v3). So with a key every quote is asked of
 * v3 and without one of v2, and both answers come out as the same `RelayQuote` (schema.ts): v3's flat steps and new fees are read on
 * a strict schema of their own and anything it does not understand is refused. The checks, the order hash and the bridge adapter do
 * not know which endpoint answered. `sunset` on a v2 quote result carries Relay's `Sunset` header so the engine can log it.
 *
 * Quotes are spaced (one per `quoteMinIntervalMs`, 20 s without a key), a 429 backs off and retries, and a call that takes longer
 * than `timeoutMs` is abandoned. The key, when there is one, is passed in by the caller from its configuration (DIVERSIFY_RELAY_API_KEY);
 * it is sent only as the `x-api-key` header and is never logged or put in an error.
 */

export const RELAY_API_URL = "https://api.relay.link";

/**
 * Slippage the quote request asks for, basis points. Without it Relay picks its own (200 bps on the pairs measured), which would put
 * the order's guaranteed floor 2% under the quote; 30 bps puts it 0.3% under (measured 2026-12-18), inside DEFAULT_MAX_SLIPPAGE_PCT.
 */
export const DEFAULT_SLIPPAGE_BPS = 30;

/** Keyless: one quote per 20 s. With a key: Relay's default App limit is 50 quotes a minute (docs.relay.link/references/api/api-keys). */
const KEYLESS_QUOTE_INTERVAL_MS = 20_000;
const KEYED_QUOTE_INTERVAL_MS = 1_300;
/** Status has its own limit (200 a minute) and needs no key. */
const STATUS_INTERVAL_MS = 500;
const TIMEOUT_MS = 20_000;
const MAX_RETRIES = 3;
const BACKOFF_BASE_MS = 5_000;
const BACKOFF_MAX_MS = 120_000;
const MAX_BODY_CHARS = 1_000_000;

export type RelayErrorKind = "network" | "timeout" | "rate_limited" | "http" | "invalid";

export class RelayError extends Error {
  readonly kind: RelayErrorKind;
  readonly status: number | null;
  /** Relay's `errorCode` (RATE_LIMITED, AMOUNT_TOO_LOW, NO_ROUTES_FOUND, ...) when it sent one. */
  readonly errorCode: string | null;
  constructor(kind: RelayErrorKind, message: string, details: { status?: number; errorCode?: string | null } = {}) {
    super(message);
    this.name = "RelayError";
    this.kind = kind;
    this.status = details.status ?? null;
    this.errorCode = details.errorCode ?? null;
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface RelayClientOptions {
  baseUrl?: string;
  /** Optional `x-api-key`; read from the server's configuration by the caller, never written in code. */
  apiKey?: string;
  fetch?: FetchLike;
  /** Minimum gap between quote requests (default 20 s without a key, 1.3 s with one; 0 = none). */
  quoteMinIntervalMs?: number;
  statusMinIntervalMs?: number;
  timeoutMs?: number;
  /** Retries after a 429 (default 3), each after a longer pause: Relay's Retry-After when it sends one, else 5 s, 10 s, 20 s. */
  maxRetries?: number;
  backoffBaseMs?: number;
  /** Injected by tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface RelayQuoteResult {
  /** The answer cut down to the fields this adapter reads, the same whether /quote/v2 or /quote/v3 gave it. Still untrusted: pass it to verifyRelayQuote. */
  quote: RelayQuote;
  /** Which endpoint answered: v3 when the client had a key, v2 when it had none. */
  api: "v2" | "v3";
  /** When it arrived (ms), by our clock: Relay's answer carries no timestamp, so this is the quote's age reference. */
  receivedAtMs: number;
  /** Relay's `Sunset` header on this deprecated endpoint (an HTTP date), else null. */
  sunset: string | null;
}

/** Starts calls at least `minIntervalMs` apart, in the order they ask, across concurrent callers. */
class Spacer {
  private turn: Promise<void> = Promise.resolve();
  private lastStart = Number.NEGATIVE_INFINITY;
  private minIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(minIntervalMs: number, now: () => number, sleep: (ms: number) => Promise<void>) {
    this.minIntervalMs = minIntervalMs;
    this.now = now;
    this.sleep = sleep;
  }

  /** Applies to the calls that have not started yet; the spacing from the last start is kept. */
  setInterval(minIntervalMs: number): void {
    this.minIntervalMs = minIntervalMs;
  }

  wait(): Promise<void> {
    if (this.minIntervalMs <= 0) return Promise.resolve();
    const mine = this.turn.then(async () => {
      const pause = this.lastStart + this.minIntervalMs - this.now();
      if (pause > 0) await this.sleep(pause);
      this.lastStart = this.now();
    });
    this.turn = mine;
    return mine;
  }
}

/**
 * The quote request. v3 takes v2's request minus the parameters it dropped and refuses any it does not know, so nothing else is sent.
 * v3 also gets `includeProtocolData`, which Relay's input-validation guide has an integrator pass to receive the settlement order
 * (`protocol.v2`) the checks bind the deposit to; v2 returns it without being asked.
 */
function quoteBody(move: RelayMove, slippageBps: number, api: "v2" | "v3") {
  return {
    user: move.user,
    originChainId: RELAY_CHAIN_INFO[move.originChain].relayChainId,
    destinationChainId: RELAY_CHAIN_INFO[move.destChain].relayChainId,
    originCurrency: move.originCurrency,
    destinationCurrency: move.destCurrency,
    recipient: move.recipient,
    refundTo: move.refundTo,
    tradeType: "EXACT_INPUT",
    amount: move.amount.toString(),
    slippageTolerance: String(slippageBps),
    ...(api === "v3" && { includeProtocolData: true }),
  };
}

/**
 * The request that proves a key (Settings › Networks & keys › Test): the first recorded quote, ten USDC from Ethereum to Solana between
 * two public exchange wallets, asked of /quote/v3, which checks the key before it looks at anything else (a bad or missing key is a
 * 401 UNAUTHORIZED_QUOTE). With a key every quote is asked of v3, so the answer is read as a transfer's would be: a key whose answers
 * the engine refuses is not a working one. Read-only: nothing is signed, and the wallets are not ours.
 */
export function relayKeyProbe(apiKey: string): { url: string; init: RequestInit; unreadable: (answer: unknown) => string | null } {
  const move: RelayMove = {
    originChain: "ethereum",
    destChain: "solana",
    originCurrency: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
    destCurrency: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amount: 10_000_000n,
    user: "0x28C6c06298d514Db089934071355E5743bf21d60",
    recipient: "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9",
    refundTo: "0x28C6c06298d514Db089934071355E5743bf21d60",
  };
  return {
    url: `${RELAY_API_URL}/quote/v3`,
    init: {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify(quoteBody(move, DEFAULT_SLIPPAGE_BPS, "v3")),
    },
    unreadable: (answer) =>
      RelayQuoteV3Schema.safeParse(answer).success ? null : "The key works, but the engine can't read Relay's answer: transfers would not start with it",
  };
}

const ErrorBody = z.object({ message: z.string().optional(), errorCode: z.string().optional() });

const REQUEST_ID = /^0x[0-9a-fA-F]{64}$/;

export class RelayClient {
  private readonly baseUrl: string;
  private apiKey: string | undefined;
  /** What the caller asked for explicitly; without it the interval follows the key. */
  private readonly quoteIntervalOverride: number | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly backoffBaseMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly quotes: Spacer;
  private readonly statuses: Spacer;

  constructor(options: RelayClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? RELAY_API_URL).replace(/\/+$/, "");
    this.apiKey = options.apiKey || undefined;
    this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? MAX_RETRIES;
    this.backoffBaseMs = options.backoffBaseMs ?? BACKOFF_BASE_MS;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
    this.quoteIntervalOverride = options.quoteMinIntervalMs;
    this.quotes = new Spacer(this.quoteInterval(), this.now, this.sleep);
    this.statuses = new Spacer(options.statusMinIntervalMs ?? STATUS_INTERVAL_MS, this.now, this.sleep);
  }

  /**
   * Takes a new key (or none) from now on, and the quote spacing that goes with it unless the caller fixed one. The adapters and the
   * lane funder hold this client, so a key entered in the panel reaches them without rebuilding anything. A call already on its way
   * keeps the key it started with.
   */
  setApiKey(apiKey: string | undefined): void {
    this.apiKey = apiKey || undefined;
    this.quotes.setInterval(this.quoteInterval());
  }

  private quoteInterval(): number {
    return this.quoteIntervalOverride ?? (this.apiKey ? KEYED_QUOTE_INTERVAL_MS : KEYLESS_QUOTE_INTERVAL_MS);
  }

  /** An exact-input quote for `move`, with the slippage tolerance in basis points (default DEFAULT_SLIPPAGE_BPS). */
  async quote(move: RelayMove, options: { slippageBps?: number } = {}): Promise<RelayQuoteResult> {
    const slippageBps = options.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
    if (!RELAY_CHAINS.includes(move.originChain) || !RELAY_CHAINS.includes(move.destChain))
      throw new RangeError("Relay moves only between Ethereum, BNB Smart Chain and Solana");
    if (move.amount <= 0n) throw new RangeError("The amount must be positive");
    if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 10_000) throw new RangeError("slippageBps must be an integer from 0 to 10000");
    // The endpoint follows the key that is held now; the same key goes with the request, whatever happens while it waits its turn.
    const apiKey = this.apiKey;
    const api = apiKey ? "v3" : "v2";
    const body = JSON.stringify(quoteBody(move, slippageBps, api));
    const { json, headers } = await this.request(this.quotes, `/quote/${api}`, { method: "POST", body }, "quote", apiKey);
    const parsed = (api === "v3" ? RelayQuoteV3Schema : RelayQuoteSchema).safeParse(json);
    if (!parsed.success)
      throw new RelayError(
        "invalid",
        api === "v3"
          ? `Relay's /quote/v3 quote is not one this adapter accepts (${describe(parsed.error)})`
          : `Relay's quote does not have the documented shape (${describe(parsed.error)})`,
      );
    return { quote: parsed.data, api, receivedAtMs: this.now(), sunset: api === "v2" ? headers.get("sunset") : null };
  }

  /** Where a request stands. Only `success` and `refund` are final; confirm money by the wallet's balance, never by this alone. */
  async status(requestId: string): Promise<RelayStatusAnswer> {
    if (!REQUEST_ID.test(requestId)) throw new RangeError("A Relay request id is 0x and 64 hex digits");
    const { json } = await this.request(this.statuses, `/intents/status/v3?requestId=${requestId}`, { method: "GET" }, "status", this.apiKey);
    const parsed = RelayStatusSchema.safeParse(json);
    if (!parsed.success) throw new RelayError("invalid", `Relay's status does not have the documented shape (${describe(parsed.error)})`);
    return parsed.data;
  }

  private async request(
    spacer: Spacer,
    path: string,
    init: { method: string; body?: string },
    what: string,
    apiKey: string | undefined,
  ): Promise<{ json: unknown; headers: Headers }> {
    const headers = new Headers({ accept: "application/json" });
    if (init.body !== undefined) headers.set("content-type", "application/json");
    if (apiKey) headers.set("x-api-key", apiKey);

    for (let attempt = 0; ; attempt++) {
      await spacer.wait();
      const res = await this.send(`${this.baseUrl}${path}`, { ...init, headers }, what);
      const text = await this.read(res, what);
      if (res.status === 429) {
        const detail = errorDetail(text);
        if (attempt >= this.maxRetries)
          throw new RelayError("rate_limited", `Relay is rate limiting ${what} requests (429) and still did after ${attempt} retries`, {
            status: 429,
            errorCode: detail.errorCode,
          });
        await this.sleep(this.backoff(res, attempt));
        continue;
      }
      if (!res.ok) {
        const detail = errorDetail(text);
        if (res.status === 401 || res.status === 403)
          throw new RelayError(
            "http",
            apiKey
              ? `Relay refused the API key (${res.status}${detail.errorCode ? ` ${detail.errorCode}` : ""}): check the Relay key in Settings › Networks & keys`
              : `Relay needs an API key for ${what} requests (${res.status}${detail.errorCode ? ` ${detail.errorCode}` : ""}): add one in Settings › Networks & keys`,
            { status: res.status, errorCode: detail.errorCode },
          );
        throw new RelayError("http", refusal(what, res.status, detail), {
          status: res.status,
          errorCode: detail.errorCode,
        });
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new RelayError("invalid", `Relay ${what} answer is not JSON`, { status: res.status });
      }
      return { json, headers: res.headers };
    }
  }

  private async send(url: string, init: RequestInit, what: string): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError"))
        throw new RelayError("timeout", `Relay ${what} request took longer than ${this.timeoutMs} ms`);
      throw new RelayError("network", `Relay ${what} request failed: ${err instanceof Error ? cleanText(err.message, 120) : "unknown error"}`);
    }
  }

  private async read(res: Response, what: string): Promise<string> {
    let text: string;
    try {
      text = await res.text();
    } catch (err) {
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError"))
        throw new RelayError("timeout", `Relay ${what} answer took longer than ${this.timeoutMs} ms`);
      throw new RelayError("network", `Relay ${what} answer could not be read`);
    }
    if (text.length > MAX_BODY_CHARS)
      throw new RelayError("invalid", `Relay ${what} answer is larger than ${MAX_BODY_CHARS} characters`, { status: res.status });
    return text;
  }

  /** Relay's Retry-After (whole seconds) when it sends one, else base x 2^attempt; never longer than two minutes. */
  private backoff(res: Response, attempt: number): number {
    const header = res.headers.get("retry-after");
    const seconds = header !== null && /^\d{1,6}$/.test(header.trim()) ? Number(header) : null;
    return Math.min(seconds !== null ? seconds * 1000 : this.backoffBaseMs * 2 ** attempt, BACKOFF_MAX_MS);
  }
}

/**
 * What Relay's refusal says. Relay tries the fill before it quotes: DESTINATION_TX_FAILED is that trial failing on the destination chain,
 * for one, the coin's issuer blocking the recipient ("Blacklistable: account is blacklisted", read on 2026-12-24,
 * docs/research/2026-12-24-bridge-routes.md). It is the receiving wallet's matter, not an outage, and the answer says so.
 */
function refusal(what: string, status: number, detail: { message: string | null; errorCode: string | null }): string {
  if (detail.errorCode === "DESTINATION_TX_FAILED")
    return `Relay could not pay the receiving wallet when it tried the transfer${detail.message ? ` (${detail.message})` : ""}: the coin or the chain refuses that payment. Nothing was sent`;
  return `Relay ${what} request answered ${status}${detail.message ? `: ${detail.message}` : ""}`;
}

function errorDetail(text: string): { message: string | null; errorCode: string | null } {
  try {
    const parsed = ErrorBody.safeParse(JSON.parse(text));
    if (parsed.success)
      return {
        message: parsed.data.message ? cleanText(parsed.data.message) : null,
        errorCode: parsed.data.errorCode ? cleanText(parsed.data.errorCode, 64) : null,
      };
  } catch {
    // not JSON: a proxy's error page; the status says enough
  }
  return { message: null, errorCode: null };
}

function describe(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}
