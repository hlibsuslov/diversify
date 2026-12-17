import { dexName } from "@/lib/chains";
import { formatPct, withDollar, normalizeDecimal } from "@/lib/format";
import { tNow } from "@/lib/i18n";
import { catchUpPreset, type StrategyDraft } from "./strategy-draft";
import { lowerFirst, WEEKDAY_IDS } from "./strategy-words";

/** One-line current values for the rows of Advanced settings. */

const filled = (v: string) => v.trim() !== "";
const usd = (v: string) => withDollar(normalizeDecimal(v));

export function scheduleSummary(d: StrategyDraft): string {
  if (d.scheduleMode === "per_deposit") return tNow("strategies.brief.eachDeposit");
  if (d.scheduleMode === "threshold") return tNow("strategies.brief.atAmount", { amount: filled(d.thresholdUsd) ? usd(d.thresholdUsd) : "?" });
  if (d.every === "hour") return tNow("strategies.brief.everyHour");
  if (d.every === "day") return tNow("strategies.brief.dailyAt", { time: d.atUtc });
  const id = WEEKDAY_IDS[Number(d.weekday)];
  return tNow("strategies.brief.weeklyAt", { day: id ? tNow(`strategies.weekdayShort.${id}`) : tNow("strategies.brief.weekFallback"), time: d.atUtc });
}

export function batchSummary(d: StrategyDraft): string {
  const preset = catchUpPreset(d.catchUpBps);
  const speed = preset ? lowerFirst(tNow(`strategies.batch.preset.${preset}`)) : formatPct(d.catchUpBps / 100, { digits: 0 });
  const mode = tNow("strategies.brief.catchUp", { speed });
  if (!d.maxAssetsPerBuy.trim()) return tNow("strategies.brief.upToAuto", { mode });
  if (d.maxAssetsPerBuy.trim().toLowerCase() === "all") return tNow("strategies.brief.upToAll", { mode });
  const n = Number(d.maxAssetsPerBuy);
  return Number.isFinite(n) ? tNow.plural("strategies.brief.upTo", n, { mode }) : tNow("strategies.brief.upToUnknown", { mode });
}

export const costsSummary = (d: StrategyDraft) =>
  tNow("strategies.brief.costs", { fee: d.maxFeePct.trim() || "?", level: lowerFirst(tNow(`strategies.speed.${d.feeLevel}`)) });

export const protectionSummary = (d: StrategyDraft) =>
  tNow("strategies.brief.protection", { slippage: d.slippagePct.trim() || "?", impact: d.maxImpactPct.trim() || "?" });

export const venueSummary = (d: StrategyDraft) => (d.dex === "auto" ? tNow("strategies.brief.auto") : dexName(d.dex));

export const stocksSummary = (d: StrategyDraft) =>
  `${tNow(`strategies.brief.policy.${d.pricingPolicy}`)}${filled(d.stockPremium) ? tNow("strategies.brief.premium", { pct: d.stockPremium.trim() }) : ""}${
    d.pricingPolicy === "ANY_TIME_DEX" && filled(d.stockLastClosePremium) ? tNow("strategies.brief.lastClose", { pct: d.stockLastClosePremium.trim() }) : ""
  }`;

export function limitsSummary(d: StrategyDraft): string {
  const parts = [
    filled(d.minDepositUsd) && tNow("strategies.brief.depositMin", { amount: usd(d.minDepositUsd) }),
    filled(d.dailyCapUsd) && tNow("strategies.brief.daily", { amount: usd(d.dailyCapUsd) }),
    filled(d.minTradeUsd) && tNow("strategies.brief.swapMin", { amount: usd(d.minTradeUsd) }),
    filled(d.maxTradeUsd) && tNow("strategies.brief.swapMax", { amount: usd(d.maxTradeUsd) }),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : tNow("strategies.brief.none");
}
