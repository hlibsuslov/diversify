import {
  CHAIN_STABLES,
  CHAINS,
  DEFAULT_PLACEMENT_RULES,
  minBuyOf,
  NO_FILL_STATUSES,
  normalizeAsset,
  sizeFails,
  type ChainKey,
  type MinBuy,
  type Token,
  type Tradability,
  type TradabilityStatus,
} from "@diversify/shared";
import type { ChainRegistry } from "../chains/registry.ts";
import { QUOTE_ONLY_WALLET, type ChainDriver, type ReadOnlyQuote, type SwapQuote } from "../chains/types.ts";
import type { Store } from "../db/store.ts";
import type { TokenCatalog } from "../tokens/catalog.ts";
import { errorMessage } from "../chains/registry.ts";
import { classifyFailure } from "./failure.ts";

/**
 * Whether a token can be bought, and sold back, for given amounts, from executable quotes: stablecoin → token, then token →
 * stablecoin for exactly what the buy would get. Nothing is traded. TVL or a catalog liquidity figure is never taken for a route,
 * and a quote that fails for an outside reason is UNKNOWN or PROVIDER_UNAVAILABLE, never "no liquidity". Venues the engine only
 * reads (Jupiter's /swap/v2/order) are quoted alongside, so a better route that exists elsewhere is visible, not mistaken for executable.
 */

export const DEFAULT_SIZES_USD = [1, 10, 100];

export class NotInCatalogError extends Error {
  constructor(token: string) {
    super(`${token} is not in the catalog`);
    this.name = "NotInCatalogError";
  }
}

/**
 * Quotes share the venue's rate limit with real buys: an assessment waits while buys are due (pending and due now, being
 * quoted or simulated), up to two minutes per size, so analysis never starves execution.
 */
const YIELD_MAX_MS = 120_000;
const YIELD_STEP_MS = 3_000;
/** A buy due and untouched this long is held (the emergency stop, a transaction stuck on its wallet): it asks for no quotes. A new buy has no
 * time of a next try (0), so its wait counts from when it was last written. */
const HELD_BUY_MS = 10 * 60_000;
/** A real buy is due: pending and due now, or being quoted or simulated. */
export function buysDue(store: Store): boolean {
  const now = Date.now();
  return store
    .executionsByStatus(["pending", "quoted", "simulated"])
    .some((e) => e.status !== "pending" || (e.nextAttemptAt <= now && now - Math.max(e.nextAttemptAt, Date.parse(e.updatedAt)) < HELD_BUY_MS));
}
async function yieldToBuys(store: Store): Promise<void> {
  const until = Date.now() + YIELD_MAX_MS;
  while (Date.now() < until) {
    if (!buysDue(store)) return;
    await new Promise((resolve) => setTimeout(resolve, YIELD_STEP_MS));
  }
}
/** Above this price impact (1%) or round-trip cost (3%) a size is tradable with limits. */
const LIMITS_IMPACT_BPS = 100;
const LIMITS_ROUND_TRIP_PCT = 3;

/** A placeholder taker for quotes: quoters don't need a funded wallet, and none of ours is sent. */
function quoteWallet(chain: ChainKey): string {
  return CHAINS[chain].kind === "solana" ? QUOTE_ONLY_WALLET.solana : QUOTE_ONLY_WALLET.evm;
}

type Size = Tradability["sizes"][number];
type Venue = Size["buy"] & object;
/** A buy against the share price, and why there is none. */
interface Reference {
  deviationPct: number | null;
  note: string | null;
}

const MARKET_HOURS = /market hours|market is closed/i;
const hundredths = (n: number) => Math.round(n * 100) / 100;
const maxTradable = (sizes: Size[]): number | null => {
  const ok = sizes.filter((s) => s.status === "TRADABLE" || s.status === "TRADABLE_WITH_LIMITS");
  return ok.length ? Math.max(...ok.map((s) => s.usd)) : null;
};
/** Quotes exist, but a strategy with a premium limit won't buy without a current share price. */
function withReference(verdict: { status: TradabilityStatus; reason: string | null }, { note }: Reference): typeof verdict {
  if (note === null || (verdict.status !== "TRADABLE" && verdict.status !== "TRADABLE_WITH_LIMITS")) return verdict;
  return { status: /closed|session/i.test(note) ? "MARKET_CLOSED" : "REFERENCE_PRICE_UNAVAILABLE", reason: note };
}

const venueOf = (q: SwapQuote, executable: boolean): Venue => ({
  source: q.venue ?? (q.dex === "jupiter" ? "jupiter-metis" : q.dex),
  router: q.route,
  executable,
  amountOut: q.expectedOut.toString(),
  priceImpactBps: q.priceImpactBps,
  error: null,
});
const readOnlyVenue = (q: ReadOnlyQuote): Venue => ({
  source: q.source,
  router: q.router,
  executable: q.executable === true,
  amountOut: q.amountOut === null ? null : q.amountOut.toString(),
  priceImpactBps: q.priceImpactBps,
  error: q.error,
});

/** What a failed quote says about the market: no route, the venue is down, the market is closed, or unknown. */
function statusOfFailure(err: unknown, side: "buy" | "sell"): { status: TradabilityStatus; reason: string } {
  const message = errorMessage(err);
  if (MARKET_HOURS.test(message)) return { status: "MARKET_CLOSED", reason: message };
  const f = classifyFailure(err);
  if (f.class === "asset") return { status: side === "buy" ? "NO_BUY_ROUTE" : "NO_SELL_ROUTE", reason: message };
  if (f.class === "infrastructure") return { status: "PROVIDER_UNAVAILABLE", reason: message };
  return { status: "UNKNOWN", reason: message };
}

/**
 * The smallest order of the token's order venue (Ondo on Solana), while the owner has that venue on: then its price without a wallet
 * counts as a measurement from the minimum up, where it equals the price an order with a wallet gets (ADR 0012). Null: it doesn't.
 */
export function orderMinimum(store: Store, t: Pick<Token, "chain" | "stock"> | null | undefined): MinBuy | null {
  const min = t ? minBuyOf(t) : null;
  return min && store.getSettings().venues.jupiterOrder.enabled ? min : null;
}

/** What a buy, and the way back, say about one size. */
function judge(i: {
  impactBps: number | null;
  roundTripPct: number | null;
  sellFailure: { status: TradabilityStatus; reason: string } | null;
  maxImpactBps: number;
}): { status: TradabilityStatus; reason: string | null } {
  const { impactBps: impact, roundTripPct: roundTrip, sellFailure, maxImpactBps: maxImpact } = i;
  if (sellFailure && sellFailure.status !== "PROVIDER_UNAVAILABLE")
    return {
      status: sellFailure.status === "MARKET_CLOSED" ? "MARKET_CLOSED" : "NO_SELL_ROUTE",
      reason: `buying works, selling back doesn't: ${sellFailure.reason}`,
    };
  if (impact !== null && impact > maxImpact)
    return { status: "EXCESSIVE_PRICE_IMPACT", reason: `price impact ${(impact / 100).toFixed(2)}% is over ${(maxImpact / 100).toFixed(2)}%` };
  // The venue's own impact figure can't be trusted alone: live, HPEx quoted 0.02% impact for $10, and selling what it
  // bought back returned under 1% of the input. What comes back out is the measure.
  if (roundTrip !== null && roundTrip > (2 * maxImpact) / 100)
    return {
      status: "EXCESSIVE_PRICE_IMPACT",
      reason: `selling it straight back returns ${(100 - roundTrip).toFixed(1)}% of the input (quoted impact ${impact === null ? "n/a" : `${(impact / 100).toFixed(2)}%`})`,
    };
  if ((impact ?? 0) > LIMITS_IMPACT_BPS || (roundTrip ?? 0) > LIMITS_ROUND_TRIP_PCT || sellFailure)
    return { status: "TRADABLE_WITH_LIMITS", reason: sellFailure ? `the way out couldn't be quoted: ${sellFailure.reason}` : null };
  return { status: "TRADABLE", reason: null };
}

/**
 * The size as the order venue prices it, where the pool route has none or costs more than a placement accepts. The pool route's own
 * answer stays among the alternatives (`withoutOrders`). Anything the venue doesn't answer well leaves the size as it was.
 */
async function byOrderVenue(
  driver: ChainDriver,
  size: Size,
  i: { min: MinBuy; quoteAsset: string; token: string; maxImpactBps: number; toReference: (out: bigint) => Promise<Reference> },
): Promise<Size> {
  if (size.usd < i.min.usd || !sizeFails(size, DEFAULT_PLACEMENT_RULES.maxOneWayCostPct)) return size;
  const buy = size.alternatives.find((a) => a.source === i.min.venue);
  if (!buy) return size;
  if (buy.amountOut === null)
    return size.status === "NO_BUY_ROUTE" && buy.error !== null && MARKET_HOURS.test(buy.error)
      ? { ...size, status: "MARKET_CLOSED", reason: buy.error }
      : size;
  const out = BigInt(buy.amountOut);
  if (!buy.executable || out <= 0n) return size;
  const back = await driver.readOnlyQuotes!({ assetIn: i.token, assetOut: i.quoteAsset, amountIn: out })
    .then((qs) => qs.find((q) => q.source === i.min.venue))
    .catch(() => undefined);
  const sell = back && back.amountOut !== null && back.executable === true ? readOnlyVenue(back) : null;
  const why = back?.error ?? "the order venue has no verified way back";
  const down = back === undefined || back.unavailable === true;
  const sellFailure = sell
    ? null
    : { status: down ? ("PROVIDER_UNAVAILABLE" as const) : MARKET_HOURS.test(why) ? ("MARKET_CLOSED" as const) : ("NO_SELL_ROUTE" as const), reason: why };
  const roundTrip = sell ? (1 - Number(sell.amountOut) / Number(size.amountIn)) * 100 : null;
  const reference = await i.toReference(out);
  const pool: Venue = size.buy ?? { source: "jupiter-metis", router: null, executable: true, amountOut: null, priceImpactBps: null, error: size.reason };
  const ordered: Size = {
    ...size,
    buy,
    sell,
    alternatives: [...size.alternatives.filter((a) => a !== buy), pool],
    roundTripCostPct: roundTrip === null ? null : hundredths(roundTrip),
    referenceDeviationPct: reference.deviationPct,
    paths: [],
    ...withReference(judge({ impactBps: buy.priceImpactBps, roundTripPct: roundTrip, sellFailure, maxImpactBps: i.maxImpactBps }), reference),
  };
  // It replaces a pool route that costs too much only where it doesn't itself.
  return size.buy && sizeFails(ordered, DEFAULT_PLACEMENT_RULES.maxOneWayCostPct) ? size : ordered;
}

/** The measurement without what only the order venue filled, for when the owner has turned it off since. */
function withoutOrders(t: Tradability): Tradability {
  const sizes = t.sizes.map((s): Size => {
    const pool = s.buy?.source === "jupiter-order" ? s.alternatives.find((a) => a.source !== "jupiter-order") : undefined;
    if (!pool) return s;
    const found = pool.amountOut !== null;
    return {
      ...s,
      buy: found ? pool : null,
      sell: null,
      roundTripCostPct: null,
      referenceDeviationPct: null,
      status: found ? "EXCESSIVE_PRICE_IMPACT" : "NO_BUY_ROUTE",
      reason: found ? "the pool route costs too much, and the order venue is off" : (pool.error ?? "no pool route, and the order venue is off"),
    };
  });
  return { ...t, sizes, maxTradableUsd: maxTradable(sizes), status: sizes[0]?.status ?? "UNKNOWN" };
}

/**
 * How a pot in each other stablecoin of the chain reaches a stock at one size: a quote straight to it and, where the chain has a hub for
 * stocks (Solana: USDC), one through the hub (stablecoin → hub → stock). Each is weighed against the buy from the quote asset
 * (`reference`, what the assessment's status is decided on); the larger output of a stablecoin's two is its best. Stablecoins are taken
 * at $1 each, which is what the engine prices them at.
 */
export async function stockPaths(
  driver: ChainDriver,
  deps: { store: Store; catalog: TokenCatalog },
  chain: ChainKey,
  quoteAsset: string,
  token: string,
  usd: number,
  reference: bigint,
  wallet: string,
): Promise<NonNullable<Size["paths"]>> {
  const out: NonNullable<Size["paths"]> = [];
  const costPct = (amount: bigint | null) => (amount === null || reference <= 0n ? null : Math.round((1 - Number(amount) / Number(reference)) * 10_000) / 100);
  for (const stable of CHAIN_STABLES[chain]) {
    const from = normalizeAsset(chain, stable.address);
    if (from === quoteAsset) continue;
    const decimals = await deps.catalog.decimals(chain, from).catch(() => null);
    if (decimals === null) continue;
    const amountIn = BigInt(Math.floor(usd * 10 ** decimals));
    const mine: NonNullable<Size["paths"]> = [];
    try {
      const direct = await driver.quote({ assetIn: from, assetOut: token, amountIn, slippageBps: 100, wallet });
      mine.push({
        from,
        fromSymbol: stable.symbol,
        route: "direct",
        hub: null,
        amountOut: direct.expectedOut.toString(),
        costPct: costPct(direct.expectedOut),
        best: false,
        error: null,
      });
    } catch (err) {
      mine.push({
        from,
        fromSymbol: stable.symbol,
        route: "direct",
        hub: null,
        amountOut: null,
        costPct: null,
        best: false,
        error: errorMessage(err).slice(0, 200),
      });
    }
    const hub = driver.stockHub?.(from) ?? null;
    if (hub && hub.asset !== token) {
      try {
        await yieldToBuys(deps.store);
        const toHub = await driver.quote({ assetIn: from, assetOut: hub.asset, amountIn, slippageBps: 100, wallet });
        const viaHub = await driver.quote({ assetIn: hub.asset, assetOut: token, amountIn: toHub.expectedOut, slippageBps: 100, wallet });
        mine.push({
          from,
          fromSymbol: stable.symbol,
          route: "via_hub",
          hub: hub.asset,
          amountOut: viaHub.expectedOut.toString(),
          costPct: costPct(viaHub.expectedOut),
          best: false,
          error: null,
        });
      } catch (err) {
        mine.push({
          from,
          fromSymbol: stable.symbol,
          route: "via_hub",
          hub: hub.asset,
          amountOut: null,
          costPct: null,
          best: false,
          error: errorMessage(err).slice(0, 200),
        });
      }
    }
    const quoted = mine.filter((p) => p.amountOut !== null);
    const best = quoted.reduce<(typeof mine)[number] | null>((b, p) => (b === null || BigInt(p.amountOut!) > BigInt(b.amountOut!) ? p : b), null);
    if (best) best.best = true;
    out.push(...mine);
  }
  return out;
}

export async function assessTradability(
  deps: { store: Store; chains: ChainRegistry; catalog: TokenCatalog },
  i: {
    chain: ChainKey;
    token: string;
    sizesUsd?: number[];
    maxImpactBps?: number;
    /** Stop at the first size that doesn't fill: larger ones don't either (the liquidity measurer's ladder, ADR 0007). */
    stopAfterNoFill?: boolean;
  },
): Promise<Tradability> {
  const driver = deps.chains.get(i.chain);
  const token = normalizeAsset(i.chain, i.token);
  const stable = CHAIN_STABLES[i.chain][0];
  if (!stable) throw new Error(`No stablecoin to quote against on ${CHAINS[i.chain].name}`);
  const quoteAsset = normalizeAsset(i.chain, stable.address);
  // Only tokens already in the catalog: an assessment adds nothing to it (importing a token is an admin action), so what a
  // read-only key can make the engine store stays bounded by the catalog.
  const meta = deps.store.getToken(i.chain, token);
  if (!meta && !CHAIN_STABLES[i.chain].some((s) => normalizeAsset(i.chain, s.address) === token)) {
    throw new NotInCatalogError(token);
  }
  const stableDecimals = await deps.catalog.decimals(i.chain, quoteAsset);
  const maxImpact = i.maxImpactBps ?? 300;
  const wallet = quoteWallet(i.chain);
  const sizes: Size[] = [];
  const min = orderMinimum(deps.store, meta);
  const toReference = async (out: bigint, usd: number): Promise<Reference> => {
    if (meta?.assetClass !== "stock") return { deviationPct: null, note: null };
    const ref = await deps.catalog.stockReference(i.chain, token).catch(() => null);
    if (!ref) return { deviationPct: null, note: deps.catalog.referenceFailure(i.chain, token)?.reason ?? "no current reference share price" };
    const shares = (Number(out) / 10 ** meta.decimals) * ref.unitsPerToken;
    return { deviationPct: shares > 0 ? hundredths((usd / shares / ref.priceUsd - 1) * 100) : null, note: null };
  };
  const add = async (size: Size) => {
    const reference = (out: bigint) => toReference(out, size.usd);
    sizes.push(min ? await byOrderVenue(driver, size, { min, quoteAsset, token, maxImpactBps: maxImpact, toReference: reference }) : size);
  };

  for (const usd of [...(i.sizesUsd ?? DEFAULT_SIZES_USD)].sort((a, b) => a - b)) {
    // A larger size than one that didn't fill isn't quoted: it costs requests and can only fail too.
    if (i.stopAfterNoFill && sizes.some((s) => NO_FILL_STATUSES.has(s.status))) break;
    const amountIn = BigInt(Math.floor(usd * 10 ** stableDecimals));
    const base = {
      usd,
      amountIn: amountIn.toString(),
      buy: null,
      sell: null,
      alternatives: [],
      roundTripCostPct: null,
      referenceDeviationPct: null,
      paths: [] as NonNullable<Size["paths"]>,
    };
    if (amountIn <= 0n) {
      sizes.push({ ...base, status: "UNKNOWN", reason: "below the stablecoin's smallest unit" });
      continue;
    }
    if (meta?.stock?.halted) {
      sizes.push({ ...base, status: "HALTED", reason: "the issuer halted trading" });
      continue;
    }
    await yieldToBuys(deps.store);
    // Optional and read-only: a venue that fails here costs its own line, never the assessment.
    const unreachable: string[] = [];
    const alternatives = driver.readOnlyQuotes
      ? await driver
          .readOnlyQuotes({ assetIn: quoteAsset, assetOut: token, amountIn })
          .then((qs) => {
            unreachable.push(...qs.filter((q) => q.unavailable).map((q) => q.source));
            return qs.map(readOnlyVenue);
          })
          .catch((err: unknown) => [
            { source: "read-only", router: null, executable: false, amountOut: null, priceImpactBps: null, error: errorMessage(err).slice(0, 200) },
          ])
      : [];
    let buy: SwapQuote;
    try {
      buy = await driver.quote({ assetIn: quoteAsset, assetOut: token, amountIn, slippageBps: 100, wallet });
    } catch (err) {
      const f = statusOfFailure(err, "buy");
      const better = alternatives.find((a) => a.amountOut !== null);
      // The pinned route has none, and a venue that might have one could not be reached: nothing is known about this size, which is not "no route".
      if (f.status === "NO_BUY_ROUTE" && !better && unreachable.length > 0) {
        sizes.push({ ...base, alternatives, status: "PROVIDER_UNAVAILABLE", reason: `${f.reason}; ${unreachable.join(", ")} could not be reached` });
        continue;
      }
      await add({
        ...base,
        alternatives,
        status: f.status,
        reason: better
          ? `${f.reason}; ${better.source} quotes it (${better.executable ? "executable with the venue on, when the wallet is funded" : "not executable here"})`
          : f.reason,
      });
      continue;
    }
    if (buy.expectedOut <= 0n) {
      await add({ ...base, alternatives, buy: venueOf(buy, true), status: "INSUFFICIENT_LIQUIDITY", reason: "the route returns nothing for this amount" });
      continue;
    }
    let sell: SwapQuote | null = null;
    let sellFailure: { status: TradabilityStatus; reason: string } | null = null;
    try {
      sell = await driver.quote({ assetIn: token, assetOut: quoteAsset, amountIn: buy.expectedOut, slippageBps: 100, wallet });
    } catch (err) {
      sellFailure = statusOfFailure(err, "sell");
    }
    const roundTrip = sell ? (1 - Number(sell.expectedOut) / Number(amountIn)) * 100 : null;
    const reference = await toReference(buy.expectedOut, usd);
    const verdict = withReference(judge({ impactBps: buy.priceImpactBps, roundTripPct: roundTrip, sellFailure, maxImpactBps: maxImpact }), reference);
    // A stock bought from the chain's other stablecoins: straight, or through the hub (engine/conversion.ts), as the engine would choose.
    const paths = meta?.assetClass === "stock" ? await stockPaths(driver, deps, i.chain, quoteAsset, token, usd, buy.expectedOut, wallet) : [];
    await add({
      ...base,
      paths,
      buy: venueOf(buy, true),
      sell: sell ? venueOf(sell, true) : null,
      alternatives,
      roundTripCostPct: roundTrip === null ? null : hundredths(roundTrip),
      referenceDeviationPct: reference.deviationPct,
      ...verdict,
    });
  }
  const result: Tradability = {
    chain: i.chain,
    token,
    symbol: meta?.symbol ?? null,
    quoteAsset,
    checkedAt: new Date().toISOString(),
    sizes,
    maxTradableUsd: maxTradable(sizes),
    status: sizes[0]?.status ?? "UNKNOWN",
  };
  deps.store.setKv(`tradability:${i.chain}:${token}`, result);
  return result;
}

/** The last assessment of a token, if any (check checkedAt: quotes age fast). */
export function lastTradability(store: Store, chain: ChainKey, token: string): Tradability | null {
  const t = store.getKv<Tradability>(`tradability:${chain}:${normalizeAsset(chain, token)}`);
  const ordered = t?.sizes.some((s) => s.buy?.source === "jupiter-order") ?? false;
  return t && ordered && !store.getSettings().venues.jupiterOrder.enabled ? withoutOrders(t) : t;
}
