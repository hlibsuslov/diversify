import { decodeFunctionData } from "viem";
import type { Abi } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DirectUnsupportedError, type SwapQuote, type SwapQuoteRequest } from "../../src/chains/types.ts";
import { erc20Abi, permit2Abi } from "../../src/chains/evm/abis.ts";
import { EvmDriver } from "../../src/chains/evm/index.ts";
import { parseTxPayload } from "../../src/chains/evm/swap.ts";
import { UniswapApiClient, type UniswapApiError } from "../../src/chains/evm/uniswap-api.ts";
import { PERMIT2 } from "../../src/chains/evm/uniswap-guard.ts";
import { fakeChain } from "./fake-chain.ts";
import { rpcFeeHistory, startFakeRpc, type FakeRpc, type RpcHandler } from "./fake-rpc.ts";
import { ADDRESS_THIS, AMOUNT, DAI, MSG_SENDER, NOW, ROUTER, swapTx, USDC, v3Path, v3Swap, WALLET, WETH, wrap } from "./uniswap-fixtures.ts";

/** The Uniswap Trading API as an execution venue: the client, the choice between it and the on-chain routers, and the transactions built around its swap. */

const BASE = "http://uniswap.test/v1";
const lower = (s: string) => s.toLowerCase() as `0x${string}`;
const EXPECTED_OUT = 999_000_000_000_000_000n;
/** What the guard holds the API's swap to: the quote's output less the owner's 0.5% slippage. */
const API_MIN = (EXPECTED_OUT * 9950n) / 10_000n;
const ON = { settings: () => ({ enabled: true, minAdvantageBps: 50 }) };

const realFetch = globalThis.fetch;
interface ApiCall {
  path: string;
  headers: Headers;
  body: Record<string, unknown>;
}
let calls: ApiCall[] = [];
let answers: Record<string, (body: Record<string, unknown>) => Response> = {};
beforeEach(() => {
  // The fixtures' deadlines are NOW + 30 minutes.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW * 1000);
  calls = [];
  answers = {};
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith(BASE)) return realFetch(input, init);
    const path = url.slice(BASE.length);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ path, headers: new Headers(init?.headers), body });
    const answer = answers[path];
    return Promise.resolve(answer ? answer(body) : new Response(JSON.stringify({ detail: `no answer for ${path}` }), { status: 500 }));
  });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const reply =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const swapOf = (data: string, value = "0") => ({ to: ROUTER, from: WALLET, data, value, chainId: 1, chainType: "evm" });
const classic = (over: Record<string, unknown> = {}, quoteOver: Record<string, unknown> = {}) => ({
  requestId: "r-1",
  routing: "CLASSIC",
  permitData: null,
  quote: {
    input: { token: USDC, amount: AMOUNT.toString() },
    output: { token: DAI, amount: EXPECTED_OUT.toString(), recipient: WALLET },
    swapper: WALLET,
    chainId: 1,
    priceImpact: 0.02,
    route: [[{ type: "v3-pool" }]],
    ...quoteOver,
  },
  swapTransaction: swapOf(swapTx([v3Swap(MSG_SENDER, AMOUNT, API_MIN, true)]).data),
  ...over,
});

const servers: FakeRpc[] = [];
async function driverWith(
  options: { key?: string; settings?: () => { enabled: boolean; minAdvantageBps: number }; log?: unknown[] } = {},
  handlers: Record<string, RpcHandler> = {},
) {
  const rpc = await startFakeRpc({
    eth_feeHistory: () => rpcFeeHistory(1_000_000_000n, [0n, 1n, 1_000_000_000n]),
    eth_gasPrice: () => "0x42c1d80",
    ...handlers,
  });
  servers.push(rpc);
  const driver = new EvmDriver({
    chain: "ethereum",
    rpcUrls: [rpc.url],
    confirmations: 3,
    uniswapApi: {
      ...("key" in options ? { apiKey: options.key } : { apiKey: "k-test" }),
      ...(options.settings ? { settings: options.settings } : ON),
      baseUrl: BASE,
      minIntervalMs: 0,
      onVenue: (level, code, message) => void options.log?.push({ level, code, message }),
    },
  });
  return driver;
}
/** The on-chain route's answer, without a chain behind it. */
const onChain = (driver: EvmDriver, out: bigint | Error) => {
  const spy = vi.spyOn(driver as unknown as { onChainQuote: () => Promise<SwapQuote> }, "onChainQuote");
  spy.mockImplementation(() =>
    out instanceof Error ? Promise.reject(out) : Promise.resolve({ ...quoteBase(), dex: "uniswap-v3" as const, expectedOut: out, minOut: out }),
  );
  return spy;
};

const request = (over: Partial<SwapQuoteRequest> = {}): SwapQuoteRequest => ({
  assetIn: lower(USDC),
  assetOut: lower(DAI),
  amountIn: AMOUNT,
  slippageBps: 50,
  wallet: lower(WALLET),
  ...over,
});
const quoteBase = (): SwapQuote => ({
  dex: "uniswap-v3",
  assetIn: lower(USDC),
  assetOut: lower(DAI),
  amountIn: AMOUNT,
  expectedOut: 0n,
  minOut: 0n,
  priceImpactBps: null,
  route: "on-chain",
  liquidityUsd: null,
  gasEstimate: null,
  payload: null,
  quotedAt: Date.now(),
});

describe("the Trading API client", () => {
  const client = (over = {}) => new UniswapApiClient({ apiKey: "k-1", baseUrl: BASE, minIntervalMs: 0, ...over });
  const params = { chainId: 1, tokenIn: USDC, tokenOut: null, amount: AMOUNT, swapper: WALLET, slippageBps: 50, executable: true };

  it("asks for an executable quote with a V2/V3 classic route, an exact Permit2 allowance as a transaction, and the pinned router version", async () => {
    answers["/quote"] = reply(classic());
    const answer = await client().quote(params);
    expect(answer.routing).toBe("CLASSIC");
    expect(calls[0]!.body).toEqual({
      type: "EXACT_INPUT",
      amount: "1000000",
      tokenInChainId: 1,
      tokenOutChainId: 1,
      tokenIn: USDC,
      tokenOut: "0x0000000000000000000000000000000000000000",
      slippageTolerance: 0.5,
      swapper: WALLET,
      protocols: ["V2", "V3"],
      routingPreference: "BEST_PRICE",
      permitAmount: "EXACT",
      generatePermitAsTransaction: true,
    });
    expect(Object.fromEntries(calls[0]!.headers)).toMatchObject({
      "x-api-key": "k-1",
      "x-universal-router-version": "2.1.2",
      "content-type": "application/json",
    });
  });

  it("asks a price-only quote for the best route of any protocol, with no wallet", async () => {
    answers["/quote"] = reply(classic());
    await client().quote({ ...params, swapper: undefined, executable: false });
    expect(calls[0]!.body).not.toHaveProperty("swapper");
    expect(calls[0]!.body).not.toHaveProperty("protocols");
  });

  it("builds the swap from the quote it is given, untouched", async () => {
    const swap = swapOf(swapTx([v3Swap(MSG_SENDER, AMOUNT, API_MIN, true)]).data);
    answers["/swap"] = reply({ requestId: "r-2", swap });
    const quote = classic().quote;
    expect(await client().swap(quote as never)).toMatchObject({ to: ROUTER, chainId: 1 });
    expect(calls[0]!.body).toEqual({ quote });
  });

  it("names why it failed: a bad key, a rate limit, no route, an outage, an answer it cannot read", async () => {
    const why = () =>
      client()
        .quote(params)
        .catch((e: unknown) => e as UniswapApiError);
    answers["/quote"] = reply({ detail: "invalid key" }, 401);
    expect(await why()).toMatchObject({ status: 401, message: expect.stringMatching(/refused the key/) });
    answers["/quote"] = reply({}, 429);
    expect(await why()).toMatchObject({ status: 429, message: expect.stringMatching(/rate limit/) });
    answers["/quote"] = reply({ errorCode: "NoRouteFoundError", detail: "No quotes available" }, 404);
    const none = await why();
    expect(none).toMatchObject({ code: "NoRouteFoundError", noRoute: true, message: expect.stringMatching(/No quotes available/) });
    answers["/quote"] = reply({ message: "upstream failed" }, 503);
    expect(await why()).toMatchObject({ noRoute: false, message: expect.stringMatching(/HTTP 503.*upstream failed/) });
    answers["/quote"] = () => new Response("<html>bad gateway</html>", { status: 502 });
    expect(await why()).toMatchObject({ message: expect.stringMatching(/bad gateway/) });
    answers["/quote"] = () => new Response("not json", { status: 200 });
    expect(await why()).toMatchObject({ message: expect.stringMatching(/invalid JSON/) });
    answers["/quote"] = reply({ routing: "CLASSIC" });
    expect(await why()).toMatchObject({ message: expect.stringMatching(/unexpected shape/) });
    vi.stubGlobal("fetch", () => Promise.reject(new Error("socket closed")));
    expect(await why()).toMatchObject({ message: expect.stringMatching(/request failed: socket closed/) });
  });

  it("spaces its requests", async () => {
    answers["/quote"] = reply(classic());
    const spaced = client({ minIntervalMs: 30 });
    const started = performance.now();
    await Promise.all([spaced.quote(params), spaced.quote(params), spaced.quote(params)]);
    expect(performance.now() - started).toBeGreaterThanOrEqual(55);
  });
});

describe("choosing the Uniswap API route", () => {
  it("is off without a key, off by default, and for a pinned DEX, a vault's V3 routes, a direct delivery or a testnet", async () => {
    for (const driver of [await driverWith({ key: undefined }), await driverWith({ settings: () => ({ enabled: false, minAdvantageBps: 50 }) })]) {
      const spy = onChain(driver, 1n);
      await driver.quote(request());
      expect(spy).toHaveBeenCalledTimes(1);
    }
    expect(calls).toEqual([]);
    const driver = await driverWith();
    onChain(driver, 1n);
    for (const over of [{ dexes: ["uniswap-v3" as const] }, { directDelivery: true }]) expect((await driver.quote(request(over))).venue).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("uses the API's route when it pays more than the on-chain routes by the margin (min out computed here, not taken from the API)", async () => {
    answers["/quote"] = reply(classic());
    const driver = await driverWith();
    onChain(driver, 990_000_000_000_000_000n);
    const q = await driver.quote(request());
    expect(q).toMatchObject({
      dex: "uniswap-v3",
      venue: "uniswap-api",
      assetIn: lower(USDC),
      assetOut: lower(DAI),
      expectedOut: EXPECTED_OUT,
      minOut: (EXPECTED_OUT * 9950n) / 10_000n,
      priceImpactBps: 2,
      liquidityUsd: null,
    });
    expect(q.route).toMatch(/→ .* via Uniswap API \(v3\)/);
    expect(q.payload).toMatchObject({ venue: "uniswap-api", tx: { to: ROUTER, chainId: 1 } });
    expect(calls.map((c) => c.path)).toEqual(["/quote"]);
  });

  it("keeps the on-chain route when the API does not beat it by the margin", async () => {
    answers["/quote"] = reply(classic());
    const driver = await driverWith();
    onChain(driver, 998_000_000_000_000_000n);
    expect((await driver.quote(request())).venue).toBeUndefined();
  });

  it("builds the swap from /swap when the quote carries none, and uses the API when the on-chain routes find nothing", async () => {
    const { swapTransaction, ...withoutTx } = classic();
    answers["/quote"] = reply(withoutTx);
    answers["/swap"] = reply({ swap: swapOf(swapTx([v3Swap(MSG_SENDER, AMOUNT, API_MIN, true)]).data) });
    const driver = await driverWith();
    onChain(driver, new Error("no route"));
    expect((await driver.quote(request())).venue).toBe("uniswap-api");
    expect(calls.map((c) => c.path)).toEqual(["/quote", "/swap"]);
    expect(swapTransaction).toBeDefined();
  });

  it("fails with the on-chain error when neither has a route", async () => {
    answers["/quote"] = reply({ errorCode: "NoRouteFoundError" }, 404);
    const driver = await driverWith();
    onChain(driver, new Error("no route"));
    await expect(driver.quote(request())).rejects.toThrow("no route");
  });

  describe("a route that is not used says why, once, and the buy goes through the on-chain routers", () => {
    const refused = async (setup: () => void, code: string, text: RegExp, req = request()) => {
      const log: { code: string; message: string }[] = [];
      setup();
      const driver = await driverWith({ log });
      onChain(driver, 1n);
      expect((await driver.quote(req)).venue).toBeUndefined();
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({ code });
      expect(log[0]!.message).toMatch(text);
      // The same words are not logged again.
      await driver.quote(req);
      expect(log).toHaveLength(1);
    };

    it("when the API is down or refuses the key", async () => {
      await refused(() => (answers["/quote"] = reply({ detail: "invalid key" }, 401)), "venue.api_unavailable", /refused the key/);
    });

    it("when it routes the swap through UniswapX or another kind of route", async () => {
      await refused(() => (answers["/quote"] = reply(classic({ routing: "DUTCH_V2" }))), "venue.routing_unsupported", /DUTCH_V2/);
    });

    it("when it answers for another swap", async () => {
      await refused(() => (answers["/quote"] = reply(classic({}, { output: { token: lower(WETH), amount: "5" } }))), "venue.quote_mismatch", /different swap/);
      await refused(() => (answers["/quote"] = reply(classic({}, { input: { token: USDC, amount: "5" } }))), "venue.quote_mismatch", /different swap/);
      await refused(
        () => (answers["/quote"] = reply(classic({}, { swapper: "0x00000000000000000000000000000000000000cc" }))),
        "venue.quote_mismatch",
        /different swap/,
      );
      await refused(
        () => (answers["/quote"] = reply(classic({}, { output: { token: DAI, amount: "5", recipient: "0x00000000000000000000000000000000000000cc" } }))),
        "venue.quote_mismatch",
        /different swap/,
      );
      await refused(() => (answers["/quote"] = reply(classic({}, { chainId: 56 }))), "venue.quote_mismatch", /different swap/);
    });

    it("when it returns nothing", async () => {
      await refused(() => (answers["/quote"] = reply(classic({}, { output: { token: DAI, amount: "0" } }))), "venue.no_output", /returns nothing/);
    });

    it("when it cannot build the transaction", async () => {
      const { swapTransaction: _tx, ...withoutTx } = classic();
      await refused(
        () => {
          answers["/quote"] = reply(withoutTx);
          answers["/swap"] = reply({ detail: "simulation failed" }, 400);
        },
        "venue.api_unavailable",
        /simulation failed/,
      );
    });

    it("when the transaction fails the guard", async () => {
      const wrong = swapTx([v3Swap("0x00000000000000000000000000000000000000bb", AMOUNT, API_MIN, true)]);
      await refused(
        () => (answers["/quote"] = reply(classic({ swapTransaction: swapOf(wrong.data) }))),
        "venue.swap_unsafe",
        /pays someone other than the wallet/,
      );
    });
  });

  it("a failure inside the venue is the venue's own: the on-chain quote stands", async () => {
    answers["/quote"] = reply(classic());
    const driver = await driverWith();
    onChain(driver, 1n);
    const venue = (driver as unknown as { uniswap: { intentOf: () => never } }).uniswap;
    vi.spyOn(venue, "intentOf").mockImplementation(() => {
      throw new TypeError("boom");
    });
    expect((await driver.quote(request())).venue).toBeUndefined();
  });
});

describe("planning for the fee", () => {
  it("counts two approvals for a token buy while the venue is on (the token to Permit2, Permit2 to the router), one otherwise", async () => {
    const on = await driverWith();
    const off = await driverWith({ settings: () => ({ enabled: false, minAdvantageBps: 50 }) });
    const noKey = await driverWith({ key: undefined });
    expect(await on.estimateApprovalFee("standard")).toBe(2n * (await off.estimateApprovalFee("standard")));
    expect(await noKey.estimateApprovalFee("standard")).toBe(await off.estimateApprovalFee("standard"));
  });
});

describe("read-only quotes", () => {
  const ask = (driver: EvmDriver) => driver.readOnlyQuotes({ assetIn: lower(USDC), assetOut: lower(DAI), amountIn: AMOUNT });

  it("are none without a key", async () => {
    expect(await ask(await driverWith({ key: undefined }))).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("report Uniswap's price whatever it routes through, and say whether it could be bought through", async () => {
    answers["/quote"] = reply(classic());
    expect(await ask(await driverWith())).toEqual([
      { source: "uniswap-api", router: "CLASSIC", amountOut: EXPECTED_OUT, priceImpactBps: 2, error: null, executable: true },
    ]);
    expect(calls[0]!.body).not.toHaveProperty("swapper");
    expect(calls[0]!.body).not.toHaveProperty("protocols");
    // Not executable: the venue is off, the route is UniswapX, or it runs through V4 pools.
    expect((await ask(await driverWith({ settings: () => ({ enabled: false, minAdvantageBps: 0 }) })))[0]!.executable).toBe(false);
    answers["/quote"] = reply(classic({ routing: "DUTCH_V3" }));
    expect(await ask(await driverWith())).toMatchObject([{ router: "DUTCH_V3", executable: false }]);
    answers["/quote"] = reply(classic({}, { route: [[{ type: "v4-pool" }]], priceImpact: null }));
    expect(await ask(await driverWith())).toMatchObject([{ executable: false, priceImpactBps: null }]);
    answers["/quote"] = reply(classic({}, { route: undefined }));
    expect(await ask(await driverWith())).toMatchObject([{ executable: false }]);
  });

  it("carry the API's own words when it has no quote", async () => {
    answers["/quote"] = reply({ errorCode: "QuoteAmountTooLowError", detail: "below the UniswapX minimum" }, 404);
    expect(await ask(await driverWith())).toEqual([
      {
        source: "uniswap-api",
        router: null,
        amountOut: null,
        priceImpactBps: null,
        error: expect.stringMatching(/QuoteAmountTooLowError.*below the UniswapX minimum/),
      },
    ]);
  });
});

describe("building the swap from an API quote", () => {
  const TOKEN_ALLOWANCE = (held: bigint) => ({ abi: erc20Abi as Abi, fns: { allowance: () => held } });
  /** What the wallet has granted so far: its token allowance to Permit2, and Permit2's to the router. */
  function chain(held: bigint, permitted: { amount: bigint; expiration: number } = { amount: 0n, expiration: 0 }) {
    return fakeChain({
      [lower(USDC)]: TOKEN_ALLOWANCE(held),
      [lower(PERMIT2)]: { abi: permit2Abi as Abi, fns: { allowance: () => [permitted.amount, permitted.expiration, 0] } },
    }).handlers;
  }
  const quoted = async (driver: EvmDriver) => {
    answers["/quote"] = reply(classic());
    onChain(driver, 1n);
    return driver.quote(request());
  };
  const decoded = (tx: { payload: unknown }) => {
    const { to, data, value } = parseTxPayload(tx.payload);
    return { to: lower(to), data, value };
  };

  it("approves the token to Permit2 and Permit2 to the router, each for the swap's amount, then swaps", async () => {
    const driver = await driverWith({}, chain(0n));
    const q = await quoted(driver);
    const txs = await driver.buildSwap(q, lower(WALLET), lower(WALLET));
    expect(txs.map((t) => [t.label, t.dependsOnPrevious ?? false])).toEqual([
      ["approve", false],
      ["permit2-approve", true],
      ["swap", true],
    ]);
    const first = decoded(txs[0]!);
    expect(first.to).toBe(lower(USDC));
    expect(decodeFunctionData({ abi: erc20Abi, data: first.data }).args).toEqual([PERMIT2, AMOUNT]);
    const second = decoded(txs[1]!);
    expect(second.to).toBe(lower(PERMIT2));
    const [token, spender, amount, expiration] = decodeFunctionData({ abi: permit2Abi, data: second.data }).args as [string, string, bigint, number];
    expect([lower(token), lower(spender), amount]).toEqual([lower(USDC), lower(ROUTER), AMOUNT]);
    expect(expiration).toBe(NOW + 30 * 60);
    expect(decoded(txs[2]!)).toEqual({ to: lower(ROUTER), data: swapTx([v3Swap(MSG_SENDER, AMOUNT, API_MIN, true)]).data, value: 0n });
    expect(txs[2]!.recipient).toBe(lower(WALLET));
  });

  it("covers the wallet's other open buys of the token when the engine names an allowance, and clears a stale one first", async () => {
    const driver = await driverWith({}, chain(500_000n));
    const q = await quoted(driver);
    const txs = await driver.buildSwap(q, lower(WALLET), lower(WALLET), { allowance: 2_500_000n });
    expect(txs.map((t) => t.label)).toEqual(["approve-reset", "approve", "permit2-approve", "swap"]);
    expect(decodeFunctionData({ abi: erc20Abi, data: decoded(txs[0]!).data }).args).toEqual([PERMIT2, 0n]);
    expect(decodeFunctionData({ abi: erc20Abi, data: decoded(txs[1]!).data }).args).toEqual([PERMIT2, 2_500_000n]);
    expect((decodeFunctionData({ abi: permit2Abi, data: decoded(txs[2]!).data }).args as readonly unknown[])[2]).toBe(2_500_000n);
  });

  it("builds only the swap when both allowances already cover it, and sets Permit2's again when it is about to run out", async () => {
    const fresh = NOW + 3600;
    const covered = await driverWith({}, chain(5_000_000n, { amount: 2_000_000n, expiration: fresh }));
    expect((await covered.buildSwap(await quoted(covered), lower(WALLET), lower(WALLET))).map((t) => t.label)).toEqual(["swap"]);
    const expiring = await driverWith({}, chain(5_000_000n, { amount: 2_000_000n, expiration: NOW + 60 }));
    expect((await expiring.buildSwap(await quoted(expiring), lower(WALLET), lower(WALLET))).map((t) => t.label)).toEqual(["permit2-approve", "swap"]);
    const short = await driverWith({}, chain(5_000_000n, { amount: 500_000n, expiration: fresh }));
    expect((await short.buildSwap(await quoted(short), lower(WALLET), lower(WALLET))).map((t) => t.label)).toEqual(["permit2-approve", "swap"]);
  });

  it("pays the native coin as the transaction's value, with no approval at all", async () => {
    const native = classic(
      {
        swapTransaction: swapOf(
          swapTx([wrap(ADDRESS_THIS, AMOUNT), v3Swap(MSG_SENDER, AMOUNT, API_MIN, false, v3Path(WETH, 500, DAI))], { value: AMOUNT }).data,
          AMOUNT.toString(),
        ),
      },
      { input: { token: "0x0000000000000000000000000000000000000000", amount: AMOUNT.toString() } },
    );
    const driver = await driverWith();
    answers["/quote"] = reply(native);
    onChain(driver, 1n);
    const q = await driver.quote(request({ assetIn: "native" }));
    expect(q.venue).toBe("uniswap-api");
    const txs = await driver.buildSwap(q, lower(WALLET), lower(WALLET));
    expect(txs.map((t) => t.label)).toEqual(["swap"]);
    expect(decoded(txs[0]!).value).toBe(AMOUNT);
  });

  it("refuses to deliver to anyone else, to approve without limit, to build from an old quote, and to build what the guard no longer accepts", async () => {
    const driver = await driverWith({}, chain(0n));
    const q = await quoted(driver);
    await expect(driver.buildSwap(q, lower(WALLET), "0x00000000000000000000000000000000000000cc")).rejects.toBeInstanceOf(DirectUnsupportedError);
    await expect(driver.buildSwap(q, lower(WALLET), lower(WALLET), { allowance: 2n ** 255n })).rejects.toThrow(/unlimited approval/);
    await expect(driver.buildSwap({ ...q, quotedAt: Date.now() - 61_000 }, lower(WALLET), lower(WALLET))).rejects.toThrow(/s old \(limit 60s\)/);
    await expect(driver.buildSwap({ ...q, minOut: q.minOut * 2n }, lower(WALLET), lower(WALLET))).rejects.toThrow(
      /fails the safety check.*below the approved minimum/,
    );
    await expect(driver.buildSwap({ ...q, amountIn: AMOUNT + 1n }, lower(WALLET), lower(WALLET))).rejects.toThrow(/fails the safety check/);
    const tooBig = { ...q, amountIn: 2n ** 160n, payload: q.payload };
    await expect(driver.buildSwap(tooBig, lower(WALLET), lower(WALLET))).rejects.toThrow();
    // Another wallet than the one the transaction was built for.
    await expect(driver.buildSwap(q, "0x00000000000000000000000000000000000000dd", "0x00000000000000000000000000000000000000dd")).rejects.toThrow(
      /fails the safety check/,
    );
  });

  it("does not hide a guard failure that is not its own", async () => {
    const driver = await driverWith({}, chain(0n));
    const q = await quoted(driver);
    const venue = (driver as unknown as { uniswap: { intentOf: () => never } }).uniswap;
    vi.spyOn(venue, "intentOf").mockImplementation(() => {
      throw new TypeError("boom");
    });
    await expect(driver.buildSwap(q, lower(WALLET), lower(WALLET))).rejects.toThrow("boom");
  });

  it("a permit that does not fit Permit2's 160 bits is refused", async () => {
    const driver = await driverWith({}, chain(0n));
    const q = await quoted(driver);
    await expect(driver.buildSwap(q, lower(WALLET), lower(WALLET), { allowance: 2n ** 160n })).rejects.toThrow(/does not fit a Permit2 allowance/);
  });
});
