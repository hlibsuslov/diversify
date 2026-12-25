import { NATIVE } from "@diversify/shared";
import { z } from "zod";
import type { ReadOnlyQuote, SwapQuote, SwapQuoteRequest } from "../types.ts";
import { beatsBy, feeInOut, VenueUnavailableError, type VenueLog, type VenueSetting } from "../venue.ts";
import type { EvmChainConfig } from "./dexes.ts";
import { KYBER_NATIVE, KyberApiError, type KyberApiClient, type KyberRoute, type KyberRouteSummary } from "./kyber-api.ts";
import { assertSafeKyberSwap, KYBER_ROUTER, KyberGuardError, type KyberSwapIntent, type KyberSwapTx } from "./kyber-guard.ts";
import { minOutFor, toAddress } from "./math.ts";

/**
 * KyberSwap's aggregator as an execution venue for Ethereum and BNB Chain, behind the owner's `venues.kyberswap` setting. It needs no key: the
 * public host answers a generic client name, and a key (DIVERSIFY_KYBER_API_KEY) only raises the limits. Its prices are read whatever the
 * setting says, next to the pinned routes, so a market maker's depth shows beside a thin pool (read-only quotes: tradability and liquidity);
 * only when the setting is on does a buy go through it, and only when it pays at least the owner's margin more than the pinned route.
 * This class asks for the route, and for the transaction only once the route would win; the transaction is checked by kyber-guard.ts here and
 * again when it is built into the buy. A buy delivered directly asks for a transaction that pays its recipient (2026-12-25). Whatever it cannot verify is not offered; the buy then goes through the pinned on-chain routers and why
 * is logged once. A venue that is merely unreachable is not "no liquidity": see VenueUnavailableError.
 */

export const KyberQuotePayload = z.object({
  venue: z.literal("kyberswap"),
  tx: z.object({ to: z.string(), data: z.string(), value: z.string(), chainId: z.number() }),
});
export type KyberQuotePayload = z.infer<typeof KyberQuotePayload>;

export const isKyberPayload = (payload: unknown): payload is { venue: "kyberswap" } =>
  typeof payload === "object" && payload !== null && (payload as { venue?: unknown }).venue === "kyberswap";

const LOG_REPEAT_MS = 10 * 60_000;

export interface KyberVenueDeps {
  /** Null: the venue was not wired in (a driver made without it): nothing is asked of Kyber. */
  client: KyberApiClient | null;
  settings: () => VenueSetting;
  cfg: EvmChainConfig;
  nativeSymbol: string;
  symbolOf: (token: string) => Promise<string>;
  log: VenueLog;
}

/** What the venue measures itself against. */
export interface KyberAgainst {
  /** What the pinned route pays for the same swap (after its network fee, when `gasPrice` is known): null when it has no quote. */
  pinnedOut: Promise<bigint | null>;
  marginBps: number;
  /** Wei per gas, to compare after fees; null: outputs alone are compared. */
  gasPrice?: bigint | null;
}

const same = (a: string | null | undefined, b: string) => a !== null && a !== undefined && a.toLowerCase() === b.toLowerCase();
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Kyber's own USD values of what goes in and what comes out; its figure for the loss, null when it prices either side at nothing. */
function impactBps(summary: KyberRouteSummary): number | null {
  const input = Number(summary.amountInUsd);
  const output = Number(summary.amountOutUsd);
  return input > 0 && output > 0 ? Math.max(0, Math.round((1 - output / input) * 10_000)) : null;
}

/** The sources a route runs through, e.g. "lunarbase, pmm-1". */
const exchangesOf = (summary: KyberRouteSummary): string => [...new Set(summary.route.flat().map((hop) => hop.exchange ?? "pool"))].slice(0, 6).join(", ");

export class KyberVenue {
  private readonly deps: KyberVenueDeps;
  private readonly told = new Map<string, number>();

  constructor(deps: KyberVenueDeps) {
    this.deps = deps;
  }

  settings(): VenueSetting {
    return this.deps.settings();
  }

  /** The chain has its router pinned and the venue is wired in: prices can be read. */
  get readable(): boolean {
    return this.deps.client !== null && KYBER_ROUTER[this.deps.cfg.evmChainId] !== undefined;
  }

  /** The venue is on: it is readable and the owner turned it on. */
  get active(): boolean {
    return this.readable && this.settings().enabled;
  }

  /**
   * Turned on for this request: no DEX pinned (a pinned DEX and a vault's routes keep the on-chain routers), and the output stays on the
   * wallet or is a token paid to the named recipient of a direct delivery. The router checks the minimum by the balance of the address it
   * pays (kyber-guard.ts), and a token's arrival is read from the receipt at that address; the native coin's is not, so it keeps the
   * on-chain routers.
   */
  usableFor(req: SwapQuoteRequest): boolean {
    const delivers = req.directDelivery !== true || (req.recipient !== undefined && req.assetOut !== NATIVE);
    return this.active && req.dexes === undefined && delivers && !(req.assetIn === NATIVE && req.assetOut === NATIVE) && req.assetIn !== req.assetOut;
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

  /** The route, checked against the swap that was asked for. Throws KyberApiError when Kyber fails, KyberGuardError when its answer is not what was asked. */
  private async route(req: { assetIn: string; assetOut: string; amountIn: bigint }): Promise<KyberRoute> {
    const { cfg, client } = this.deps;
    const { tokenIn, tokenOut } = this.tokens(req);
    const route = await client!.routes({ chainId: cfg.evmChainId, tokenIn, tokenOut, amount: req.amountIn });
    const { routeSummary: s } = route;
    if (!same(s.tokenIn, tokenIn ?? KYBER_NATIVE) || !same(s.tokenOut, tokenOut ?? KYBER_NATIVE) || s.amountIn !== req.amountIn.toString())
      throw new KyberGuardError("quote_mismatch", "KyberSwap answered for a different swap than requested");
    // The router is named twice in one answer (beside the summary and inside it): both have to be the pinned one.
    for (const named of [route.routerAddress, s.routerAddress ?? route.routerAddress])
      if (!same(named, KYBER_ROUTER[cfg.evmChainId]!))
        throw new KyberGuardError("wrong_router", `KyberSwap names ${named} as its router, not the pinned ${KYBER_ROUTER[cfg.evmChainId]}`);
    if (s.extraFee && ((s.extraFee.feeAmount ?? "") !== "" || (s.extraFee.feeReceiver ?? "") !== ""))
      throw new KyberGuardError("fee", "KyberSwap's route carries a fee");
    if (BigInt(s.amountOut) <= 0n) throw new KyberGuardError("no_output", "the route returns nothing for this amount");
    return route;
  }

  /**
   * A route that would win against the pinned one, with a transaction that passed the guard, as a quote; null (the reason logged when it is
   * the venue's doing) when there is none. Throws VenueUnavailableError when Kyber could not be reached. The transaction is built only for a
   * route that beats the pinned route by the margin (or when the pinned route has no quote): building one asks market makers to sign.
   */
  async quote(req: SwapQuoteRequest, against: KyberAgainst): Promise<SwapQuote | null> {
    const { cfg, client } = this.deps;
    const { tokenIn, tokenOut } = this.tokens(req);
    const pair = `${tokenIn?.slice(0, 8) ?? "native"}…→${tokenOut?.slice(0, 8) ?? "native"}…`;
    const skip = (code: string, why: string): null => {
      this.note(code, `KyberSwap route not used for ${pair}: ${why}`);
      return null;
    };
    const failed = (err: unknown): null => {
      if (err instanceof KyberApiError && err.transient) {
        this.note("api_unavailable", `KyberSwap could not be reached for ${pair}: ${err.message}`);
        throw new VenueUnavailableError(err.message, { cause: err });
      }
      if (err instanceof KyberApiError) return skip(err.noRoute ? "no_route" : "api_rejected", err.message);
      if (err instanceof KyberGuardError) return skip(err.code === "quote_mismatch" || err.code === "no_output" ? err.code : "swap_unsafe", err.message);
      throw err;
    };

    let route: KyberRoute;
    try {
      route = await this.route(req);
    } catch (err) {
      return failed(err);
    }
    const expectedOut = BigInt(route.routeSummary.amountOut);
    const pinnedOut = await against.pinnedOut;
    // No transaction for a route that would not be chosen: a quote that does not win is not a reason to ask market makers to sign.
    const gas = route.routeSummary.gas && /^\d+$/.test(route.routeSummary.gas) ? BigInt(route.routeSummary.gas) : null;
    const gasEstimate = against.gasPrice && gas !== null ? gas * against.gasPrice : null;
    const net = expectedOut - (gasEstimate === null ? 0n : feeInOut(gasEstimate, req.outPerNative));
    if (pinnedOut !== null && !beatsBy(net, pinnedOut, against.marginBps)) return null;
    const minOut = minOutFor(expectedOut, req.slippageBps);

    // The recipient of a direct delivery, or the wallet: the guard holds the transaction to exactly that address.
    const payee = req.directDelivery === true && req.recipient !== undefined ? req.recipient : req.wallet;
    let tx: KyberSwapTx;
    try {
      const built = await client!.build({
        chainId: cfg.evmChainId,
        routeSummary: route.routeSummary,
        sender: req.wallet,
        recipient: payee,
        slippageBps: req.slippageBps,
      });
      if (built.amountIn !== req.amountIn.toString() || !same(built.routerAddress, KYBER_ROUTER[cfg.evmChainId]!))
        throw new KyberGuardError("build_mismatch", "KyberSwap built a different swap than requested");
      tx = { to: built.routerAddress, data: built.data, value: built.transactionValue, chainId: cfg.evmChainId };
      assertSafeKyberSwap(tx, this.intentOf({ ...req, recipient: payee }, minOut));
    } catch (err) {
      return failed(err);
    }
    const symbols = await Promise.all([
      tokenIn ? this.deps.symbolOf(tokenIn) : this.deps.nativeSymbol,
      tokenOut ? this.deps.symbolOf(tokenOut) : this.deps.nativeSymbol,
    ]);
    const payload: KyberQuotePayload = { venue: "kyberswap", tx };
    return {
      // DexId names the on-chain DEXes; the Uniswap API venue's quotes carry the same placeholder, and `venue` says where this one came from.
      dex: "uniswap-v3",
      venue: "kyberswap",
      venues: ["kyberswap"],
      assetIn: req.assetIn,
      assetOut: req.assetOut,
      amountIn: req.amountIn,
      expectedOut,
      minOut,
      priceImpactBps: impactBps(route.routeSummary),
      route: `${symbols[0]} → ${symbols[1]} via KyberSwap (${exchangesOf(route.routeSummary)})`,
      liquidityUsd: null,
      gasEstimate,
      ...(gas !== null ? { swapGas: gas } : {}),
      payload,
      quotedAt: Date.now(),
    };
  }

  /** What the guard holds a swap of this quote to. */
  intentOf(req: { assetIn: string; assetOut: string; amountIn: bigint; wallet: string; recipient?: string }, minOut: bigint): KyberSwapIntent {
    const { tokenIn, tokenOut } = this.tokens(req);
    const wallet = toAddress(req.wallet);
    const recipient = req.recipient === undefined ? wallet : toAddress(req.recipient);
    return { chainId: this.deps.cfg.evmChainId, wallet, tokenIn, tokenOut, amountIn: req.amountIn, minOut, ...(recipient !== wallet ? { recipient } : {}) };
  }

  /** Kyber's price for the swap, whatever the setting says, for comparison: never a transaction. */
  async readOnly(req: { assetIn: string; assetOut: string; amountIn: bigint }): Promise<ReadOnlyQuote[]> {
    if (!this.readable || req.assetIn === req.assetOut) return [];
    try {
      const { routeSummary } = await this.route(req);
      return [
        {
          source: "kyberswap",
          router: exchangesOf(routeSummary),
          amountOut: BigInt(routeSummary.amountOut),
          priceImpactBps: impactBps(routeSummary),
          error: null,
          // Bought through when the venue is on and the route beats the pinned one: the guard reads every route's transaction the same way.
          executable: this.settings().enabled,
        },
      ];
    } catch (err) {
      const unavailable = err instanceof KyberApiError && err.transient;
      return [
        {
          source: "kyberswap",
          router: null,
          amountOut: null,
          priceImpactBps: null,
          error: err instanceof KyberApiError || err instanceof KyberGuardError ? err.message : message(err),
          ...(unavailable ? { unavailable: true } : {}),
        },
      ];
    }
  }
}
