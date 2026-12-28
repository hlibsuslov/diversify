import { NATIVE } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CowApiClient } from "../../src/chains/evm/cow-api.ts";
import { cowPrice } from "../../src/chains/evm/cow-venue.ts";
import { EvmDriver } from "../../src/chains/evm/index.ts";
import type { SwapQuote } from "../../src/chains/types.ts";
import { COW_CASES, cowAnswer, type CowCase, cowResponse } from "./cow-fixtures.ts";

/** CoW Protocol's price beside the other read-only quotes: shown, never executable, never asked when a buy is quoted. No network. */

let asked: string[] = [];
let answer: () => Response | Promise<Response>;
beforeEach(() => {
  asked = [];
  answer = () => new Response("{}", { status: 500 });
  vi.stubGlobal("fetch", (input: string | URL | Request) => {
    asked.push(String(input));
    return Promise.resolve(answer());
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const client = () => new CowApiClient({ minIntervalMs: 0 });
const request = (name: CowCase) => {
  const { sell, buy, amount } = COW_CASES[name];
  return { assetIn: sell.toLowerCase(), assetOut: buy === null ? NATIVE : buy.toLowerCase(), amountIn: amount };
};
const price = (name: CowCase) => cowPrice(client(), COW_CASES[name].chainId, request(name));
const serve = (name: CowCase) => {
  answer = () => cowResponse(cowAnswer(name));
};

describe("cowPrice", () => {
  it("is the amount after fees, not executable, and labelled as CoW could or couldn't verify it", async () => {
    serve("bsc-usdt-kmbx-100");
    expect(await price("bsc-usdt-kmbx-100")).toEqual([
      { source: "cow", router: null, amountOut: 954090547664999322n, priceImpactBps: null, error: null, executable: false, verified: false },
    ]);
    serve("eth-usdc-weth-100");
    expect(await price("eth-usdc-weth-100")).toMatchObject([{ executable: false, verified: true }]);
    serve("bsc-usdt-bnb-100");
    expect(await price("bsc-usdt-bnb-100")).toMatchObject([{ source: "cow", error: null }]);
  });

  it("says why there is none, and tells an outage from an answer", async () => {
    serve("error-too-small");
    const [none] = await price("error-too-small");
    expect(none).toMatchObject({ amountOut: null, error: expect.stringMatching(/InsufficientLiquidity/) });
    expect(none).not.toHaveProperty("unavailable");
    answer = () => cowResponse({ status: 429, body: {} });
    expect(await price("eth-usdc-kmbx-100")).toMatchObject([{ amountOut: null, unavailable: true, executable: false }]);
  });

  it("an answer for another swap is no price", async () => {
    const { body } = cowAnswer("eth-usdc-kmbx-100");
    const wrong = [
      { buyToken: "0x00000000000000000000000000000000000000bb" },
      { sellToken: "0x00000000000000000000000000000000000000bb" },
      { sellAmount: "1" },
      { buyAmount: "0" },
    ];
    for (const over of wrong) {
      answer = () => cowResponse({ status: 200, body: { ...body, quote: { ...body.quote, ...over } } });
      expect(await price("eth-usdc-kmbx-100")).toMatchObject([{ amountOut: null, error: "CoW Protocol answered for a different swap than requested" }]);
    }
  });

  it("isn't asked for what CoW can't sell or doesn't serve", async () => {
    const req = request("eth-usdc-kmbx-100");
    expect(await cowPrice(null, 1, req)).toEqual([]);
    expect(await cowPrice(client(), 11155111, req)).toEqual([]);
    expect(await cowPrice(client(), 1, { ...req, assetIn: NATIVE })).toEqual([]);
    expect(await cowPrice(client(), 1, { ...req, assetOut: req.assetIn })).toEqual([]);
    expect(await cowPrice(client(), 1, { ...req, amountIn: 0n })).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe("in the driver", () => {
  const driver = (cowApi?: CowApiClient) => new EvmDriver({ chain: "ethereum", rpcUrls: ["http://rpc.test"], confirmations: 1, ...(cowApi ? { cowApi } : {}) });

  it("stands among the read-only quotes, and is absent when not wired in", async () => {
    serve("eth-usdc-kmbx-100");
    expect(await driver(client()).readOnlyQuotes(request("eth-usdc-kmbx-100"))).toMatchObject([{ source: "cow", executable: false }]);
    expect(await driver().readOnlyQuotes(request("eth-usdc-kmbx-100"))).toEqual([]);
  });

  it("is never asked when a buy is quoted, however much more it would pay", async () => {
    serve("eth-usdc-kmbx-100");
    const d = driver(client());
    const pinned = { dex: "uniswap-v3", expectedOut: 1n } as SwapQuote;
    vi.spyOn(d as unknown as { onChainQuote: () => Promise<SwapQuote> }, "onChainQuote").mockResolvedValue(pinned);
    const req = { ...request("eth-usdc-kmbx-100"), slippageBps: 100, wallet: "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf" };
    expect(await d.quote(req)).toBe(pinned);
    expect(asked).toEqual([]);
  });
});
