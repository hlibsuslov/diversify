import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COW_API_URL, COW_NATIVE, CowApiClient, type CowApiError } from "../../src/chains/evm/cow-api.ts";
import { COW_CASES, cowAnswer, type CowCase, cowResponse } from "./cow-fixtures.ts";

/** The CoW Protocol client: what it asks (and never sends), what it will read back, how it names a failure, and how it keeps its pace. No network. */

interface Call {
  method: string;
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
  at: number;
}
let calls: Call[] = [];
let answer: () => Response | Promise<Response>;

beforeEach(() => {
  calls = [];
  answer = () => new Response("{}", { status: 500 });
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? "GET",
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      at: Date.now(),
    });
    return Promise.resolve(answer());
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const client = (over = {}) => new CowApiClient({ minIntervalMs: 0, ...over });
const ask = (name: CowCase, c = client()) => {
  const { chainId, sell, buy, amount } = COW_CASES[name];
  return c.quote({ chainId, sellToken: sell, buyToken: buy, amount });
};
const serve = (name: CowCase) => {
  answer = () => cowResponse(cowAnswer(name));
};
const why = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.unreachable("it answered"),
    (e: unknown) => e as CowApiError,
  );

describe("the request", () => {
  it("names the tokens and the amount, nobody's wallet, and asks for a verified price", async () => {
    serve("eth-usdc-kmbx-100");
    await ask("eth-usdc-kmbx-100");
    const [call] = calls;
    expect(call).toMatchObject({ method: "POST", url: `${COW_API_URL}/mainnet/api/v1/quote` });
    // Every field that leaves the machine: no wallet of ours, no signature, no app name, no fee.
    expect(call!.body).toEqual({
      sellToken: COW_CASES["eth-usdc-kmbx-100"].sell,
      buyToken: COW_CASES["eth-usdc-kmbx-100"].buy,
      from: "0x0000000000000000000000000000000000000001",
      kind: "sell",
      sellAmountBeforeFee: "100000000",
      priceQuality: "verified",
    });
    expect(Object.fromEntries(call!.headers)).toEqual({ accept: "application/json", "content-type": "application/json" });
  });

  it("BNB Chain is bnb, the native coin is CoW's address, and a chain without a name is refused before any request", async () => {
    serve("bsc-usdt-bnb-100");
    await ask("bsc-usdt-bnb-100");
    expect(calls[0]).toMatchObject({ url: `${COW_API_URL}/bnb/api/v1/quote`, body: { buyToken: COW_NATIVE } });
    const other = await why(client().quote({ chainId: 8453, sellToken: "0x1", buyToken: null, amount: 1n }));
    expect(other.message).toMatch(/no pinned network name/);
    expect(calls).toHaveLength(1);
  });
});

describe("the answer", () => {
  it("is what arrives after the fees, for the whole amount asked, with CoW's own word on whether it could verify it", async () => {
    for (const name of ["eth-usdc-weth-100", "eth-usdc-kmbx-100", "eth-usdc-tslaon-100", "bsc-usdt-kmbx-100", "bsc-usdt-bnb-100"] as const) {
      serve(name);
      const { quote, verified } = cowAnswer(name).body;
      const got = await ask(name);
      expect(got).toMatchObject({ amountOut: BigInt(quote.buyAmount!), verified });
      // The network costs are inside the input: sellAmount and feeAmount make up what was asked.
      expect(got.amountIn).toBe(COW_CASES[name].amount);
    }
    // The coin can be simulated; the shares, which market makers settle, can't.
    expect(cowAnswer("eth-usdc-weth-100").body.verified).toBe(true);
    expect(cowAnswer("eth-usdc-kmbx-100").body.verified).toBe(false);
  });

  it("is refused when it isn't the shape it reads", async () => {
    const good = cowAnswer("eth-usdc-kmbx-100").body;
    const broken = [
      { ...good, verified: undefined },
      { ...good, quote: { ...good.quote, buyAmount: "-5" } },
      { ...good, quote: { ...good.quote, buyAmount: undefined } },
      { ...good, quote: { ...good.quote, sellToken: "USDC" } },
      { ...good, quote: { ...good.quote, kind: "buy" } },
      null,
    ];
    for (const body of broken) {
      answer = () => cowResponse({ status: 200, body });
      expect(await why(ask("eth-usdc-kmbx-100"))).toMatchObject({ message: expect.stringMatching(/unexpected shape/), noRoute: false, transient: true });
    }
  });
});

describe("a failure", () => {
  it("nothing for this swap: no liquidity, an unknown token, an amount under the fee, a closed market", async () => {
    for (const [name, code] of [
      ["error-too-small", "InsufficientLiquidity"],
      ["error-cent", "SellAmountDoesNotCoverFee"],
      ["error-no-token", "NoLiquidity"],
    ] as const) {
      serve(name);
      expect(await why(ask(name))).toMatchObject({ code, noRoute: true, transient: false });
    }
    // Documented (openapi.yml), not met.
    answer = () => cowResponse({ status: 400, body: { errorType: "TradingOutsideAllowedWindow", description: "closed" } });
    expect(await why(ask("error-cent"))).toMatchObject({ noRoute: true, transient: false });
  });

  it("no answer about the token: an outage, a refused client, a timeout, an error page", async () => {
    answer = () => cowResponse({ status: 500, body: { errorType: "InternalServerError", description: "" } });
    expect(await why(ask("error-cent"))).toMatchObject({ status: 500, noRoute: false, transient: true });
    answer = () => cowResponse({ status: 403, body: { errorType: "Forbidden", description: "Forbidden, your account is deny-listed" } });
    expect(await why(ask("error-cent"))).toMatchObject({ message: "CoW Protocol refused the request (HTTP 403)", noRoute: false, transient: true });
    answer = () => new Response("<html>bad gateway</html>", { status: 502 });
    expect(await why(ask("error-cent"))).toMatchObject({ message: "CoW Protocol quote failed (HTTP 502)", transient: true });
    answer = () => Promise.reject(new DOMException("The operation timed out", "TimeoutError"));
    expect(await why(ask("error-cent"))).toMatchObject({ status: null, transient: true, message: expect.stringMatching(/timed out/) });
    // A request CoW calls malformed is neither.
    answer = () => cowResponse({ status: 400, body: { errorType: "UnsupportedOrderType", description: "no" } });
    expect(await why(ask("error-cent"))).toMatchObject({ noRoute: false, transient: false });
  });
});

describe("the pace", () => {
  it("leaves half a second between requests, whoever asks", async () => {
    vi.useFakeTimers();
    serve("eth-usdc-kmbx-100");
    const c = new CowApiClient();
    const all = Promise.all([ask("eth-usdc-kmbx-100", c), ask("eth-usdc-kmbx-100", c), ask("eth-usdc-kmbx-100", c)]);
    await vi.advanceTimersByTimeAsync(2_000);
    await all;
    expect(calls.map((call) => call.at - calls[0]!.at)).toEqual([0, 500, 1_000]);
  });

  it("stays away after a 429, longer each time, and fails at once instead of queueing", async () => {
    vi.useFakeTimers();
    answer = () => cowResponse({ status: 429, body: {} });
    const c = client();
    expect(await why(ask("error-cent", c))).toMatchObject({ status: 429, transient: true });
    // Two seconds: short enough to wait for.
    const second = why(ask("error-cent", c));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await second).toMatchObject({ status: 429 });
    const third = why(ask("error-cent", c));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await third).toMatchObject({ status: 429 });
    expect(calls).toHaveLength(3);
    expect(await why(ask("error-cent", c))).toMatchObject({ message: expect.stringMatching(/cooling down for 8 s/), transient: true });
    expect(calls).toHaveLength(3);
  });

  it("an outage keeps it away too: a measurement of several sizes doesn't wait for each", async () => {
    vi.useFakeTimers();
    const c = client();
    answer = () => Promise.reject(new DOMException("The operation timed out", "TimeoutError"));
    for (const wait of [0, 2_000, 4_000]) {
      const failed = why(ask("error-cent", c));
      await vi.advanceTimersByTimeAsync(wait);
      expect(await failed).toMatchObject({ message: expect.stringMatching(/timed out/) });
    }
    expect(await why(ask("error-cent", c))).toMatchObject({ message: expect.stringMatching(/cooling down for 8 s/), transient: true });
    expect(calls).toHaveLength(3);
  });

  it("a Retry-After wins, up to a minute", async () => {
    vi.useFakeTimers();
    answer = () => cowResponse({ status: 429, body: {} }, { "retry-after": "3600" });
    const c = client();
    await why(ask("error-cent", c));
    expect(await why(ask("error-cent", c))).toMatchObject({ message: expect.stringMatching(/cooling down for 60 s/) });
  });
});
