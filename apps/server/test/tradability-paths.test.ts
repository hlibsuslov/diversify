import { describe, expect, it } from "vitest";
import { tradabilitySummary, type Tradability } from "@diversify/shared";
import type { ChainDriver, SwapQuote, SwapQuoteRequest } from "../src/chains/types.ts";
import type { Store } from "../src/db/store.ts";
import { stockPaths } from "../src/engine/tradability.ts";
import type { TokenCatalog } from "../src/tokens/catalog.ts";

/**
 * Issue #48, phase 4: an assessment of a stock also says how a pot in each other stablecoin reaches it, straight or through the hub
 * (Solana: USDT → USDC → Vx through JupiterZ), and the catalog's summary says what fills the buy (a market maker or a pool).
 */

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const VX = "XsqgsbXwWogGJsNcVZ3TyVouy2MbTkfCFhCGGGcQZ2p";

/** Vx: $0.44 from USDC fills at -0.3% (JupiterZ); from USDT straight to the $721 pool it loses 10.8%; USDT → USDC costs 0.1%. */
function driver(): ChainDriver {
  const quote = async (req: SwapQuoteRequest): Promise<SwapQuote> => {
    const out =
      req.assetIn === USDT && req.assetOut === USDC
        ? (req.amountIn * 999n) / 1000n
        : req.assetIn === USDT && req.assetOut === VX
          ? 892n
          : req.assetIn === USDC && req.assetOut === VX
            ? (req.amountIn * 1000n) / 440_000n
            : 0n;
    return {
      dex: "jupiter",
      assetIn: req.assetIn,
      assetOut: req.assetOut,
      amountIn: req.amountIn,
      expectedOut: out,
      minOut: out,
      priceImpactBps: 0,
      route: "test",
      liquidityUsd: null,
      gasEstimate: null,
      payload: null,
      quotedAt: Date.now(),
    };
  };
  return { quote, stockHub: (assetIn: string) => (assetIn === USDC ? null : { asset: USDC, minAdvantageBps: 50 }) } as unknown as ChainDriver;
}

describe("paths to a stock from the other stablecoins", () => {
  it("quotes USDT straight and through USDC, marks the better one, and weighs both against the buy from USDC", async () => {
    const deps = { store: { executionsByStatus: () => [] } as unknown as Store, catalog: { decimals: async () => 6 } as unknown as TokenCatalog };
    const reference = 1000n; // what $0.44 of USDC buys
    const paths = await stockPaths(driver(), deps, "solana", USDC, VX, 0.44, reference, "11111111111111111111111111111111");
    expect(paths.map((p) => [p.fromSymbol, p.route, p.best])).toEqual([
      ["USDT", "direct", false],
      ["USDT", "via_hub", true],
    ]);
    expect(paths[0]!.costPct).toBeCloseTo(10.8, 1);
    expect(paths[1]).toMatchObject({ hub: USDC, error: null });
    expect(paths[1]!.costPct).toBeLessThan(0.5);
  });

  it("says in the summary what fills the smallest working size", () => {
    const size = (usd: number, source: string | null, status: "TRADABLE" | "NO_BUY_ROUTE") => ({
      usd,
      amountIn: "1",
      status,
      reason: null,
      buy: source ? { source, router: null, executable: true, amountOut: "1", priceImpactBps: 0, error: null } : null,
      sell: null,
      alternatives: [],
      roundTripCostPct: null,
      referenceDeviationPct: null,
    });
    const t: Tradability = {
      chain: "solana",
      token: VX,
      symbol: "Vx",
      quoteAsset: USDC,
      checkedAt: new Date().toISOString(),
      sizes: [size(1, null, "NO_BUY_ROUTE"), size(10, "jupiter-order", "TRADABLE"), size(100, "jupiter-metis", "TRADABLE")],
      maxTradableUsd: 100,
      status: "NO_BUY_ROUTE",
    };
    expect(tradabilitySummary(t)).toMatchObject({ status: "available_from", fromUsd: 10, venue: "jupiter-order" });
  });
});
