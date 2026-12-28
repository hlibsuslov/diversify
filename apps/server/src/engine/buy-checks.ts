import { buysWithoutReference, NATIVE, toFloat, type ChainKey, type LimitHit, type Token } from "@diversify/shared";
import { ORDER_VENUE } from "../chains/solana/order-venue.ts";
import type { ChainDriver, FeeLevel, SwapQuote } from "../chains/types.ts";
import type { AssetHoldDetail, SeenFee, StrategyRow } from "../db/store.ts";
import { mintSaysHalt, type TokenCatalog } from "../tokens/catalog.ts";
import type { FailureClass } from "./failure.ts";
import { buyFee, usdText } from "./fees.ts";
import type { PricingCheck } from "../tokens/pricing-check.ts";
import type { PriceService } from "./prices.ts";

/**
 * The checks a buy has to pass once it is quoted, in one place: the executor applies them before anything is built or signed,
 * and the preview (and a one-time run's plan) runs the same functions on the same quote, so what a preview calls buyable is what
 * the executor lets through. Each returns a verdict; what to do with a refusal (give the money back, set the token aside) is the
 * caller's.
 */

/** What waits after a buy went back to the pot: its token (the rest of the basket goes on), or the whole strategy. */
export type Hold =
  | { scope: "asset"; code: string; class: FailureClass; untilMs?: number; detail?: AssetHoldDetail }
  /** `wide`: the strategy as a whole (its daily cap), not only the chain of the buy; a strategy on one chain has no difference. */
  | { scope: "strategy"; cooldownMs: number; wide?: true }
  /** Nothing new waits: the token was already set aside when the buy came due. */
  | { scope: "none" };

/** The reference share price a stock buy was checked against: kept with the buy. */
export interface ReferenceRecord {
  priceUsd: number;
  unitsPerToken: number;
  premiumPct: number;
  source: string | null;
  quoteTime: number | null;
  fetchedAt: number | null;
  confirmedBy: string[];
}

export type Verdict =
  | { ok: true; reference?: ReferenceRecord }
  | {
      ok: false;
      /** Stable code (price_impact, premium, no_reference_price, …): the asset-health reason when the hold is the token. */
      code: string;
      /** Why, as the deferral says it ("Deferred: <reason>; returned to the pot"). */
      reason: string;
      /** The text a refused buy that gives nothing back (a manual buy) ends with. */
      message: string;
      hold: Hold;
      reference?: ReferenceRecord;
      /** A stock buy's pricing check that said no (market_session, reference_price, premium, …); absent for the other checks. */
      check?: PricingCheck;
      /** The strategy's limit it ran into, in numbers; absent when it was none of them. */
      limitHit?: LimitHit;
      /** Unix ms: when the refusal is worth looking at again, where it is known (the next session, the end of a corporate action). */
      nextCheckAt?: number;
    };

/** A buy this far under the share price is no bargain but a sign that one token is fewer shares than its multiplier says. */
const UNBELIEVABLE_DISCOUNT_PCT = -10;

/** A stock buy's price per share against the reference, in percent. */
const premiumOf = (usdIn: number, tokens: number, ref: { priceUsd: number; unitsPerToken: number }): number =>
  (usdIn / (tokens * ref.unitsPerToken) / ref.priceUsd - 1) * 100;

/** Waits as a corporate action, the one refusal for a missing reference that ANY_TIME_DEX doesn't buy through. */
function wrongShareCount(ticker: string, premiumPct: number, unitsPerToken: number): Verdict {
  const reason = `${ticker}: the buy looks ${(-premiumPct).toFixed(1)}% under the share price at ${unitsPerToken} shares per token, so a corporate action may have changed that count; buys wait`;
  return refuse("corporate_action", reason, { scope: "asset", code: "corporate_action", class: "market" }, reason, undefined, { check: "corporate_action" });
}

/** EVM venues whose routes and figures come from their own API (chains/evm/uniswap-venue.ts, kyber-venue.ts), not from the pools we read. */
const OFF_CHAIN_EVM_VENUES: ReadonlySet<string> = new Set(["uniswap-api", "kyberswap"]);

/** Every venue whose word for its price is all there is: those, and Jupiter's market makers. A price of ours has to stand beside it. */
export const UNANCHORED_VENUES: ReadonlySet<string> = new Set([...OFF_CHAIN_EVM_VENUES, ORDER_VENUE]);

/**
 * How far below a price of ours a fair on-chain fill may be, beyond the route's fee and impact: $100 buys of 19 tokens on Ethereum and BSC
 * against DexScreener, four times in 15 minutes (docs/research/2026-12-21-execution.md, 2026-12-21): at most 89 bps with a fresh price; with
 * one up to 15 minutes old, 75 of 76 were within 100.
 */
const PRICE_TOLERANCE_BPS = 100;

const round2 = (v: number) => Math.round(v * 100) / 100;
/** A refusal by one of the strategy's limits, said in numbers too: on the verdict and on the token's hold. */
function overLimit(v: Verdict, limitHit: LimitHit): Verdict {
  if (v.ok) return v;
  return { ...v, limitHit, hold: v.hold.scope === "asset" ? { ...v.hold, detail: { ...v.hold.detail, limitHit } } : v.hold };
}

const refuse = (
  code: string,
  reason: string,
  hold: Hold,
  message = reason,
  reference?: ReferenceRecord,
  why?: { check: PricingCheck; nextCheckAt?: number | undefined },
): Verdict => ({
  ok: false,
  code,
  reason,
  message,
  hold,
  ...(reference ? { reference } : {}),
  ...(why ? { check: why.check, ...(why.nextCheckAt !== undefined ? { nextCheckAt: why.nextCheckAt } : {}) } : {}),
});

/**
 * A buy refused because the aggregator pays less than our own prices say may only be too small: a route's fixed costs (an account,
 * a hop's minimum fee) weigh more on a tiny buy. When the shortfall is a few cents on a small buy, about the buy at which that cost
 * stays within the limit; null when it doesn't look like a fixed cost (a large buy, a large shortfall: the price itself is off).
 * An estimate for the owner, kept on the token's hold: a price that was off for a moment reads the same, so the buy is asked again
 * when the hold is over, whatever its size (docs/research/2026-12-24-scenarios.md, finding 3).
 */
export function smallBuyMinimum(inUsd: number, outUsd: number, maxImpactBps: number): number | null {
  const shortfall = inUsd - outUsd;
  if (!(shortfall > 0) || inUsd > 25 || shortfall > 1) return null;
  return Math.ceil((shortfall / (maxImpactBps / 10_000)) * 100) / 100;
}

export interface QuoteCheckInput {
  chain: ChainKey;
  quote: SwapQuote;
  /** USD value of the input; null without a price (the premium check then can't run, like before). */
  usdIn: number | null;
  /** The token bought, with its stock info and market data; null for the chain's coin. */
  token: Token | null;
  strategy: StrategyRow | null;
  maxImpactBps: number;
  /** The strategy's minimum pool liquidity; null for none (and for gas top-ups). */
  minLiquidityUsd: number | null;
  /**
   * A stock buy's premium limit for a buy that has no strategy (a conversion the owner confirmed): replaces the strategy's own
   * stockRules value; without a strategy and without this, the premium isn't checked, as for a manual buy.
   */
  maxPremiumPct?: number | null;
  /** Quoted with venues left out: held to the impact limit alone, since a refusal only means every venue is asked again. */
  venuesExcluded?: boolean;
}

/** A buy on a venue's word alone, refused: whatever it pays, nothing of ours says that it is fair. */
function unpriced(venue: string | undefined, what: "what it pays with" | "what it buys", untilMs?: number): Verdict {
  const reason = `${venue}'s quote can't be checked: no price of ours for ${what}`;
  return refuse("independent_price", reason, {
    scope: "asset",
    code: "independent_price",
    class: "market",
    ...(untilMs !== undefined ? { untilMs } : {}),
  });
}

/** The longest an unpriced token waits before it is looked at again (asset-health.ts, independent_price). */
const UNPRICED_WAIT_MAX_MS = 2 * 60 * 60_000;

/**
 * The last check of a market maker's order (Solana, JupiterZ), which no pool stands behind: what it pays is held to a price of ours that is
 * current, the token's on the DEXes or else the share's, by the impact limit; with neither it is refused, as the EVM venues' quotes are. An
 * old DEX price has kept it back by then if it could, and vouches for nothing. ANY_TIME_DEX goes on without a share price because a DEX price
 * is one too: here there is no DEX. The last close counts only where the owner set a limit over it, which was checked by then.
 */
async function makerAnchored(deps: { prices: PriceService; catalog: TokenCatalog }, i: QuoteCheckInput, passed: Verdict): Promise<Verdict> {
  const { quote, strategy, token } = i;
  if (quote.venue !== ORDER_VENUE || (passed.ok && passed.reference)) return passed;
  const now = (asset: string, amount: bigint) => deps.prices.limitValueUsd(i.chain, asset, amount).catch(() => null);
  const inUsd = await now(quote.assetIn, quote.amountIn);
  if (inUsd === null || inUsd <= 0) return unpriced(quote.venue, "what it pays with");
  const held = (outUsd: number) => (outUsd >= inUsd * (1 - i.maxImpactBps / 10_000) ? passed : underOwnPrice(inUsd, outUsd, i.maxImpactBps));
  const dexUsd = await now(quote.assetOut, quote.expectedOut);
  if (dexUsd !== null) return held(dexUsd);
  if (token?.assetClass !== "stock") return unpriced(quote.venue, "what it buys");
  const shareAt = (opts: Parameters<TokenCatalog["stockReference"]>[2]) => deps.catalog.stockReference(i.chain, token.address, opts).catch(() => null);
  const share = await shareAt(strategy ? { policy: strategy.pricingPolicy } : {});
  if (share !== null) return held(toFloat(quote.expectedOut, token.decimals) * share.unitsPerToken * share.priceUsd);
  // Looked at again when the session opens, if that is sooner than its own wait could be.
  const opensAt = deps.catalog.referenceFailure(i.chain, token.address)?.untilMs;
  const soon = opensAt !== undefined && opensAt > Date.now() && opensAt - Date.now() < UNPRICED_WAIT_MAX_MS ? opensAt : undefined;
  const closeLimit = strategy && buysWithoutReference(strategy.pricingPolicy) ? (strategy.stockRules.maxLastClosePremiumPct ?? null) : null;
  const closeChecked = closeLimit !== null && i.usdIn !== null && (await shareAt({ allowLastClose: true, policy: "TWENTY_FOUR_SEVEN_VERIFIED" })) !== null;
  return closeChecked ? passed : unpriced(quote.venue, "what it buys", soon);
}

/** The quote pays less than our own prices say, by more than is allowed. */
function underOwnPrice(inUsd: number, outUsd: number, allowedBps: number): Verdict {
  const minUsd = smallBuyMinimum(inUsd, outUsd, allowedBps);
  const reason =
    `Quote pays $${outUsd.toFixed(2)} for $${inUsd.toFixed(2)}, more than ${(allowedBps / 100).toFixed(2)}% below our own prices` +
    (minUsd !== null ? `; on a buy this small that is the route's fixed cost: about $${minUsd.toFixed(2)} or more per buy would pass` : "");
  return overLimit(
    refuse("independent_price", reason, {
      scope: "asset",
      code: "independent_price",
      class: "market",
      ...(minUsd !== null ? { detail: { minUsd } } : {}),
    }),
    { kind: "own_price", measured: round2((1 - outUsd / inUsd) * 100), limit: allowedBps / 100, unit: "pct" },
  );
}

/**
 * The checks on a quote, in the executor's order: an output at all, the aggregator's quote against our own prices, the
 * price impact, a tokenized stock's rules (halt, a current reference price for the closed-market policy, the premium), the
 * pool's liquidity, and an on-chain quote against our own prices. A missing price never passes as a fine one: where a check needs data it doesn't have, it says so.
 */
/** Why a share can't be bought now. A halt the mint itself carries is read here, before anything is signed; any other is the issuer's list's, as stored. */
async function haltedNow(catalog: TokenCatalog, token: Token): Promise<string | null> {
  const stock = token.stock;
  if (!stock) return null;
  const halted = stock.halted || (mintSaysHalt(token.chain, stock.provider) && (await catalog.issuerHalt(token)));
  return halted ? `${stock.ticker}: the issuer halted trading` : null;
}

export async function checkQuote(deps: { prices: PriceService; catalog: TokenCatalog }, i: QuoteCheckInput): Promise<Verdict> {
  const { quote } = i;
  if (quote.expectedOut <= 0n) {
    return refuse(
      "no_route",
      "no route: the DEX returned zero output",
      { scope: "asset", code: "no_route", class: "asset" },
      "No route: the DEX returned zero output",
    );
  }

  // Every quote is held to our own prices where there are any. An aggregator's is an answer from outside: a spoofed or faulty one can
  // report a tiny output with a matching minimum, so it is checked first, against the impact limit.
  // An EVM venue (Uniswap Trading API, KyberSwap) reports its own output and USD figures too, and when the pinned route has no quote
  // nothing on-chain anchors its minimum: without a price of ours to hold it against, it is refused.
  const offChainVenue = quote.venue !== undefined && OFF_CHAIN_EVM_VENUES.has(quote.venue);
  const aggregator = quote.dex === "jupiter" || offChainVenue;
  // Nothing else vouches for a Jupiter quote, so an old price of ours still holds it: that can only keep a buy back.
  const ourUsd = async (asset: string, amount: bigint): Promise<number | null> =>
    (await deps.prices.limitValueUsd(i.chain, asset, amount).catch(() => null)) ??
    (quote.dex === "jupiter" ? await deps.prices.lastValueUsd(i.chain, asset, amount).catch(() => null) : null);
  const ownPrice = async (allowedBps: number): Promise<Verdict | null> => {
    const [inUsd, outUsd] = await Promise.all([ourUsd(quote.assetIn, quote.amountIn), ourUsd(quote.assetOut, quote.expectedOut)]);
    // Our sources contradict each other: whatever the quote pays, nothing says that it is fair.
    const unclear = [quote.assetOut, quote.assetIn].find((a) => deps.prices.inConflict(i.chain, a));
    if (unclear !== undefined) {
      const reason = `the price of ${unclear === quote.assetOut ? "what it buys" : "what it pays with"} can't be told: its pools and independent sources contradict each other`;
      return refuse("independent_price", reason, { scope: "asset", code: "independent_price", class: "market" });
    }
    if (offChainVenue && (inUsd === null || outUsd === null || inUsd <= 0))
      return unpriced(quote.venue, inUsd === null || inUsd <= 0 ? "what it pays with" : "what it buys");
    if (inUsd === null || outUsd === null || inUsd <= 0 || outUsd >= inUsd * (1 - allowedBps / 10_000)) return null;
    return underOwnPrice(inUsd, outUsd, allowedBps);
  };
  if (aggregator) {
    const refused = await ownPrice(i.maxImpactBps);
    if (refused) return refused;
  }

  if (quote.priceImpactBps !== null && quote.priceImpactBps > i.maxImpactBps) {
    const reason = `Price impact ${(quote.priceImpactBps / 100).toFixed(2)}% exceeds the ${(i.maxImpactBps / 100).toFixed(2)}% limit`;
    return overLimit(refuse("price_impact", reason, { scope: "asset", code: "price_impact", class: "market" }), {
      kind: "price_impact",
      measured: quote.priceImpactBps / 100,
      limit: i.maxImpactBps / 100,
      unit: "pct",
    });
  }

  let reference: ReferenceRecord | undefined;
  if (i.token?.assetClass === "stock") {
    const stock = i.token.stock;
    const reason = await haltedNow(deps.catalog, i.token);
    if (reason) {
      return refuse("halted", reason, { scope: "asset", code: "halted", class: "market" }, reason, undefined, { check: "issuer_halt" });
    }
    const strategy = i.strategy;
    // A conversion carries the premium its owner confirmed; a strategy's buy, the strategy's own limit.
    const maxPremium = i.maxPremiumPct !== undefined ? i.maxPremiumPct : (strategy?.stockRules?.maxPremiumPct ?? null);
    // ANY_TIME_DEX's optional guard for the hours without a share price: the DEX price against the share's last close.
    const maxOverClose = strategy && buysWithoutReference(strategy.pricingPolicy) ? (strategy.stockRules.maxLastClosePremiumPct ?? null) : null;
    if (stock && (maxPremium !== null || maxOverClose !== null) && i.usdIn !== null) {
      // The strategy's pricing policy (shared/pricing-policy.ts) decides what counts as a current reference and when; outside the
      // sessions it buys in, the reference service says so (session_closed, with the next session). The legacy "last_close"
      // fallback is read from the old rule and only with an any-time policy; no policy offers it any more. Without a strategy (a
      // conversion) the reference must simply be current.
      const allowLastClose = strategy?.stockRules.closedMarket === "last_close" && strategy.pricingPolicy === "TWENTY_FOUR_SEVEN_VERIFIED";
      const ref = await deps.catalog
        .stockReference(i.chain, i.token.address, {
          allowLastClose,
          ...(strategy ? { policy: strategy.pricingPolicy } : {}),
          ...(maxPremium !== null ? { maxSpreadPct: maxPremium } : {}),
        })
        .catch(() => null);
      // ANY_TIME_DEX: no current share price (night, weekends) is no reason to wait; the buy goes at the DEX price. Two sources
      // that disagree or a pending corporate action still stop it: those say a price is wrong, not that there is none.
      const why = ref === null ? deps.catalog.referenceFailure(i.chain, i.token.address) : null;
      const dexPrice =
        ref === null && !!strategy && buysWithoutReference(strategy.pricingPolicy) && why?.code !== "diverged" && why?.code !== "corporate_action";
      if (ref === null && !dexPrice) {
        // Why there is none decides how long the token waits: the session's open, or the usual growing wait.
        const reason =
          why && why.code !== "no_reference_price" ? `${stock.ticker}: ${why.reason}` : `${stock.ticker}: no reference share price to check the premium`;
        const code =
          why?.code === "session_closed"
            ? "session_closed"
            : why?.code === "diverged"
              ? "reference_diverged"
              : why?.code === "corporate_action"
                ? "corporate_action"
                : "no_reference_price";
        return refuse(
          code,
          reason,
          { scope: "asset", code, class: "market", ...(why?.untilMs !== undefined ? { untilMs: why.untilMs } : {}) },
          reason,
          undefined,
          { check: why?.check ?? "reference_price", nextCheckAt: why?.untilMs },
        );
      }
      if (ref === null && dexPrice && maxOverClose !== null) {
        // The last close of the share (at most four days old), read the way the older last-close rule did; none known: the buy goes
        // on, guarded as ANY_TIME_DEX always is (the guard can only hold back, never vouch).
        const close = await deps.catalog
          .stockReference(i.chain, i.token.address, { allowLastClose: true, policy: "TWENTY_FOUR_SEVEN_VERIFIED" })
          .catch(() => null);
        const unsure = close === null ? deps.catalog.referenceFailure(i.chain, i.token.address) : null;
        if (unsure?.code === "corporate_action") {
          const reason = `${stock.ticker}: ${unsure.reason}`;
          return refuse(
            "corporate_action",
            reason,
            { scope: "asset", code: "corporate_action", class: "market", ...(unsure.untilMs !== undefined ? { untilMs: unsure.untilMs } : {}) },
            reason,
            undefined,
            { check: unsure.check, nextCheckAt: unsure.untilMs },
          );
        }
        if (close !== null) {
          const premiumPct = premiumOf(i.usdIn, toFloat(quote.expectedOut, i.token.decimals), close);
          if (premiumPct < UNBELIEVABLE_DISCOUNT_PCT) return wrongShareCount(stock.ticker, premiumPct, close.unitsPerToken);
          const overClosePct = Math.round(premiumPct * 100) / 100;
          if (overClosePct > maxOverClose) {
            const reason = `${stock.ticker}: DEX price is ${overClosePct.toFixed(2)}% above the last close ($${close.priceUsd.toFixed(2)}), limit ${maxOverClose}% while no current share price exists`;
            return overLimit(
              refuse(
                "premium",
                reason,
                { scope: "asset", code: "last_close_premium", class: "market", detail: { premiumPct: overClosePct } },
                reason,
                undefined,
                { check: "premium" },
              ),
              { kind: "last_close_premium", measured: overClosePct, limit: maxOverClose, unit: "pct" },
            );
          }
        }
      }
      if (ref !== null && maxPremium !== null) {
        const premiumPct = premiumOf(i.usdIn, toFloat(quote.expectedOut, i.token.decimals), ref);
        if (premiumPct < UNBELIEVABLE_DISCOUNT_PCT) return wrongShareCount(stock.ticker, premiumPct, ref.unitsPerToken);
        reference = {
          priceUsd: ref.priceUsd,
          unitsPerToken: ref.unitsPerToken,
          premiumPct: Math.round(premiumPct * 100) / 100,
          source: ref.quote?.source ?? null,
          quoteTime: ref.quote?.quoteTime ?? null,
          fetchedAt: ref.quote?.fetchedAt ?? null,
          confirmedBy: (ref.others ?? []).map((q) => q.source),
        };
        if (premiumPct > maxPremium) {
          const reason = `${stock.ticker}: DEX price is ${premiumPct.toFixed(2)}% above the share price ($${ref.priceUsd.toFixed(2)}), limit ${maxPremium}%`;
          return overLimit(
            refuse("premium", reason, { scope: "asset", code: "premium", class: "market", detail: { premiumPct: reference.premiumPct } }, reason, reference, {
              check: "premium",
            }),
            { kind: "stock_premium", measured: reference.premiumPct, limit: maxPremium, unit: "pct" },
          );
        }
      }
    }
  }

  if (i.minLiquidityUsd !== null) {
    const liquidity = quote.liquidityUsd ?? i.token?.market?.liquidityUsd ?? null;
    if (liquidity === null) {
      // No liquidity figure is missing data, not a thin pool: it waits a shorter while and reads as a data problem.
      return refuse(
        "liquidity_unknown",
        "Liquidity unknown; strategy requires a minimum",
        { scope: "asset", code: "liquidity_unknown", class: "infrastructure" },
        undefined,
        reference,
      );
    }
    if (liquidity < i.minLiquidityUsd) {
      const reason = `Liquidity $${Math.round(liquidity).toLocaleString("en-US")} is below the $${i.minLiquidityUsd.toLocaleString("en-US")} minimum`;
      return overLimit(refuse("low_liquidity", reason, { scope: "asset", code: "low_liquidity", class: "market" }, reason, reference), {
        kind: "liquidity",
        measured: round2(liquidity),
        limit: i.minLiquidityUsd,
        unit: "usd",
      });
    }
  }
  // An on-chain quoter reads the pools themselves, but a pool's impact is measured against that same pool: a stale one paying half reads
  // no impact, and it wins when the owner pinned its DEX or the better ones are left out. Impact leaves the pools' own fees out and this
  // comparison has them in, so they are added to what is allowed, with how far a fair price of ours may be off.
  if (!aggregator) {
    const refused = await ownPrice(i.maxImpactBps + (i.venuesExcluded ? 0 : (quote.routeFeeBps ?? 0) + PRICE_TOLERANCE_BPS));
    if (refused) return refused;
  }
  return makerAnchored(deps, i, reference ? { ok: true, reference } : { ok: true });
}

/**
 * The network fee of the buy now against the strategy's fee limit, by the rule the scheduler planned it with (buyFee). Over it means a
 * fee spike since the plan: the money goes back to the pot, the strategy waits a few minutes. A fee that can't be read lets the
 * other checks decide, as before (the scheduler doesn't plan without a fee).
 */
export async function checkFee(
  deps: { prices: PriceService },
  i: {
    chain: ChainKey;
    driver: ChainDriver;
    level: FeeLevel;
    assetIn: string;
    assetOut?: string;
    vault: boolean;
    transfers?: number;
    /** Swaps the buy needs: 2 for a conversion and the buy of the stock from what it converted. */
    swaps?: number;
    /** It sends no approval: the allowance covers it, or its own already landed (that fee is in `paid`). */
    approved?: boolean;
    /** Gas the swap was seen to use (buyFee). */
    gas?: bigint;
    /** What the strategy's swaps were built to pay lately, and this buy's own built swap (buyFee). */
    seen?: readonly SeenFee[];
    swapFee?: bigint;
    /** Approvals the built transactions hold (buyFee). */
    approvals?: number;
    /** Network fees earlier tries of this buy already spent, native base units: part of what the limit covers. */
    paid?: bigint;
    maxFeePct: number;
    usdIn: number;
    /** A buy of a shared fee budget (feePolicy portfolio, hybrid): its share, USD, which takes the place of maxFeePct of it. */
    allowanceUsd?: number;
  },
): Promise<Verdict & { feeUsd?: number | null; fee?: bigint | null }> {
  const next = await buyFee(i.driver, i.level, i.assetIn, {
    vault: i.vault,
    transfers: i.transfers,
    assetOut: i.assetOut ?? null,
    ...(i.swaps !== undefined ? { swaps: i.swaps } : {}),
    approved: i.approved ?? false,
    ...(i.gas !== undefined ? { gas: i.gas } : {}),
    ...(i.seen !== undefined ? { seen: i.seen } : {}),
    ...(i.swapFee !== undefined ? { swapFee: i.swapFee } : {}),
    ...(i.approvals !== undefined ? { approvals: i.approvals } : {}),
  }).catch(() => null);
  const fee = next === null ? null : next + (i.paid ?? 0n);
  const feeUsd = fee === null ? null : await deps.prices.valueUsd(i.chain, NATIVE, fee).catch(() => null);
  const allowed = i.allowanceUsd ?? (i.maxFeePct / 100) * i.usdIn;
  // A fee that can't be estimated (or valued) is never taken for zero: the buy waits a little for an estimate.
  if (fee === null || feeUsd === null) {
    const reason = fee === null ? "the network fee can't be estimated right now" : "the network fee can't be valued in dollars right now";
    return { ...refuse("fee_unknown", reason, { scope: "strategy", cooldownMs: 2 * 60_000 }), feeUsd, fee };
  }
  if (feeUsd <= allowed) return { ok: true, feeUsd, fee };
  const reason =
    i.allowanceUsd !== undefined
      ? `fee ~${usdText(feeUsd)} is over this ${usdText(i.usdIn)} buy's share of the batch's fee budget (${usdText(i.allowanceUsd)})`
      : `fee ~${usdText(feeUsd)} is too high for a ${usdText(i.usdIn)} buy (over the ${i.maxFeePct}% limit, ${usdText(allowed)})`;
  const refused = overLimit(refuse("fee_limit", reason, { scope: "strategy", cooldownMs: 5 * 60_000 }), {
    kind: "network_fee",
    measured: round2((feeUsd / i.usdIn) * 100),
    limit: round2((allowed / i.usdIn) * 100),
    unit: "pct",
  });
  return { ...refused, feeUsd, fee };
}
