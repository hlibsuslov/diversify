import { NATIVE } from "@diversify/shared";
import { getAddressDecoder, type Transaction } from "@solana/kit";
import { z } from "zod";
import type { SwapQuote, SwapQuoteRequest } from "../types.ts";
import type { VenueLog, VenueSetting } from "../venue.ts";
import { WSOL_MINT } from "./balances.ts";
import { JupiterError, type JupiterClient, type JupiterOrder } from "./jupiter.ts";
import {
  EXCLUDED_ORDER_ROUTERS,
  OrderIntent,
  VERIFIED_ORDER_ROUTERS,
  type VerifiedOrder,
  assertSafeOrderTransaction,
  decodeOrderTransaction,
  loadedAddresses,
  messageLookups,
} from "./order-guard.ts";
import { SwapGuardError } from "./swap-guard.ts";

/**
 * Jupiter Swap API V2 as an execution venue (GET /swap/v2/order with the wallet as taker, then POST /swap/v2/execute), behind the owner's
 * `venues.jupiterOrder` setting. This class finds the order, runs it through the guard (order-guard.ts) and says whether it beats the
 * pinned Metis route; the driver signs and submits. Anything this class cannot verify is not offered: the buy then goes through
 * Metis, and why is logged once.
 */

export const OrderTxPayload = z.object({
  requestId: z.string().min(1),
  intent: OrderIntent,
  /** Addresses the message loads from its lookup tables, resolved when the order was verified: signing checks the same bytes against the same list. */
  loaded: z.array(z.string()),
  opensAccounts: z.number().int().nonnegative(),
});
export type OrderTxPayload = z.infer<typeof OrderTxPayload>;

/** SwapQuote.payload when the order venue produced the quote: the order as Jupiter answered it, and what was verified of it. */
export const OrderQuotePayload = OrderTxPayload.extend({
  venue: z.literal("jupiter-order"),
  transaction: z.string().min(1),
});
export type OrderQuotePayload = z.infer<typeof OrderQuotePayload>;

export const isOrderPayload = (payload: unknown): payload is { venue: "jupiter-order" } =>
  typeof payload === "object" && payload !== null && (payload as { venue?: unknown }).venue === "jupiter-order";

/** A quote that is this much older is not built: the market maker's price is good for about a minute. */
const MAX_QUOTE_AGE_MS = 20_000;
const TABLE_TTL_MS = 5 * 60_000;
const LOG_REPEAT_MS = 10 * 60_000;
/**
 * Refusals remembered per pair (texts read live 2026-12-22), so that a venue that can't answer costs no request per buy.
 * `fixed`: a rule of the venue, the same at the next try. The others mean no fill now: after NO_FILL_LIMIT of them in a row (market
 * hours: at once) the venue is left out of comparisons, and is still asked where it is the only chance of a buy.
 */
const FIXED_REFUSAL = /only \S+ is available for swapping/i;
const SIZE_REFUSAL = /minimum size/i;
const CLOSED_REFUSAL = /market hours/i;
const FIXED_REFUSAL_MS = 6 * 3_600_000;
const NO_FILL_MS = 10 * 60_000;
const NO_FILL_LIMIT = 2;
interface Refusal {
  count: number;
  until: number;
  fixed: boolean;
  /** Only orders up to this size: a larger one may be filled. Null: any. */
  upTo: bigint | null;
}
const LOOKUP_TABLE_PROGRAM = "AddressLookupTab1e1111111111111111111111111";
/** The lookup-table account header: type, deactivation slot, last extended slot and index, authority (the addresses follow). */
const LOOKUP_TABLE_HEADER_BYTES = 56;
/** At signing the order only has to be alive; the 10 s margin demanded when it was verified is spent by then. */
export const SIGN_TIME_MIN_TTL_SEC = 2;

export interface OrderVenueDeps {
  jupiter: JupiterClient;
  settings: () => VenueSetting;
  /** The token program that owns a mint (wrapped SOL: SPL Token); null when the address is no mint. */
  tokenProgramOf: (mint: string) => Promise<string | null>;
  /** An account's owner and data; null when it does not exist. */
  readAccount: (address: string) => Promise<{ owner: string; data: Uint8Array } | null>;
  describeRoute: (assetIn: string, assetOut: string, labels: string[]) => string;
  log: VenueLog;
}

/** How the venue is named in a quote (`venue`, `venues`) and left out of one (`excludeVenues`). */
export const ORDER_VENUE = "jupiter-order";

export class OrderVenue {
  private readonly deps: OrderVenueDeps;
  private readonly tables = new Map<string, { at: number; addresses: readonly string[] }>();
  private readonly told = new Map<string, number>();
  /** By input and output mint. */
  private readonly refusals = new Map<string, Refusal>();

  constructor(deps: OrderVenueDeps) {
    this.deps = deps;
  }

  settings(): VenueSetting {
    return this.deps.settings();
  }

  /** Says why an order was not used, at most once per ten minutes for the same words (a strategy asks again every cycle). */
  private note(level: "info" | "warn", code: string, text: string): void {
    const key = `${code}:${text}`;
    const last = this.told.get(key);
    if (last !== undefined && Date.now() - last < LOG_REPEAT_MS) return;
    this.told.set(key, Date.now());
    this.deps.log(level, `venue.${code}`, text);
  }

  private refused(key: string, amount: bigint, onlyChance: boolean): boolean {
    const r = this.refusals.get(key);
    if (!r || r.until <= Date.now() || (r.upTo !== null && amount > r.upTo)) return false;
    return r.fixed || !onlyChance;
  }

  private remember(key: string, amount: bigint, why: string): void {
    const now = Date.now();
    if (FIXED_REFUSAL.test(why)) this.refusals.set(key, { count: 0, until: now + FIXED_REFUSAL_MS, fixed: true, upTo: null });
    else if (SIZE_REFUSAL.test(why)) this.refusals.set(key, { count: 0, until: now + FIXED_REFUSAL_MS, fixed: true, upTo: amount });
    else {
      const last = this.refusals.get(key);
      const count = (last && !last.fixed ? last.count : 0) + 1;
      const out = CLOSED_REFUSAL.test(why) || count >= NO_FILL_LIMIT;
      this.refusals.set(key, { count, until: out ? now + NO_FILL_MS : 0, fixed: false, upTo: amount });
    }
  }

  /**
   * An order for the request that passed the guard, as a quote; null (with the reason logged) when there is none. `onlyChance`: the
   * pinned route has no usable quote, so a venue that only failed to fill lately is asked all the same.
   */
  async quote(req: SwapQuoteRequest, opts: { onlyChance: boolean } = { onlyChance: true }): Promise<SwapQuote | null> {
    const inputMint = req.assetIn === NATIVE ? WSOL_MINT : req.assetIn;
    const outputMint = req.assetOut === NATIVE ? WSOL_MINT : req.assetOut;
    const pair = `${inputMint.slice(0, 4)}…→${outputMint.slice(0, 4)}…`;
    const skip = (code: string, why: string): null => {
      this.note("info", code, `Jupiter order not used for ${pair}: ${why}`);
      return null;
    };

    const key = `${inputMint}:${outputMint}`;
    if (this.refused(key, req.amountIn, opts.onlyChance)) return null;

    let order: JupiterOrder;
    try {
      order = await this.deps.jupiter.order({ inputMint, outputMint, amount: req.amountIn, taker: req.wallet, excludeRouters: EXCLUDED_ORDER_ROUTERS });
    } catch (err) {
      // A 400 is an answer about this swap; anything else (a rate limit, an outage) says nothing about it.
      if (err instanceof JupiterError && err.status === 400) this.remember(key, req.amountIn, err.message);
      return skip("order_unavailable", err instanceof JupiterError ? err.message : String(err));
    }
    if (!order.transaction || !order.requestId) {
      const why =
        order.errorMessage ?? order.error ?? (order.errorCode === undefined || order.errorCode === null ? "no transaction" : `error code ${order.errorCode}`);
      this.remember(key, req.amountIn, why);
      return skip("order_unbuildable", `${order.router} priced it but built no transaction (${why})`);
    }
    if (!VERIFIED_ORDER_ROUTERS.includes(order.router)) {
      this.remember(key, req.amountIn, "unverified router");
      return skip("router_unverified", `the router ${order.router} builds transactions this guard cannot verify`);
    }
    if (order.inputMint !== inputMint || order.outputMint !== outputMint || order.inAmount !== req.amountIn.toString() || order.taker !== req.wallet)
      return skip("order_mismatch", "Jupiter answered for a different swap than requested");

    this.refusals.delete(key);
    const [inputTokenProgram, outputTokenProgram] = await Promise.all([this.deps.tokenProgramOf(inputMint), this.deps.tokenProgramOf(outputMint)]);
    if (!inputTokenProgram || !outputTokenProgram) return skip("not_a_mint", "an asset is not an SPL token mint");

    const quotedOut = BigInt(order.outAmount);
    // The owner's slippage is the floor the order has to honour; an RFQ fill pays its quoted amount exactly, so it always does.
    const minOut = (quotedOut * BigInt(10_000 - req.slippageBps)) / 10_000n;
    const intent: OrderIntent = {
      wallet: req.wallet,
      inputMint,
      inputNative: req.assetIn === NATIVE,
      inputTokenProgram,
      outputMint,
      outputNative: req.assetOut === NATIVE,
      outputTokenProgram,
      amountIn: req.amountIn.toString(),
      minOut: minOut.toString(),
    };
    let verified: VerifiedOrder;
    let loaded: string[];
    try {
      const tx = decodeOrderTransaction(order.transaction);
      loaded = await this.resolve(tx);
      verified = await assertSafeOrderTransaction(tx, intent, { loaded, nowSec: Math.floor(Date.now() / 1000) });
    } catch (err) {
      if (err instanceof SwapGuardError) return skip(err.kind === "unsafe" ? "order_unsafe" : "order_unsupported", err.message);
      throw err;
    }
    if (verified.amountOut !== quotedOut) return skip("order_mismatch", `the transaction pays ${verified.amountOut} but the order says ${quotedOut}`);

    const impact = order.priceImpactPct === undefined || order.priceImpactPct === null ? NaN : Number(order.priceImpactPct);
    const payload: OrderQuotePayload = {
      venue: "jupiter-order",
      requestId: order.requestId,
      intent,
      loaded,
      opensAccounts: verified.opensAccounts,
      transaction: order.transaction,
    };
    return {
      dex: "jupiter",
      venue: ORDER_VENUE,
      venues: [ORDER_VENUE],
      assetIn: req.assetIn,
      assetOut: req.assetOut,
      amountIn: req.amountIn,
      expectedOut: quotedOut,
      minOut,
      priceImpactBps: Number.isFinite(impact) ? Math.round(Math.max(0, impact) * 10_000) : null,
      route: this.deps.describeRoute(req.assetIn, req.assetOut, [`${order.router} (Jupiter order)`]),
      liquidityUsd: null,
      gasEstimate: null,
      // The maker is the fee payer of every order that passes the guard (order-guard.ts): the wallet pays no signature and no priority fee.
      networkFee: 0n,
      payload,
      quotedAt: Date.now(),
    };
  }

  /** The transaction of an order quote, checked again against what the quote approved; throws rather than hand back anything else. */
  async build(quote: SwapQuote, wallet: string): Promise<{ txBase64: string; order: OrderTxPayload }> {
    const payload = OrderQuotePayload.parse(quote.payload);
    if (payload.intent.wallet !== wallet) throw new Error("The order was made for another wallet");
    if (Date.now() - quote.quotedAt > MAX_QUOTE_AGE_MS) throw new Error("The order is older than 20 seconds; quoting again");
    if (payload.intent.amountIn !== quote.amountIn.toString() || BigInt(payload.intent.minOut) !== quote.minOut)
      throw new Error("Quote payload does not match the quote it belongs to");
    // The assets too: the payload's mints are what the guard checks the transaction against, so they must be the quote's.
    const mintOf = (asset: string) => (asset === NATIVE ? WSOL_MINT : asset);
    const { intent: i } = payload;
    if (
      i.inputMint !== mintOf(quote.assetIn) ||
      i.outputMint !== mintOf(quote.assetOut) ||
      i.inputNative !== (quote.assetIn === NATIVE) ||
      i.outputNative !== (quote.assetOut === NATIVE)
    )
      throw new Error("Quote payload is for other assets than the quote it belongs to");
    try {
      await assertSafeOrderTransaction(decodeOrderTransaction(payload.transaction), payload.intent, {
        loaded: payload.loaded,
        nowSec: Math.floor(Date.now() / 1000),
      });
    } catch (err) {
      throw new Error(`Jupiter's order fails the safety check: ${err instanceof Error ? err.message : String(err)}`);
    }
    const { requestId, intent, loaded, opensAccounts } = payload;
    return { txBase64: payload.transaction, order: { requestId, intent, loaded, opensAccounts } };
  }

  /** The addresses a message loads through lookup tables, read from the chain (tables only ever grow, so what is read once stays true). */
  private async resolve(tx: Pick<Transaction, "messageBytes">): Promise<string[]> {
    const lookups = messageLookups(tx);
    const tables = new Map<string, readonly string[]>();
    for (const { lookupTableAddress } of lookups) {
      if (tables.has(lookupTableAddress)) continue;
      const cached = this.tables.get(lookupTableAddress);
      if (cached && Date.now() - cached.at < TABLE_TTL_MS) {
        tables.set(lookupTableAddress, cached.addresses);
        continue;
      }
      const account = await this.deps.readAccount(lookupTableAddress);
      if (!account || account.owner !== LOOKUP_TABLE_PROGRAM || account.data.length < LOOKUP_TABLE_HEADER_BYTES)
        throw new SwapGuardError(`The lookup table ${lookupTableAddress} cannot be read`, "unsupported");
      const decoder = getAddressDecoder();
      const addresses: string[] = [];
      for (let offset = LOOKUP_TABLE_HEADER_BYTES; offset + 32 <= account.data.length; offset += 32)
        addresses.push(String(decoder.decode(account.data, offset)));
      this.tables.set(lookupTableAddress, { at: Date.now(), addresses });
      tables.set(lookupTableAddress, addresses);
    }
    return loadedAddresses(lookups, tables);
  }
}
