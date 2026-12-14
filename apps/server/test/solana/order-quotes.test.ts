import { afterEach, describe, expect, it, vi } from "vitest";
import { driver, json, mockNetwork, USDC } from "./helpers.ts";

/** Jupiter's /swap/v2/order (formerly Ultra) as a read-only quote: shown next to the pinned route, executable only when the venue is on and the router is a verified one (order-venue.test.ts). */

const ASMLX = "XshuHQ6o6SVpUNawvnnTMxsZ4tacZsNgVCLorv7TkFq";
const ASMLON = "1eLZPRsn8bAKmoxsqDMH9Q2m2k7GMNp6RLSQGm8ondo";

afterEach(() => vi.unstubAllGlobals());

describe("SolanaDriver.readOnlyQuotes (Jupiter /swap/v2/order)", () => {
  it("reads the order's amount, impact and router (shapes as Jupiter answered for ASMLx, 1 USDC)", async () => {
    const net = mockNetwork({
      http: (url) =>
        url.includes("/swap/v2/order")
          ? json({ outAmount: "77647", priceImpactPct: "0.025052040551586427", router: "okx", swapType: "aggregator" })
          : undefined,
    });
    const [q] = await driver().readOnlyQuotes({ assetIn: USDC, assetOut: ASMLX, amountIn: 1_000_000n });
    expect(q).toEqual({ source: "jupiter-order", router: "okx", amountOut: 77_647n, priceImpactBps: 251, error: null, executable: false });
    const url = new URL(net.httpCalls[0]!.url);
    expect(url.pathname).toBe("/swap/v2/order");
    expect(Object.fromEntries(url.searchParams)).toEqual({ inputMint: USDC, outputMint: ASMLX, amount: "1000000" }); // no taker: no transaction built
  });

  it("passes on why there is no amount (an Ondo token outside market hours) instead of failing", async () => {
    mockNetwork({ http: () => json({ error: "Trading is not available outside of market hours" }) });
    const [q] = await driver().readOnlyQuotes({ assetIn: USDC, assetOut: ASMLON, amountIn: 1_000_000n });
    expect(q).toMatchObject({ amountOut: null, error: "Trading is not available outside of market hours" });
  });

  it("a failing order endpoint is an error on that venue only", async () => {
    mockNetwork({ http: () => json({ error: "busy" }, 503) });
    const [q] = await driver().readOnlyQuotes({ assetIn: USDC, assetOut: ASMLX, amountIn: 1_000_000n });
    expect(q).toMatchObject({ source: "jupiter-order", amountOut: null, error: expect.stringMatching(/HTTP 503/) });
  });
});
