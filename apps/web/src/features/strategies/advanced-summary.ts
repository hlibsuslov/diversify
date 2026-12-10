import { CHAINS, type ChainKey } from "@accrue/shared";
import { dexName } from "@/lib/chains";
import { withDollar, normalizeDecimal } from "@/lib/format";
import { tNow } from "@/lib/i18n";
import type { StrategyDraft } from "./strategy-draft";
import { lowerFirst, WEEKDAY_IDS } from "./strategy-words";

/** One-line current values for the rows of Advanced settings. */

const filled = (v: string) => v.trim() !== "";
const usd = (v: string) => withDollar(normalizeDecimal(v));

export function assetsSummary(d: StrategyDraft, chain: ChainKey | undefined): string {
  if (d.triggerMode === "any") return tNow("strategies.brief.anyAsset");
  const n = d.triggerTokens.length;
  const parts = [d.triggerNative ? (chain ? CHAINS[chain].nativeSymbol : tNow("strategies.brief.nativeCoin")) : null, n ? tNow.plural("strategies.words.tokens", n) : null].filter(Boolean);
  return parts.length ? parts.join(tNow("strategies.words.assetJoin")) : tNow("strategies.brief.noneChosen");
}

export function scheduleSummary(d: StrategyDraft): string {
  if (d.scheduleMode === "per_deposit") return tNow("strategies.brief.eachDeposit");
  if (d.scheduleMode === "threshold") return tNow("strategies.brief.atAmount", { amount: filled(d.thresholdUsd) ? usd(d.thresholdUsd) : "?" });
  if (d.every === "hour") return tNow("strategies.brief.everyHour");
  if (d.every === "day") return tNow("strategies.brief.dailyAt", { time: d.atUtc });
  const id = WEEKDAY_IDS[Number(d.weekday)];
  return tNow("strategies.brief.weeklyAt", { day: id ? tNow(`strategies.weekdayShort.${id}`) : tNow("strategies.brief.weekFallback"), time: d.atUtc });
}

export function batchSummary(d: StrategyDraft): string {
  const n = Number(d.maxAssetsPerBuy);
  const mode = d.rebalance === "drift" ? tNow("strategies.brief.rebalance") : tNow("strategies.brief.byWeights");
  return Number.isFinite(n) ? tNow.plural("strategies.brief.upTo", n, { mode }) : tNow("strategies.brief.upToUnknown", { mode });
}

export const costsSummary = (d: StrategyDraft) => tNow("strategies.brief.costs", { fee: d.maxFeePct.trim() || "?", level: lowerFirst(tNow(`strategies.speed.${d.feeLevel}`)) });

export const protectionSummary = (d: StrategyDraft) => tNow("strategies.brief.protection", { slippage: d.slippagePct.trim() || "?", impact: d.maxImpactPct.trim() || "?" });

export const venueSummary = (d: StrategyDraft) => (d.dex === "auto" ? tNow("strategies.brief.auto") : dexName(d.dex));

export const stocksSummary = (d: StrategyDraft) =>
  `${d.stockHours === "market_hours" ? tNow("strategies.brief.usHours") : tNow("strategies.brief.anyTime")}${filled(d.stockPremium) ? tNow("strategies.brief.premium", { pct: d.stockPremium.trim() }) : ""}`;

export function limitsSummary(d: StrategyDraft): string {
  const parts = [
    filled(d.minDepositUsd) && tNow("strategies.brief.depositMin", { amount: usd(d.minDepositUsd) }),
    filled(d.dailyCapUsd) && tNow("strategies.brief.daily", { amount: usd(d.dailyCapUsd) }),
    filled(d.minTradeUsd) && tNow("strategies.brief.swapMin", { amount: usd(d.minTradeUsd) }),
    filled(d.maxTradeUsd) && tNow("strategies.brief.swapMax", { amount: usd(d.maxTradeUsd) }),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : tNow("strategies.brief.none");
}
