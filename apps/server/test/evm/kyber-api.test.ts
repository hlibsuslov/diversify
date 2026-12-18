import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KYBER_API_URL, KYBER_GATEWAY_URL, KYBER_NATIVE, KyberApiClient, KyberApiError } from "../../src/chains/evm/kyber-api.ts";
import { buildOf, fixture, routesOf, WALLET } from "./kyber-fixtures.ts";

/** The KyberSwap client: what it asks, what it will read back, how it names a failure, and how it keeps to the public rate limit. No network. */

interface Call {
  method: string;
  url: URL;
  headers: Headers;
  body: Record<string, unknown> | null;
  at: number;
}
let calls: Call[] = [];
let answer: (call: Call) => Response | Promise<Response> = () => new Response("{}", { status: 500 });
const json =
  (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

beforeEach(() => {
  calls = [];
  answer = () => new Response("{}", { status: 500 });
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      headers: new Headers(init?.headers),
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      at: Date.now(),
    };
    calls.push(call);
    return Promise.resolve(answer(call));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const client = (over = {}) => new KyberApiClient({ minIntervalMs: 0, ...over });
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const ask = { chainId: 1, tokenIn: USDC, tokenOut: null, amount: 200_000_000n };
const why = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.unreachable("it answered"),
    (e: unknown) => e as KyberApiError,
  );

describe("GET /routes", () => {
  it("asks the public host for the tokens and the amount alone, under a generic client name, native coin as Kyber's address", async () => {
    answer = json(routesOf("eth-usdc-eth"));
    const route = await client().routes(ask);
    expect(calls).toHaveLength(1);
    const { url, method, headers } = calls[0]!;
    expect(method).toBe("GET");
    expect(`${url.origin}${url.pathname}`).toBe(`${KYBER_API_URL}/ethereum/api/v1/routes`);
    // No fee, referral, source or wallet parameter of any kind.
    expect(Object.fromEntries(url.searchParams)).toEqual({ tokenIn: USDC, tokenOut: KYBER_NATIVE, amountIn: "200000000" });
    expect(Object.fromEntries(headers)).toEqual({ "x-client-id": "diversify-selfhosted", accept: "application/json" });
    expect(route.routerAddress).toBe("0x6131B5fae19EA4f9D964eAc0408E4408b66337b5");
    expect(route.routeSummary.amountOut).toBe(routesOf("eth-usdc-eth").data.routeSummary.amountOut);
  });

  it("names the chain in the path: BNB Chain is bsc, and a chain it does not know is refused before any request", async () => {
    answer = json(routesOf("bsc-usdt-bnb"));
    await client().routes({ ...ask, chainId: 56 });
    expect(calls[0]!.url.pathname).toBe("/bsc/api/v1/routes");
    expect(await why(client().routes({ ...ask, chainId: 137 }))).toMatchObject({ message: expect.stringMatching(/no pinned chain name/) });
    expect(calls).toHaveLength(1);
  });

  it("sends a key, when there is one, to the gateway as X-Api-Key and nowhere else", async () => {
    answer = json(routesOf("eth-usdc-eth"));
    await client({ apiKey: "k-secret" }).routes(ask);
    expect(`${calls[0]!.url.origin}${calls[0]!.url.pathname}`).toBe(`${KYBER_GATEWAY_URL}/ethereum/api/v1/routes`);
    expect(calls[0]!.headers.get("x-api-key")).toBe("k-secret");
    expect(calls[0]!.url.search).not.toContain("k-secret");
  });

  it("reads only what it uses, and keeps the rest of the summary as it came", async () => {
    const recorded = routesOf("bsc-usdt-tslaon-10k");
    answer = json(recorded);
    const { routeSummary } = await client().routes({ ...ask, chainId: 56 });
    expect(routeSummary).toEqual(recorded.data.routeSummary);
  });

  it("refuses an answer that is not the shape it reads", async () => {
    const recorded = routesOf("eth-usdc-eth");
    const without = (field: string) => ({ ...recorded, data: { ...recorded.data, routeSummary: { ...recorded.data.routeSummary, [field]: undefined } } });
    for (const field of ["amountOut", "amountIn", "tokenOut", "route"]) {
      answer = json(without(field));
      expect(await why(client().routes(ask))).toMatchObject({ message: expect.stringMatching(/unexpected shape/) });
    }
    answer = json({ ...recorded, data: { ...recorded.data, routeSummary: { ...recorded.data.routeSummary, amountOut: "-5" } } });
    expect(await why(client().routes(ask))).toMatchObject({ message: expect.stringMatching(/unexpected shape/) });
    answer = json({ ...recorded, data: { ...recorded.data, routerAddress: "not an address" } });
    expect(await why(client().routes(ask))).toMatchObject({ message: expect.stringMatching(/unexpected shape/) });
    answer = json({ ...recorded, data: { routeSummary: recorded.data.routeSummary } });
    expect(await why(client().routes(ask))).toMatchObject({ message: expect.stringMatching(/unexpected shape/) });
  });

  it("refuses an answer that names two routers", async () => {
    const recorded = routesOf("eth-usdc-eth");
    answer = json({ ...recorded, data: { ...recorded.data, routerAddress: "0x00000000000000000000000000000000000000bb" } });
    expect(await why(client().routes(ask))).toMatchObject({ message: expect.stringMatching(/two different routers/) });
  });
});

describe("POST /route/build", () => {
  it("gives the summary back untouched, with the wallet and the slippage, and nothing else", async () => {
    const recorded = routesOf("bsc-usdt-tslaon-10k");
    answer = json(buildOf("bsc-usdt-tslaon-10k"));
    const built = await client().build({
      chainId: 56,
      routeSummary: recorded.data.routeSummary as never,
      sender: WALLET,
      recipient: WALLET,
      slippageBps: 100,
    });
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url.pathname).toBe("/bsc/api/v1/route/build");
    expect(call.headers.get("content-type")).toBe("application/json");
    expect(call.body).toEqual({ routeSummary: recorded.data.routeSummary, sender: WALLET, recipient: WALLET, slippageTolerance: 100 });
    expect(built).toMatchObject({ routerAddress: "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5", transactionValue: "0" });
    expect(built.data).toBe(buildOf("bsc-usdt-tslaon-10k").data.data);
  });

  it("refuses a build that has no calldata or an amount that is not a number", async () => {
    const recorded = buildOf("eth-usdc-eth");
    const params = { chainId: 1, routeSummary: routesOf("eth-usdc-eth").data.routeSummary as never, sender: WALLET, recipient: WALLET, slippageBps: 50 };
    answer = json({ ...recorded, data: { ...recorded.data, data: "nonsense" } });
    expect(await why(client().build(params))).toMatchObject({ message: expect.stringMatching(/unexpected shape/) });
    answer = json({ ...recorded, data: { ...recorded.data, transactionValue: "1e18" } });
    expect(await why(client().build(params))).toMatchObject({ message: expect.stringMatching(/unexpected shape/) });
  });
});

describe("failures", () => {
  it("tell 'nothing for this' (Kyber's own codes) from 'could not answer'", async () => {
    for (const [name, code] of [
      ["error-token-not-found", 4011],
      ["error-same-token", 4000],
    ] as const) {
      const recorded = fixture<{ status: number; body: unknown }>(name);
      answer = json(recorded.body, recorded.status);
      const err = await why(client().routes(ask));
      expect(err).toBeInstanceOf(KyberApiError);
      expect(err).toMatchObject({ status: 400, code, noRoute: code === 4011, transient: false });
    }
    for (const code of [4008, 4009, 4010]) {
      answer = json({ code, message: "nothing", details: null, requestId: "r" }, 400);
      expect(await why(client().routes(ask))).toMatchObject({ code, noRoute: true, transient: false });
    }
  });

  it("read a rate limit, a refusal, an outage, a page that is not JSON and a dead network as not answered", async () => {
    answer = json({}, 429);
    expect(await why(client({ backoffMs: 0 }).routes(ask))).toMatchObject({
      status: 429,
      noRoute: false,
      transient: true,
      message: expect.stringMatching(/rate limit/),
    });
    for (const status of [401, 403]) {
      answer = json({ error_code: 1010 }, status);
      expect(await why(client().routes(ask))).toMatchObject({ status, noRoute: false, transient: true, message: expect.stringMatching(/refused/) });
    }
    answer = json({ message: "upstream failed" }, 503);
    expect(await why(client().routes(ask))).toMatchObject({ status: 503, transient: true });
    answer = () => new Response("<html>bad gateway</html>", { status: 502 });
    expect(await why(client().routes(ask))).toMatchObject({ status: 502, transient: true, message: expect.stringMatching(/HTTP 502/) });
    answer = () => new Response("not json at all", { status: 200 });
    expect(await why(client().routes(ask))).toMatchObject({ transient: true, message: expect.stringMatching(/not JSON/) });
    answer = () => {
      throw new TypeError("fetch failed");
    };
    expect(await why(client().routes(ask))).toMatchObject({ status: null, transient: true, message: expect.stringMatching(/fetch failed/) });
  });

  it("read a success envelope with a non-zero code as a failure, and a bad request as no one's liquidity", async () => {
    answer = json({ code: 4222, message: "route expired", data: null }, 200);
    expect(await why(client().routes(ask))).toMatchObject({ code: 4222, transient: false, noRoute: false, message: expect.stringMatching(/route expired/) });
    answer = json({ code: 4002, message: "Request body is malformed" }, 400);
    expect(
      await why(
        client().build({ chainId: 1, routeSummary: routesOf("eth-usdc-eth").data.routeSummary as never, sender: WALLET, recipient: WALLET, slippageBps: 1 }),
      ),
    ).toMatchObject({
      transient: false,
      noRoute: false,
    });
  });
});

/** Lets the fake clock run until `promise` has settled, so that what it waited for shows in the requests' times. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  void promise.then(
    () => (done = true),
    () => (done = true),
  );
  for (let i = 0; !done; i++) {
    if (i > 50) throw new Error("the request never finished");
    await vi.advanceTimersToNextTimerAsync();
  }
  return promise;
}

describe("the rate limit", () => {
  it("keeps 350 ms between requests, however many callers are waiting", async () => {
    vi.useFakeTimers();
    answer = json(routesOf("eth-usdc-eth"));
    const c = new KyberApiClient();
    await settle(Promise.all([c.routes(ask), c.routes(ask), c.routes(ask)]));
    const starts = calls.map((x) => x.at);
    expect(starts).toHaveLength(3);
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(350);
    expect(starts[2]! - starts[1]!).toBeGreaterThanOrEqual(350);
  });

  it("backs off after a 429, doubling while they keep coming, and a success starts it over", async () => {
    vi.useFakeTimers();
    let limited = true;
    answer = () => (limited ? new Response("{}", { status: 429 }) : new Response(JSON.stringify(routesOf("eth-usdc-eth")), { status: 200 }));
    const c = new KyberApiClient({ minIntervalMs: 0, backoffMs: 1_000 });
    const gaps: number[] = [];
    const next = async (): Promise<void> => {
      const before = calls.length ? calls[calls.length - 1]!.at : null;
      await why(settle(c.routes(ask)).then(() => undefined));
      gaps.push(before === null ? 0 : calls[calls.length - 1]!.at - before);
    };
    for (let i = 0; i < 4; i++) await next();
    // The first request goes at once; each next one waits twice as long as the 429 before it asked for.
    expect(gaps).toEqual([0, 1_000, 2_000, 4_000]);
    // The next would have to wait 8 s: more than a buy can, so it is refused until the clock has run that far.
    expect(await why(c.routes(ask))).toMatchObject({ status: 429, message: expect.stringMatching(/cooling down for 8 s/) });
    await vi.advanceTimersByTimeAsync(8_000);
    limited = false;
    await settle(c.routes(ask));
    // A 429 after a success asks for the first wait again, not the fifth.
    limited = true;
    await next();
    await next();
    expect(gaps.slice(4)).toEqual([0, 1_000]);
  });

  it("obeys Retry-After, and refuses at once, without a request, when the cool-down is longer than a buy can wait", async () => {
    vi.useFakeTimers();
    answer = json({}, 429, { "retry-after": "20" });
    const c = new KyberApiClient({ minIntervalMs: 0 });
    expect(await why(settle(c.routes(ask)))).toMatchObject({ status: 429 });
    expect(calls).toHaveLength(1);
    const second = await why(settle(c.routes(ask)));
    expect(second).toMatchObject({ status: 429, transient: true, message: expect.stringMatching(/cooling down for 20 s/) });
    expect(calls).toHaveLength(1);
    // When it is over, the next request goes out again.
    answer = json(routesOf("eth-usdc-eth"));
    await vi.advanceTimersByTimeAsync(21_000);
    await settle(c.routes(ask));
    expect(calls).toHaveLength(2);
  });
});
