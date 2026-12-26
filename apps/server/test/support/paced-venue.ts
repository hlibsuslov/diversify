import type { Tradability } from "@diversify/shared";
import { vi } from "vitest";
import type { App } from "../../src/app.ts";
import type { ChainDriver, ReadOnlyQuote, SwapQuote, SwapQuoteRequest } from "../../src/chains/types.ts";
import { JupiterError } from "../../src/chains/solana/jupiter.ts";
import { type JupiterGroup, JupiterPace } from "../../src/chains/solana/jupiter-pace.ts";

/**
 * Jupiter as a check meets it, without Jupiter: every request waits for its turn in the engine's own pacer and then for an answer. Under fake
 * timers its `requests` and the clock say what a check costs. `keyless`: the fixed gap of 2.1 s per group, what the pacer falls back to
 * when answers name no limit. `windows`: the limits Jupiter's answers named on 2026-12-22 (100 quotes and 20 orders in 10 s).
 */
export const ANSWER_MS = 400;
const WINDOW_MS = 10_000;
const PER_WINDOW: Record<JupiterGroup, number> = { quote: 100, order: 20, other: 5 };

export const SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const COIN = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
export const STOCK = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";
export const ONDO = "k18WJUULWheRkSpSquYGdNNmtuE2Vbw1hpuUi92ondo";

export interface PacedVenue {
  driver: ChainDriver;
  /** Every request sent, in order. */
  requests: { group: JupiterGroup; at: number; from: string; to: string; amountIn: bigint }[];
  /** What the venue answers instead of a quote, for a request it wants to refuse; null: a quote. */
  refuse: (r: { group: JupiterGroup; from: string; to: string; amountIn: bigint }) => Error | null;
  /** One way, share of the input kept: 0.999 is a 0.1% cost. */
  keeps: number;
}

export function pacedVenue(mode: "keyless" | "windows" = "keyless"): PacedVenue {
  const pace = new JupiterPace(2_100);
  const used: Record<JupiterGroup, { resetAt: number; n: number }> = {
    quote: { resetAt: 0, n: 0 },
    order: { resetAt: 0, n: 0 },
    other: { resetAt: 0, n: 0 },
  };
  const venue: PacedVenue = { driver: null as never, requests: [], refuse: () => null, keeps: 0.999 };
  const headers = (group: JupiterGroup): Headers => {
    if (mode === "keyless") return new Headers();
    const w = used[group];
    if (Date.now() >= w.resetAt) Object.assign(w, { resetAt: Date.now() + WINDOW_MS, n: 0 });
    w.n++;
    return new Headers({
      "x-ratelimit-current": String(w.n),
      "x-ratelimit-remaining": String(Math.max(0, PER_WINDOW[group] - w.n)),
      "x-ratelimit-reset": String(Math.ceil(w.resetAt / 1_000)),
    });
  };
  const ask = async (group: JupiterGroup, from: string, to: string, amountIn: bigint): Promise<bigint> => {
    await pace.turn(group);
    venue.requests.push({ group, at: Date.now(), from, to, amountIn });
    await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
    const refused = venue.refuse({ group, from, to, amountIn });
    const status = refused instanceof JupiterError ? (refused.status ?? 500) : 200;
    pace.answered(group, { status, ok: status < 400, headers: headers(group) });
    if (refused) throw refused;
    // Every token is worth $1 at the stablecoin's own decimals: only the cost matters here.
    return BigInt(Math.floor(Number(amountIn) * venue.keeps));
  };
  venue.driver = {
    async quote(req: SwapQuoteRequest): Promise<SwapQuote> {
      const expectedOut = await ask("quote", req.assetIn, req.assetOut, req.amountIn);
      return {
        dex: "jupiter",
        assetIn: req.assetIn,
        assetOut: req.assetOut,
        amountIn: req.amountIn,
        expectedOut,
        minOut: expectedOut,
        priceImpactBps: 5,
        route: "test",
        liquidityUsd: null,
        gasEstimate: null,
        payload: null,
        quotedAt: Date.now(),
      };
    },
    async readOnlyQuotes(req: { assetIn: string; assetOut: string; amountIn: bigint }): Promise<ReadOnlyQuote[]> {
      try {
        const amountOut = await ask("order", req.assetIn, req.assetOut, req.amountIn);
        return [{ source: "jupiter-order", router: "jupiterz", amountOut, priceImpactBps: 2, error: null, executable: true }];
      } catch (err) {
        const status = err instanceof JupiterError ? err.status : null;
        const unavailable = status === null || status === 429 || status >= 500;
        return [
          { source: "jupiter-order", router: null, amountOut: null, priceImpactBps: null, error: (err as Error).message, ...(unavailable && { unavailable }) },
        ];
      }
    },
    // The owner's order venue is on: a stock is also reached through USDC (engine/conversion.ts).
    stockHub: (assetIn: string) => (assetIn === SOL_USDC ? null : { asset: SOL_USDC, minAdvantageBps: 50 }),
  } as unknown as ChainDriver;
  return venue;
}

/** Puts the venue in the place of the app's Solana driver, and a coin, an xStock and an Ondo token in its catalog. */
export function useVenue(app: App, venue: PacedVenue): void {
  vi.spyOn(app.chains, "get").mockReturnValue(venue.driver);
  vi.spyOn(app.chains, "enabled").mockReturnValue(true);
  vi.spyOn(app.catalog, "decimals").mockResolvedValue(6);
  vi.spyOn(app.catalog, "stockReference").mockResolvedValue({ priceUsd: 1, unitsPerToken: 1 } as never);
  const add = (address: string, symbol: string, provider?: "xstocks" | "ondo") => {
    app.store.upsertTokenSeed({ chain: "solana", address, symbol, name: symbol, decimals: 6, logoUrl: null, source: "test", verified: true, tags: [] });
    if (provider)
      app.store.setTokenStock("solana", address, {
        provider,
        ticker: symbol,
        isin: null,
        halted: false,
        multiplier: 1,
        referencePriceUsd: null,
        referenceAt: null,
      });
  };
  add(COIN, "JUP");
  add(STOCK, "NVDAx", "xstocks");
  add(ONDO, "SLVon", "ondo");
}

/** Runs work under fake timers to its end; what it gave and how many simulated seconds it took. */
export async function timed<T>(work: () => Promise<T>, maxMs = 3_600_000): Promise<{ value: T; seconds: number }> {
  const from = Date.now();
  let done: { value: T; at: number } | { error: unknown } | null = null;
  void work().then(
    (value) => {
      done = { value, at: Date.now() };
    },
    (error: unknown) => {
      done = { error };
    },
  );
  while (done === null) {
    if (Date.now() - from > maxMs) throw new Error("it never ended");
    await vi.advanceTimersByTimeAsync(100);
  }
  const ended = done as { value: T; at: number } | { error: unknown };
  if ("error" in ended) throw ended.error;
  return { value: ended.value, seconds: Math.round((ended.at - from) / 100) / 10 };
}

/** A stored ladder, each size filling at `costPct` one way, quoted at `at`. */
export function storedLadder(address: string, at: string, costPct = 0.1, sizes: readonly number[] = [10, 100, 500, 1_000, 10_000]): Tradability {
  const way = { source: "jupiter-metis", router: null, executable: true, amountOut: "1", priceImpactBps: Math.round(costPct * 100), error: null };
  return {
    chain: "solana",
    token: address,
    symbol: "T",
    quoteAsset: SOL_USDC,
    checkedAt: at,
    sizes: sizes.map((usd) => ({
      usd,
      amountIn: String(usd * 1_000_000),
      status: "TRADABLE" as const,
      reason: null,
      buy: way,
      sell: way,
      alternatives: [],
      roundTripCostPct: costPct * 2,
      referenceDeviationPct: null,
      checkedAt: at,
    })),
    maxTradableUsd: Math.max(...sizes),
    status: "TRADABLE",
  };
}
