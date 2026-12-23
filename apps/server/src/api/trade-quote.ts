import type { QuoteView } from "@diversify/shared";
import type { App } from "../app.ts";
import type { SwapQuote } from "../chains/types.ts";
import type { WalletRow } from "../db/store.ts";
import { HttpError } from "./request.ts";

export async function quoteView(
  app: App,
  w: WalletRow,
  q: { assetIn: string; assetOut: string; amountIn: bigint; slippageBps: number; dex: string; maxImpactBps: number },
): Promise<QuoteView> {
  return (await quoteWithView(app, w, q)).view;
}

/** A quote as the API shows it, with the driver's quote itself (what the executor's checks run on). */
export async function quoteWithView(
  app: App,
  w: WalletRow,
  q: { assetIn: string; assetOut: string; amountIn: bigint; slippageBps: number; dex: string; maxImpactBps: number },
): Promise<{ quote: SwapQuote; view: QuoteView }> {
  if (q.amountIn <= 0n) throw new HttpError(400, "bad_amount", "Amount must be above zero");
  const d = app.chains.get(w.chain);
  let quote: SwapQuote;
  try {
    quote = await d.quote({
      assetIn: q.assetIn,
      assetOut: q.assetOut,
      amountIn: q.amountIn,
      slippageBps: q.slippageBps,
      wallet: w.address,
      dexes: q.dex === "auto" ? undefined : [q.dex as SwapQuote["dex"]],
    });
  } catch (err) {
    throw new HttpError(422, "no_quote", `No quote: ${(err as Error).message}`);
  }
  const token = await app.catalog.ensure(w.chain, q.assetOut).catch(() => null);
  const warnings: string[] = [];
  if (quote.priceImpactBps !== null && quote.priceImpactBps > q.maxImpactBps)
    warnings.push(`Price impact ${(quote.priceImpactBps / 100).toFixed(2)}% is above the ${(q.maxImpactBps / 100).toFixed(2)}% limit`);
  if (quote.priceImpactBps === null) warnings.push("Price impact unknown");
  // Token risk is the owner's call; only thin liquidity is worth a warning here.
  const liq = quote.liquidityUsd ?? token?.market?.liquidityUsd ?? null;
  if (liq !== null && liq < 10_000) warnings.push(`Thin liquidity ($${Math.round(liq).toLocaleString("en-US")}): large buys may move the price`);
  if (app.store.getSettings().tradingMode === "paper") warnings.push("Paper mode: nothing will be sent on-chain");
  const view: QuoteView = {
    dex: quote.dex,
    route: quote.route,
    amountIn: quote.amountIn.toString(),
    expectedOut: quote.expectedOut.toString(),
    minOut: quote.minOut.toString(),
    priceImpactBps: quote.priceImpactBps,
    liquidityUsd: quote.liquidityUsd ?? token?.market?.liquidityUsd ?? null,
    gasEstimate: quote.gasEstimate?.toString() ?? null,
    usdValueIn: await app.prices.valueUsd(w.chain, q.assetIn, q.amountIn).catch(() => null),
    warnings,
  };
  return { quote, view };
}
