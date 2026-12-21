import { NATIVE } from "@diversify/shared";
import { z } from "zod";
import type { ReadOnlyQuote, SwapQuote, SwapQuoteRequest } from "../types.ts";
import type { VenueLog, VenueSetting } from "../venue.ts";
import type { EvmChainConfig } from "./dexes.ts";
import { minOutFor, toAddress } from "./math.ts";
import { UniswapApiError, type UniswapApiClient, type UniswapQuote } from "./uniswap-api.ts";
import { UNIVERSAL_ROUTER, UniswapGuardError, assertSafeUniswapSwap, type UniswapSwapIntent, type UniswapSwapTx } from "./uniswap-guard.ts";

/**
 * The Uniswap Trading API as an execution venue for Ethereum and BNB Chain, behind a key (DIVERSIFY_UNISWAP_API_KEY or the panel's) and the
 * owner's `venues.uniswapApi` setting. This class asks for a classic route and checks the transaction it comes with (uniswap-guard.ts); the
 * driver builds the approvals around it and signs. UniswapX routes (Dutch auctions, filled by others against an order the wallet signs as
 * typed data) are only reported, never executed: that needs the wallet to sign an order between quote and build, which this engine's
 * quote, build, sign sequence has no place for, and which could not be checked here against the signing it would ask for.
 * Whatever this class cannot verify is not offered; the buy then goes through the pinned on-chain routers, and why is logged once.
 */

export const UniswapQuotePayload = z.object({
  venue: z.literal("uniswap-api"),
  tx: z.object({ to: z.string(), from: z.string().nullish(), data: z.string(), value: z.string(), chainId: z.number() }),
});
export type UniswapQuotePayload = z.infer<typeof UniswapQuotePayload>;

export const isUniswapPayload = (payload: unknown): payload is { venue: "uniswap-api" } =>
  typeof payload === "object" && payload !== null && (payload as { venue?: unknown }).venue === "uniswap-api";

const LOG_REPEAT_MS = 10 * 60_000;

export interface UniswapVenueDeps {
  /** Null: no key is configured. */
  client: UniswapApiClient | null;
  settings: () => VenueSetting;
  cfg: EvmChainConfig;
  nativeSymbol: string;
  symbolOf: (token: string) => Promise<string>;
  log: VenueLog;
}

const same = (a: string | null | undefined, b: string) => a !== null && a !== undefined && a.toLowerCase() === b.toLowerCase();

export class UniswapVenue {
  private readonly deps: UniswapVenueDeps;
  private readonly told = new Map<string, number>();

  constructor(deps: UniswapVenueDeps) {
    this.deps = deps;
  }

  settings(): VenueSetting {
    return this.deps.settings();
  }

  /** A key is set and this chain has a pinned router: quotes can be read. */
  get readable(): boolean {
    return this.deps.client !== null && UNIVERSAL_ROUTER[this.deps.cfg.evmChainId] !== undefined;
  }

  /** The venue is on: a key is set, the chain has its router, and the owner turned it on. */
  get active(): boolean {
    return this.readable && this.settings().enabled;
  }

  /**
   * The venue is turned on for this request: a buy that stays on the wallet, with no DEX pinned (a pinned DEX, a vault's V3-only routes and a
   * direct delivery all keep the on-chain routers).
   */
  usableFor(req: SwapQuoteRequest): boolean {
    return this.active && req.dexes === undefined && req.directDelivery !== true && !(req.assetIn === NATIVE && req.assetOut === NATIVE);
  }

  private note(code: string, text: string): void {
    const key = `${code}:${text}`;
    const last = this.told.get(key);
    if (last !== undefined && Date.now() - last < LOG_REPEAT_MS) return;
    this.told.set(key, Date.now());
    this.deps.log("info", `venue.${code}`, text);
  }

  private tokens(req: { assetIn: string; assetOut: string }) {
    return { tokenIn: req.assetIn === NATIVE ? null : toAddress(req.assetIn), tokenOut: req.assetOut === NATIVE ? null : toAddress(req.assetOut) };
  }

  /** A classic route with a transaction that passed the guard, as a quote; null (with the reason logged) when there is none. */
  async quote(req: SwapQuoteRequest): Promise<SwapQuote | null> {
    const { cfg, client } = this.deps;
    const { tokenIn, tokenOut } = this.tokens(req);
    const pair = `${tokenIn?.slice(0, 8) ?? "native"}…→${tokenOut?.slice(0, 8) ?? "native"}…`;
    const skip = (code: string, why: string): null => {
      this.note(code, `Uniswap API route not used for ${pair}: ${why}`);
      return null;
    };
    let answer: UniswapQuote;
    try {
      answer = await client!.quote({
        chainId: cfg.evmChainId,
        tokenIn,
        tokenOut,
        amount: req.amountIn,
        swapper: req.wallet,
        slippageBps: req.slippageBps,
        executable: true,
      });
    } catch (err) {
      return skip("api_unavailable", err instanceof Error ? err.message : String(err));
    }
    if (answer.routing !== "CLASSIC") return skip("routing_unsupported", `Uniswap routed it as ${answer.routing}, which is not executed here`);
    const { quote } = answer;
    if (
      !same(quote.input.token, tokenIn ?? "0x0000000000000000000000000000000000000000") ||
      !same(quote.output.token, tokenOut ?? "0x0000000000000000000000000000000000000000") ||
      quote.input.amount !== req.amountIn.toString() ||
      (quote.swapper && !same(quote.swapper, req.wallet)) ||
      (quote.output.recipient && !same(quote.output.recipient, req.wallet)) ||
      (quote.chainId !== undefined && quote.chainId !== null && quote.chainId !== cfg.evmChainId)
    )
      return skip("quote_mismatch", "Uniswap answered for a different swap than requested");
    const expectedOut = BigInt(quote.output.amount);
    if (expectedOut <= 0n) return skip("no_output", "the route returns nothing for this amount");
    const minOut = minOutFor(expectedOut, req.slippageBps);

    let tx: UniswapSwapTx;
    try {
      tx = answer.swapTransaction ?? (await client!.swap(quote));
    } catch (err) {
      return skip("api_unavailable", err instanceof Error ? err.message : String(err));
    }
    try {
      assertSafeUniswapSwap(tx, this.intentOf(req, minOut));
    } catch (err) {
      if (err instanceof UniswapGuardError) return skip("swap_unsafe", err.message);
      throw err;
    }
    const symbols = await Promise.all([
      tokenIn ? this.deps.symbolOf(tokenIn) : this.deps.nativeSymbol,
      tokenOut ? this.deps.symbolOf(tokenOut) : this.deps.nativeSymbol,
    ]);
    const pools = [...new Set((quote.route ?? []).flat().map((p) => p.type?.replace("-pool", "") ?? "pool"))];
    const payload: UniswapQuotePayload = { venue: "uniswap-api", tx: { to: tx.to, from: tx.from, data: tx.data, value: tx.value, chainId: tx.chainId } };
    return {
      dex: "uniswap-v3",
      venue: "uniswap-api",
      venues: ["uniswap-api"],
      assetIn: req.assetIn,
      assetOut: req.assetOut,
      amountIn: req.amountIn,
      expectedOut,
      minOut,
      priceImpactBps: quote.priceImpact === undefined || quote.priceImpact === null ? null : Math.round(Math.max(0, quote.priceImpact) * 100),
      route: `${symbols[0]} → ${symbols[1]} via Uniswap API (${pools.join(", ") || "classic"})`,
      liquidityUsd: null,
      gasEstimate: quote.gasFee && /^\d+$/.test(quote.gasFee) ? BigInt(quote.gasFee) : null,
      payload,
      quotedAt: Date.now(),
    };
  }

  /** What the guard holds a swap of this quote to. */
  intentOf(req: { assetIn: string; assetOut: string; amountIn: bigint; wallet: string }, minOut: bigint): UniswapSwapIntent {
    const { tokenIn, tokenOut } = this.tokens(req);
    return {
      chainId: this.deps.cfg.evmChainId,
      wallet: toAddress(req.wallet),
      tokenIn,
      tokenOut,
      wrappedNative: toAddress(this.deps.cfg.wrappedNative.address),
      amountIn: req.amountIn,
      minOut,
      nowSec: Math.floor(Date.now() / 1000),
    };
  }

  /** Uniswap's price for the swap, whatever it routes through (UniswapX included), for comparison: never a transaction. */
  async readOnly(req: { assetIn: string; assetOut: string; amountIn: bigint }): Promise<ReadOnlyQuote[]> {
    if (!this.readable) return [];
    const { tokenIn, tokenOut } = this.tokens(req);
    try {
      const { routing, quote } = await this.deps.client!.quote({
        chainId: this.deps.cfg.evmChainId,
        tokenIn,
        tokenOut,
        amount: req.amountIn,
        slippageBps: 100,
        executable: false,
      });
      const pools = (quote.route ?? []).flat().map((p) => p.type);
      // Executable: the venue is on and this is a classic route over the pools the guard reads (V4 pools are not among them).
      const executable = this.settings().enabled && routing === "CLASSIC" && pools.length > 0 && pools.every((t) => t === "v2-pool" || t === "v3-pool");
      return [
        {
          source: "uniswap-api",
          router: routing,
          amountOut: BigInt(quote.output.amount),
          priceImpactBps: quote.priceImpact === undefined || quote.priceImpact === null ? null : Math.round(Math.max(0, quote.priceImpact) * 100),
          error: null,
          executable,
        },
      ];
    } catch (err) {
      return [
        { source: "uniswap-api", router: null, amountOut: null, priceImpactBps: null, error: err instanceof UniswapApiError ? err.message : String(err) },
      ];
    }
  }
}
