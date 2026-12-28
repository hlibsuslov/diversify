import type { BuyCheck, QuoteView } from "@diversify/shared";
import type { App } from "../app.ts";
import type { SwapQuote } from "../chains/types.ts";
import type { StrategyRow, WalletRow } from "../db/store.ts";
import { checkFee, checkQuote } from "../engine/buy-checks.ts";
import { usdText } from "../engine/fees.ts";
import { stockLegWaits } from "../engine/market-hours.ts";
import { batchBuys, type BatchPlan } from "../engine/scheduler.ts";
import { redactSecrets } from "../lib/redact.ts";
import { quoteWithView } from "./trade-quote.ts";

export interface CheckedBuy {
  assetIn: string;
  token: string;
  amount: bigint;
  usdValue: number | null;
  leg: ReturnType<typeof batchBuys>[number]["leg"];
  kept: boolean;
  quote: QuoteView | null;
  /** Why there is no quote, when there is none. */
  error: string | null;
  check: BuyCheck;
}

/**
 * A plan's buys as the executor would meet them now: each quoted and run through the executor's own checks (buy-checks.ts: quote
 * against our prices, price impact, stock rules and reference price, liquidity, the fee limit). A buy the plan keeps for its token,
 * one waiting for the US session, or one whose token is set aside is shown with that and not quoted. Reads only.
 */
export async function checkBuys(app: App, s: StrategyRow, w: WalletRow, plan: BatchPlan, realMoney = true): Promise<CheckedBuy[]> {
  const out: CheckedBuy[] = [];
  for (const buy of batchBuys(plan)) {
    const base = {
      assetIn: buy.assetIn,
      token: buy.token,
      amount: buy.amount,
      usdValue: await app.prices.valueUsd(s.chain, buy.assetIn, buy.amount).catch(() => null),
      leg: buy.leg,
      kept: buy.kept,
    };
    const held = app.executor.health.blockedFor(s.chain, buy.token, s);
    if (buy.kept || held) {
      const reason =
        held?.reason ??
        (plan.rentWaits.includes(buy.item)
          ? "the wallet needs coin for this token's account"
          : plan.minimums?.has(buy.item)
            ? `its share is below the ${usdText(plan.minimums.get(buy.item)!.needUsd)} its venue's smallest order needs`
            : plan.small?.includes(buy.item)
              ? "its share is below the smallest buy worth its network fee"
              : "it can't be bought right now");
      out.push({ ...base, quote: null, error: null, check: { ok: false, code: "kept", reason: `kept in the pot for this token: ${reason}` } });
      continue;
    }
    if (plan.waitForOpen?.tokens.has(buy.item)) {
      out.push({ ...base, quote: null, error: null, check: { ok: false, code: "session_wait", reason: stockLegWaits(plan.waitForOpen.at) } });
      continue;
    }
    let quote: SwapQuote;
    let view: QuoteView;
    try {
      ({ quote, view } = await quoteWithView(app, w, {
        assetIn: buy.assetIn,
        assetOut: buy.token,
        amountIn: buy.amount,
        slippageBps: s.slippageBps,
        dex: s.dex,
        maxImpactBps: s.maxPriceImpactBps,
      }));
    } catch (err) {
      const message = redactSecrets(err instanceof Error ? err.message : String(err));
      out.push({ ...base, quote: null, error: message, check: { ok: false, code: "no_quote", reason: message } });
      continue;
    }
    // Without the token's data the stock checks can't run: say so, never pass the leg on what wasn't checked (the executor fails
    // its step the same way and tries again).
    const token = await app.catalog.ensure(s.chain, buy.token).catch(() => null);
    if (!token) {
      out.push({
        ...base,
        quote: view,
        error: null,
        check: { ok: false, code: "token_metadata_unavailable", reason: "the token's data can't be read right now" },
      });
      continue;
    }
    let verdict = await checkQuote(
      { prices: app.prices, catalog: app.catalog },
      {
        chain: s.chain,
        quote,
        usdIn: base.usdValue,
        token,
        strategy: s,
        maxImpactBps: s.maxPriceImpactBps,
        minLiquidityUsd: s.minLiquidityUsd,
        smallChange: true,
      },
    );
    if (verdict.ok && realMoney && base.usdValue !== null) {
      verdict = await checkFee(
        { prices: app.prices },
        {
          chain: s.chain,
          driver: app.chains.get(s.chain),
          level: s.feeLevel,
          assetIn: buy.assetIn,
          vault: w.keySource === "contract",
          maxFeePct: s.maxFeePct,
          usdIn: base.usdValue,
          smallChange: true,
        },
      );
    }
    out.push({
      ...base,
      quote: view,
      error: null,
      check: verdict.ok
        ? { ok: true, code: null, reason: null }
        : {
            ok: false,
            code: verdict.code,
            reason: verdict.reason,
            ...(verdict.check ? { check: verdict.check } : {}),
            ...(verdict.nextCheckAt !== undefined ? { nextCheckAt: new Date(verdict.nextCheckAt).toISOString() } : {}),
          },
    });
  }
  return out;
}
