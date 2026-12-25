import { decodeFunctionData, getAddress } from "viem";
import type { Abi, Address } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyFailure } from "../../src/engine/failure.ts";
import { erc20Abi } from "../../src/chains/evm/abis.ts";
import { EvmDriver } from "../../src/chains/evm/index.ts";
import { KYBER_ROUTER } from "../../src/chains/evm/kyber-guard.ts";
import { parseTxPayload } from "../../src/chains/evm/swap.ts";
import { DirectUnsupportedError, type SwapQuote, type SwapQuoteRequest } from "../../src/chains/types.ts";
import { VenueUnavailableError } from "../../src/chains/venue.ts";
import { fakeChain } from "./fake-chain.ts";
import { rpcFeeHistory, startFakeRpc, type FakeRpc, type RpcHandler } from "./fake-rpc.ts";
import { ATTACKER, buildOf, CASES, type CaseName, routesOf, SLIPPAGE_BPS, tampered, WALLET } from "./kyber-fixtures.ts";

/** KyberSwap as an execution venue: the choice between it and the on-chain routers, the read-only prices, and the transactions built around its swap. */

const BASE = "http://kyber.test";
const lower = (s: string) => s.toLowerCase() as Address;
const asset = (t: Address | null) => (t === null ? "native" : lower(t));
const ON = { enabled: true, minAdvantageBps: 50 };
const OFF = { enabled: false, minAdvantageBps: 50 };
const RECIPIENT = getAddress("0x00000000000000000000000000000000000000cc");

const realFetch = globalThis.fetch;
interface ApiCall {
  method: string;
  path: string;
  search: URLSearchParams;
  headers: Headers;
  body: Record<string, unknown> | null;
}
let calls: ApiCall[] = [];
let answers: Record<string, (call: ApiCall) => Response> = {};
const servers: FakeRpc[] = [];

beforeEach(() => {
  calls = [];
  answers = {};
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (!String(input).startsWith(BASE)) return realFetch(input, init);
    const call: ApiCall = {
      method: init?.method ?? "GET",
      path: url.pathname,
      search: url.searchParams,
      headers: new Headers(init?.headers),
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    };
    calls.push(call);
    const answer = answers[`${call.method} ${call.path}`];
    return Promise.resolve(
      answer ? answer(call) : new Response(JSON.stringify({ code: 500, message: `no answer for ${call.method} ${call.path}` }), { status: 500 }),
    );
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const reply =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const slug = (name: CaseName) => (CASES[name].chainId === 1 ? "ethereum" : "bsc");
/** The recorded answers for a swap. */
const serve = (name: CaseName) => {
  answers[`GET /${slug(name)}/api/v1/routes`] = reply(routesOf(name));
  answers[`POST /${slug(name)}/api/v1/route/build`] = reply(buildOf(name));
};
const outOf = (name: CaseName) => BigInt(routesOf(name).data.routeSummary.amountOut);

async function driverWith(
  name: CaseName,
  options: { settings?: () => { enabled: boolean; minAdvantageBps: number }; log?: unknown[]; wired?: boolean } = {},
  handlers: Record<string, RpcHandler> = {},
) {
  const rpc = await startFakeRpc({
    eth_feeHistory: () => rpcFeeHistory(1_000_000_000n, [0n, 1n, 1_000_000_000n]),
    eth_gasPrice: () => "0x42c1d80",
    ...handlers,
  });
  servers.push(rpc);
  return new EvmDriver({
    chain: CASES[name].chainId === 1 ? "ethereum" : "bsc",
    rpcUrls: [rpc.url],
    confirmations: 3,
    ...(options.wired === false
      ? {}
      : {
          kyberApi: {
            settings: options.settings ?? (() => ON),
            baseUrl: BASE,
            minIntervalMs: 0,
            onVenue: (level, code, message) => void options.log?.push({ level, code, message }),
          },
        }),
  });
}

const request = (name: CaseName, over: Partial<SwapQuoteRequest> = {}): SwapQuoteRequest => ({
  assetIn: asset(CASES[name].tokenIn),
  assetOut: asset(CASES[name].tokenOut),
  amountIn: CASES[name].amountIn,
  slippageBps: SLIPPAGE_BPS,
  wallet: lower(WALLET),
  ...over,
});
const pinnedQuote = (name: CaseName, out: bigint): SwapQuote => ({
  dex: "uniswap-v3",
  assetIn: asset(CASES[name].tokenIn),
  assetOut: asset(CASES[name].tokenOut),
  amountIn: CASES[name].amountIn,
  expectedOut: out,
  minOut: out,
  priceImpactBps: null,
  route: "on-chain",
  liquidityUsd: null,
  gasEstimate: null,
  payload: null,
  quotedAt: Date.now(),
});
/** The pinned routes' answer, without a chain behind it. */
const onChain = (driver: EvmDriver, name: CaseName, out: bigint | Error) => {
  const spy = vi.spyOn(driver as unknown as { onChainQuote: () => Promise<SwapQuote> }, "onChainQuote");
  spy.mockImplementation(() => (out instanceof Error ? Promise.reject(out) : Promise.resolve(pinnedQuote(name, out))));
  return spy;
};
const kyberQuote = async (name: CaseName, pinned: bigint | Error = 1n, driver?: EvmDriver) => {
  serve(name);
  const d = driver ?? (await driverWith(name));
  onChain(d, name, pinned);
  return { driver: d, quote: await d.quote(request(name)) };
};

/** The recorded swap's calldata as Kyber answers when asked to pay `to`. */
const payingTo = (name: CaseName, to: Address) =>
  tampered(name, (e) => {
    e.desc.dstReceiver = to;
  }).data;

describe("choosing the KyberSwap route", () => {
  const name: CaseName = "eth-usdc-tslaon-10k";

  it("is off by default, when the venue is not wired in, and for a pinned DEX or a direct delivery", async () => {
    serve(name);
    for (const driver of [await driverWith(name, { settings: () => OFF }), await driverWith(name, { wired: false })]) {
      const spy = onChain(driver, name, 1n);
      expect((await driver.quote(request(name))).venue).toBeUndefined();
      expect(spy).toHaveBeenCalledTimes(1);
    }
    const driver = await driverWith(name);
    onChain(driver, name, 1n);
    for (const over of [{ dexes: ["uniswap-v3" as const] }, { directDelivery: true }]) expect((await driver.quote(request(name, over))).venue).toBeUndefined();
    expect(calls).toEqual([]);
  });

  describe("a buy delivered directly to a saved address", () => {
    const direct = { directDelivery: true, recipient: lower(RECIPIENT) };
    /** The recorded build as Kyber answers when asked to pay `to`. */
    const built = (to: Address) => ({ ...buildOf(name), data: { ...buildOf(name).data, data: payingTo(name, to) } });

    it("asks Kyber to pay the recipient, and takes the route only when the transaction pays exactly that address", async () => {
      serve(name);
      answers[`POST /${slug(name)}/api/v1/route/build`] = reply(built(RECIPIENT));
      const driver = await driverWith(name);
      onChain(driver, name, 1n);
      const quote = await driver.quote(request(name, direct));
      expect(quote.venue).toBe("kyberswap");
      expect(calls.at(-1)!.body).toMatchObject({ sender: lower(WALLET), recipient: lower(RECIPIENT) });
    });

    it("keeps the pinned route when the transaction pays the wallet, or anyone else, though the recipient was asked for", async () => {
      for (const to of [WALLET, ATTACKER]) {
        serve(name);
        answers[`POST /${slug(name)}/api/v1/route/build`] = reply(built(to));
        const log: { code: string; message: string }[] = [];
        const driver = await driverWith(name, { log });
        onChain(driver, name, 1n);
        expect((await driver.quote(request(name, direct))).venue).toBeUndefined();
        expect(log).toMatchObject([{ code: "venue.swap_unsafe", message: expect.stringContaining("pays someone other than") }]);
      }
    });

    it("is not offered without the recipient's address, or for the native coin (measured at a recipient only as a token)", async () => {
      serve(name);
      const driver = await driverWith(name);
      onChain(driver, name, 1n);
      expect((await driver.quote(request(name, { directDelivery: true }))).venue).toBeUndefined();
      const nativeOut: CaseName = "eth-usdc-eth";
      serve(nativeOut);
      const other = await driverWith(nativeOut);
      onChain(other, nativeOut, 1n);
      expect((await other.quote(request(nativeOut, direct))).venue).toBeUndefined();
      expect(calls).toEqual([]);
    });
  });

  it("uses Kyber's route when it pays more than the pinned route by the margin: the floor is computed here, the transaction built for the wallet", async () => {
    const { quote } = await kyberQuote(name, outOf(name) / 2n);
    expect(quote).toMatchObject({
      dex: "uniswap-v3",
      venue: "kyberswap",
      assetIn: asset(CASES[name].tokenIn),
      assetOut: asset(CASES[name].tokenOut),
      expectedOut: outOf(name),
      minOut: (outOf(name) * 9900n) / 10_000n,
      liquidityUsd: null,
    });
    expect(quote.route).toMatch(/→ .* via KyberSwap \(.*community-v3.*\)/);
    expect(quote.priceImpactBps).toBeGreaterThan(0);
    expect(quote.payload).toMatchObject({ venue: "kyberswap", tx: { to: KYBER_ROUTER[1], chainId: 1, value: "0" } });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /ethereum/api/v1/routes", "POST /ethereum/api/v1/route/build"]);
    const [routes, build] = calls;
    expect(Object.fromEntries(routes!.search)).toEqual({
      tokenIn: lower(CASES[name].tokenIn!),
      tokenOut: lower(CASES[name].tokenOut!),
      amountIn: "10000000000",
    });
    expect(build!.body).toEqual({ routeSummary: routesOf(name).data.routeSummary, sender: lower(WALLET), recipient: lower(WALLET), slippageTolerance: 100 });
    for (const c of calls) expect(c.headers.get("x-client-id")).toBe("diversify-selfhosted");
  });

  it("asks for the transaction only for a route that wins: a route that does not beat the pinned one by the margin builds nothing", async () => {
    // 0.2% under Kyber's output: the margin is 0.5%.
    const { quote } = await kyberQuote(name, (outOf(name) * 998n) / 1000n);
    expect(quote.venue).toBeUndefined();
    expect(calls.map((c) => c.path)).toEqual(["/ethereum/api/v1/routes"]);
    // The same pinned route loses to a venue with a smaller margin.
    calls = [];
    const driver = await driverWith(name, { settings: () => ({ enabled: true, minAdvantageBps: 10 }) });
    onChain(driver, name, (outOf(name) * 998n) / 1000n);
    expect((await driver.quote(request(name))).venue).toBe("kyberswap");
    expect(calls.map((c) => c.path)).toEqual(["/ethereum/api/v1/routes", "/ethereum/api/v1/route/build"]);
    // A request's own margin (0: the pinned route's quote was refused by a check) wins over the setting.
    calls = [];
    const refused = await driverWith(name);
    onChain(refused, name, (outOf(name) * 9999n) / 10_000n);
    expect((await refused.quote(request(name, { venueMarginBps: 0 }))).venue).toBe("kyberswap");
  });

  it("uses it when the pinned routes have no quote at all (an Ondo token they cannot route), whatever the margin, on BNB Chain too", async () => {
    const bsc: CaseName = "bsc-usdt-tslaon-10k";
    const { quote } = await kyberQuote(bsc, new Error("no route"));
    expect(quote).toMatchObject({ venue: "kyberswap", expectedOut: outOf(bsc) });
    expect(quote.route).toMatch(/via KyberSwap \(lunarbase, pmm-1\)/);
    expect(quote.payload).toMatchObject({ tx: { to: KYBER_ROUTER[56], chainId: 56 } });
  });

  it("fails with the pinned routes' error when neither has a route", async () => {
    answers["GET /ethereum/api/v1/routes"] = reply({ code: 4008, message: "route not found", details: null }, 400);
    const driver = await driverWith(name);
    onChain(driver, name, new Error("no route"));
    await expect(driver.quote(request(name))).rejects.toThrow("no route");
  });

  it("is not 'no route' when Kyber could not be reached: the buy fails as an outage of a venue, and the pinned quote stands when there is one", async () => {
    for (const status of [429, 503]) {
      answers["GET /ethereum/api/v1/routes"] = reply({}, status);
      const driver = await driverWith(name);
      onChain(driver, name, new Error("no route"));
      const err = await driver.quote(request(name)).then(
        () => expect.unreachable(),
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(VenueUnavailableError);
      expect(classifyFailure(err)).toMatchObject({ class: "infrastructure", retryable: true });
      onChain(driver, name, 5n);
      expect((await driver.quote(request(name))).venue).toBeUndefined();
    }
  });

  describe("a route that is not used says why, once, and the buy goes through the pinned routers", () => {
    const refused = async (code: string, text: RegExp, setup: () => void, which: CaseName = name) => {
      const log: { code: string; message: string }[] = [];
      serve(which);
      setup();
      const driver = await driverWith(which, { log });
      onChain(driver, which, 1n);
      expect((await driver.quote(request(which))).venue).toBeUndefined();
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({ code });
      expect(log[0]!.message).toMatch(text);
      await driver.quote(request(which));
      expect(log).toHaveLength(1);
    };
    const routes = () => routesOf(name).data;
    const withRoutes = (over: Record<string, unknown>, top: Record<string, unknown> = {}) => {
      answers["GET /ethereum/api/v1/routes"] = reply({ ...routesOf(name), data: { ...routes(), ...top, routeSummary: { ...routes().routeSummary, ...over } } });
    };

    it("when Kyber answers for another swap", async () => {
      await refused("venue.quote_mismatch", /different swap/, () => withRoutes({ tokenOut: "0x00000000000000000000000000000000000000cc" }));
      await refused("venue.quote_mismatch", /different swap/, () => withRoutes({ amountIn: "5" }));
    });

    it("when its router is not the pinned one, or its route carries a fee", async () => {
      await refused("venue.swap_unsafe", /not the pinned/, () => withRoutes({}, { routerAddress: ATTACKER }));
      await refused("venue.swap_unsafe", /not the pinned/, () => withRoutes({ routerAddress: ATTACKER }));
      await refused("venue.swap_unsafe", /carries a fee/, () =>
        withRoutes({ extraFee: { feeAmount: "10", chargeFeeBy: "currency_in", isInBps: true, feeReceiver: ATTACKER } }),
      );
    });

    it("when it returns nothing", async () => {
      await refused("venue.no_output", /returns nothing/, () => withRoutes({ amountOut: "0" }));
    });

    it("when it has no route, or refuses the request", async () => {
      await refused(
        "venue.no_route",
        /route not found/,
        () => (answers["GET /ethereum/api/v1/routes"] = reply({ code: 4008, message: "route not found" }, 400)),
      );
      await refused("venue.api_rejected", /bad request/, () => (answers["GET /ethereum/api/v1/routes"] = reply({ code: 4000, message: "bad request" }, 400)));
    });

    it("when it cannot build the transaction", async () => {
      await refused(
        "venue.api_rejected",
        /malformed/,
        () => (answers["POST /ethereum/api/v1/route/build"] = reply({ code: 4002, message: "Request body is malformed" }, 400)),
      );
    });

    it("when the build is for another amount or another router", async () => {
      const built = buildOf(name);
      await refused(
        "venue.swap_unsafe",
        /different swap/,
        () => (answers["POST /ethereum/api/v1/route/build"] = reply({ ...built, data: { ...built.data, amountIn: "5" } })),
      );
      await refused(
        "venue.swap_unsafe",
        /different swap/,
        () => (answers["POST /ethereum/api/v1/route/build"] = reply({ ...built, data: { ...built.data, routerAddress: ATTACKER } })),
      );
    });

    it("when the transaction fails the guard: another recipient, a lower floor, a fee, another executor", async () => {
      const built = buildOf(name);
      const answer = (data: string) => () => (answers["POST /ethereum/api/v1/route/build"] = reply({ ...built, data: { ...built.data, data } }));
      const bad = (change: Parameters<typeof tampered>[1]) => answer(tampered(name, change).data);
      await refused(
        "venue.swap_unsafe",
        /someone other than the wallet/,
        bad((e) => {
          e.desc.dstReceiver = ATTACKER;
        }),
      );
      await refused(
        "venue.swap_unsafe",
        /below the approved minimum/,
        bad((e) => {
          e.desc.minReturnAmount = e.desc.minReturnAmount / 2n;
        }),
      );
      await refused(
        "venue.swap_unsafe",
        /takes a fee/,
        bad((e) => {
          e.desc.feeReceivers = [ATTACKER];
          e.desc.feeAmounts = [1n];
        }),
      );
      await refused(
        "venue.swap_unsafe",
        /not a pinned KyberSwap executor/,
        bad((e) => {
          e.callTarget = ATTACKER;
          e.desc.srcReceivers = [ATTACKER];
        }),
      );
    });

    it("when Kyber is down (said once, and the venue's outage reaches the buy only when the pinned routes have nothing)", async () => {
      await refused("venue.api_unavailable", /HTTP 503/, () => (answers["GET /ethereum/api/v1/routes"] = reply({}, 503)));
    });
  });

  it("a failure inside the venue is not Kyber's: the pinned quote stands and nothing is hidden when the pinned routes have none", async () => {
    serve(name);
    const driver = await driverWith(name);
    onChain(driver, name, 1n);
    const venue = (driver as unknown as { kyber: { intentOf: () => never } }).kyber;
    vi.spyOn(venue, "intentOf").mockImplementation(() => {
      throw new TypeError("boom");
    });
    expect((await driver.quote(request(name))).venue).toBeUndefined();
    onChain(driver, name, new Error("no route"));
    await expect(driver.quote(request(name))).rejects.toThrow("no route");
  });

  it("covers native coins both ways", async () => {
    for (const native of ["eth-eth-usdc", "eth-usdc-eth", "bsc-bnb-usdt", "bsc-usdt-bnb"] as const) {
      const { quote } = await kyberQuote(native, outOf(native) / 2n);
      expect(quote.venue).toBe("kyberswap");
      expect(quote.payload).toMatchObject({
        tx: { value: native.includes("-eth-usdc") || native.includes("-bnb-usdt") ? CASES[native].amountIn.toString() : "0" },
      });
    }
  });
});

describe("read-only prices", () => {
  const name: CaseName = "bsc-usdt-tslaon-10k";
  const ask = (driver: EvmDriver, which: CaseName = name) =>
    driver.readOnlyQuotes({ assetIn: asset(CASES[which].tokenIn), assetOut: asset(CASES[which].tokenOut), amountIn: CASES[which].amountIn });

  it("show Kyber's price, market makers included, with the venue off: no wallet is sent and no transaction is asked for", async () => {
    serve(name);
    const quotes = await ask(await driverWith(name, { settings: () => OFF }));
    expect(quotes).toEqual([
      { source: "kyberswap", router: "lunarbase, pmm-1", amountOut: outOf(name), priceImpactBps: expect.any(Number), error: null, executable: false },
    ]);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /bsc/api/v1/routes"]);
    expect([...calls[0]!.search.keys()].sort()).toEqual(["amountIn", "tokenIn", "tokenOut"]);
  });

  it("say it could be bought through when the venue is on", async () => {
    serve(name);
    expect(await ask(await driverWith(name))).toMatchObject([{ source: "kyberswap", executable: true }]);
  });

  it("are none for a driver without the venue, and for a chain with no pinned router", async () => {
    serve(name);
    expect(await ask(await driverWith(name, { wired: false }))).toEqual([]);
    expect(calls).toEqual([]);
    const rpc = await startFakeRpc({});
    servers.push(rpc);
    const sepolia = new EvmDriver({ chain: "sepolia", rpcUrls: [rpc.url], confirmations: 1, kyberApi: { baseUrl: BASE, minIntervalMs: 0 } });
    expect(await sepolia.readOnlyQuotes({ assetIn: "native", assetOut: lower(CASES[name].tokenOut!), amountIn: 1n })).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("carry Kyber's own words when it has no route, and say 'could not answer' only for an outage", async () => {
    answers["GET /bsc/api/v1/routes"] = reply({ code: 4010, message: "No pool is eligible to find route on" }, 400);
    expect(await ask(await driverWith(name))).toEqual([
      { source: "kyberswap", router: null, amountOut: null, priceImpactBps: null, error: expect.stringMatching(/No pool is eligible/) },
    ]);
    for (const status of [429, 503, 403]) {
      answers["GET /bsc/api/v1/routes"] = reply({}, status);
      expect(await ask(await driverWith(name))).toMatchObject([{ source: "kyberswap", amountOut: null, unavailable: true }]);
    }
    // An answer for another swap, or in a shape that is not read, is an error line too, not a price.
    answers["GET /bsc/api/v1/routes"] = reply({ code: 0, data: { nonsense: true } });
    expect(await ask(await driverWith(name))).toMatchObject([{ amountOut: null, unavailable: true, error: expect.stringMatching(/unexpected shape/) }]);
    answers["GET /bsc/api/v1/routes"] = reply({
      ...routesOf(name),
      data: { ...routesOf(name).data, routeSummary: { ...routesOf(name).data.routeSummary, amountIn: "5" } },
    });
    expect(await ask(await driverWith(name))).toMatchObject([{ amountOut: null, error: expect.stringMatching(/different swap/) }]);
  });
});

describe("building the swap from a Kyber quote", () => {
  const name: CaseName = "eth-usdc-tslaon-10k";
  const token = lower(CASES[name].tokenIn!);
  const router = lower(KYBER_ROUTER[1]!);
  const chain = (held: bigint) => fakeChain({ [token]: { abi: erc20Abi as Abi, fns: { allowance: () => held } } }).handlers;
  const quoted = async (driver: EvmDriver) => (await kyberQuote(name, 1n, driver)).quote;
  const decoded = (tx: { payload: unknown }) => {
    const { to, data, value } = parseTxPayload(tx.payload);
    return { to: lower(to), data, value };
  };

  it("approves the token to the pinned router for the swap's amount, no more, then swaps", async () => {
    const driver = await driverWith(name, {}, chain(0n));
    const q = await quoted(driver);
    const txs = await driver.buildSwap(q, lower(WALLET), lower(WALLET));
    expect(txs.map((t) => [t.label, t.dependsOnPrevious ?? false])).toEqual([
      ["approve", false],
      ["swap", true],
    ]);
    const approval = decoded(txs[0]!);
    expect(approval.to).toBe(token);
    expect(decodeFunctionData({ abi: erc20Abi, data: approval.data }).args).toEqual([KYBER_ROUTER[1], CASES[name].amountIn]);
    expect(decoded(txs[1]!)).toMatchObject({ to: router, data: buildOf(name).data.data, value: 0n });
    expect(txs[1]!.recipient).toBe(lower(WALLET));
  });

  it("covers the wallet's other open buys of the token when the engine names an allowance, and clears a stale one first", async () => {
    const driver = await driverWith(name, {}, chain(500_000n));
    const q = await quoted(driver);
    const txs = await driver.buildSwap(q, lower(WALLET), lower(WALLET), { allowance: 25_000_000_000n });
    expect(txs.map((t) => t.label)).toEqual(["approve-reset", "approve", "swap"]);
    expect(decodeFunctionData({ abi: erc20Abi, data: decoded(txs[0]!).data }).args).toEqual([KYBER_ROUTER[1], 0n]);
    expect(decodeFunctionData({ abi: erc20Abi, data: decoded(txs[1]!).data }).args).toEqual([KYBER_ROUTER[1], 25_000_000_000n]);
  });

  it("signs nothing for a quote taken before the owner turned the venue off", async () => {
    let settings = ON;
    const driver = await driverWith(name, { settings: () => settings }, chain(0n));
    const q = await quoted(driver);
    settings = { ...ON, enabled: false };
    await expect(driver.buildSwap(q, lower(WALLET), lower(WALLET))).rejects.toThrow(/turned off/);
  });

  it("builds only the swap when the allowance already covers it", async () => {
    const driver = await driverWith(name, {}, chain(CASES[name].amountIn));
    expect((await driver.buildSwap(await quoted(driver), lower(WALLET), lower(WALLET))).map((t) => t.label)).toEqual(["swap"]);
  });

  it("pays the native coin as the transaction's value, with no approval at all", async () => {
    const native: CaseName = "eth-eth-usdc";
    const driver = await driverWith(native, {}, chain(0n));
    const { quote } = await kyberQuote(native, 1n, driver);
    const txs = await driver.buildSwap(quote, lower(WALLET), lower(WALLET));
    expect(txs.map((t) => t.label)).toEqual(["swap"]);
    expect(decoded(txs[0]!).value).toBe(CASES[native].amountIn);
  });

  it("refuses to deliver to anyone else, to approve without limit, to build from an old quote, and to build what the guard no longer accepts", async () => {
    const driver = await driverWith(name, {}, chain(0n));
    const q = await quoted(driver);
    await expect(driver.buildSwap(q, lower(WALLET), "0x00000000000000000000000000000000000000cc")).rejects.toBeInstanceOf(DirectUnsupportedError);
    await expect(driver.buildSwap(q, lower(WALLET), lower(WALLET), { allowance: 2n ** 255n })).rejects.toThrow(/unlimited approval/);
    await expect(driver.buildSwap({ ...q, quotedAt: Date.now() - 61_000 }, lower(WALLET), lower(WALLET))).rejects.toThrow(/s old \(limit 60s\)/);
    await expect(driver.buildSwap({ ...q, minOut: q.minOut * 2n }, lower(WALLET), lower(WALLET))).rejects.toThrow(
      /fails the safety check.*below the approved minimum/,
    );
    await expect(driver.buildSwap({ ...q, amountIn: CASES[name].amountIn + 1n }, lower(WALLET), lower(WALLET))).rejects.toThrow(/fails the safety check/);
    // Another wallet than the one the transaction was built for.
    const other = "0x00000000000000000000000000000000000000dd";
    await expect(driver.buildSwap(q, other, other)).rejects.toThrow(/fails the safety check.*someone other than the wallet/);
    // A payload that was altered after the quote.
    const swapped = { ...q, payload: { ...(q.payload as object), tx: { ...(q.payload as { tx: object }).tx, to: ATTACKER } } };
    await expect(driver.buildSwap(swapped, lower(WALLET), lower(WALLET))).rejects.toThrow(/fails the safety check.*not the KyberSwap router/);
  });

  describe("for a recipient", () => {
    const direct = { directDelivery: true, recipient: lower(RECIPIENT) };
    const builtFor = (to: Address) => ({ ...buildOf(name), data: { ...buildOf(name).data, data: payingTo(name, to) } });
    const quotedFor = async (driver: EvmDriver) => {
      serve(name);
      answers[`POST /${slug(name)}/api/v1/route/build`] = reply(builtFor(RECIPIENT));
      onChain(driver, name, 1n);
      return driver.quote(request(name, direct));
    };

    it("builds the swap that pays the recipient, states it, and approves as for any buy", async () => {
      const driver = await driverWith(name, {}, chain(0n));
      const q = await quotedFor(driver);
      const txs = await driver.buildSwap(q, lower(WALLET), lower(RECIPIENT));
      expect(txs.map((t) => t.label)).toEqual(["approve", "swap"]);
      expect(txs[1]!.recipient).toBe(lower(RECIPIENT));
      expect(decoded(txs[1]!)).toMatchObject({ to: router, data: builtFor(RECIPIENT).data.data });
    });

    it("refuses that quote for any other recipient and for the wallet itself: a transaction pays only whom it was asked to pay", async () => {
      const driver = await driverWith(name, {}, chain(0n));
      const q = await quotedFor(driver);
      await expect(driver.buildSwap(q, lower(WALLET), lower(ATTACKER))).rejects.toThrow(/fails the safety check.*someone other than/);
      await expect(driver.buildSwap(q, lower(WALLET), lower(WALLET))).rejects.toThrow(/fails the safety check.*someone other than/);
    });

    it("the signature itself reads whom the calldata pays: a swap of the router that pays anyone but the stated recipient is not signed", async () => {
      const driver = await driverWith(name, {}, { ...chain(0n), eth_estimateGas: () => "0x30d40", eth_getTransactionCount: () => "0x0" });
      const key = driver.parseSecret(`0x${"0".repeat(63)}1`); // the key of WALLET
      const [swap] = (await driver.buildSwap(await quotedFor(driver), lower(WALLET), lower(RECIPIENT), { allowance: 0n })).slice(-1);
      const payload = (data: string) => ({ ...(swap!.payload as object), data });
      await expect(driver.sign(swap!, key)).resolves.toMatchObject({ hash: expect.stringMatching(/^0x/) });
      // The same bytes said to pay the wallet, and bytes that pay someone else under the recipient's name.
      await expect(driver.sign({ ...swap!, recipient: lower(WALLET) }, key)).rejects.toThrow(/pays .* not the recipient it was built for/);
      await expect(driver.sign({ ...swap!, recipient: undefined }, key)).rejects.toThrow(/not the recipient it was built for/);
      await expect(driver.sign({ ...swap!, payload: payload(builtFor(ATTACKER).data.data) }, key)).rejects.toThrow(/not the recipient it was built for/);
      await expect(driver.sign({ ...swap!, payload: payload("0xdeadbeef") }, key)).rejects.toThrow(/not a KyberSwap router swap/);
    });
  });

  it("does not hide a guard failure that is not its own", async () => {
    const driver = await driverWith(name, {}, chain(0n));
    const q = await quoted(driver);
    const venue = (driver as unknown as { kyber: { intentOf: () => never } }).kyber;
    vi.spyOn(venue, "intentOf").mockImplementation(() => {
      throw new TypeError("boom");
    });
    await expect(driver.buildSwap(q, lower(WALLET), lower(WALLET))).rejects.toThrow("boom");
  });
});
