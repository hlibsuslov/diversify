import { formatUsdWhole, normalizeDecimal } from "@/lib/format";
import { tNow } from "@/lib/i18n";
import type { StrategyDraft } from "./strategy-draft";

/**
 * Two independent choices: WHEN the pot is spent, and HOW MUCH gas each buy pays. The default buys as soon as
 * money arrives, at the cheapest gas: the order starts when you send funds, the network just takes its time.
 */
export type TimingId = "deposit" | "daily" | "pot";
export type FeeId = "economy" | "standard" | "fast";

type TimingValues =
  | { scheduleMode: "per_deposit"; minBatchUsd: string }
  | { scheduleMode: "interval"; every: StrategyDraft["every"]; atUtc: string; minBatchUsd: string }
  | { scheduleMode: "threshold"; thresholdUsd: string; minBatchUsd: string };
type FeeValues = Pick<StrategyDraft, "feeLevel" | "maxFeePct" | "slippagePct">;

export const POT_USD = "25";

/** Tune the presets here; the form, the summary and preset detection all read these tables. */
export const TIMING_PRESETS: Record<TimingId, TimingValues> = {
  deposit: { scheduleMode: "per_deposit", minBatchUsd: "" },
  daily: { scheduleMode: "interval", every: "day", atUtc: "03:00", minBatchUsd: "10" },
  pot: { scheduleMode: "threshold", thresholdUsd: POT_USD, minBatchUsd: "" },
};
export const FEE_PRESETS: Record<FeeId, FeeValues> = {
  economy: { feeLevel: "economy", maxFeePct: "1", slippagePct: "1" },
  standard: { feeLevel: "standard", maxFeePct: "2", slippagePct: "1" },
  fast: { feeLevel: "fast", maxFeePct: "3", slippagePct: "1.5" },
};

export const TIMING_ORDER: TimingId[] = ["deposit", "daily", "pot"];
export const FEE_ORDER: FeeId[] = ["economy", "standard", "fast"];

/** What a new strategy starts with: buy on every deposit, at the lowest gas. */
export const DEFAULT_TIMING: TimingId = "deposit";
export const DEFAULT_FEE: FeeId = "economy";

const num = (v: string): number | null => (v.trim() === "" ? null : Number(normalizeDecimal(v)));
const sameNumber = (a: string, b: string) => num(a) === num(b);
/** A blank minimum and 0 both mean "no minimum". */
const sameFloor = (a: string, b: string) => (num(a) ?? 0) === (num(b) ?? 0);

function timingMatches(d: StrategyDraft, v: TimingValues): boolean {
  if (d.scheduleMode !== v.scheduleMode || !sameFloor(d.minBatchUsd, v.minBatchUsd)) return false;
  if (v.scheduleMode === "interval") return d.every === v.every && d.atUtc === v.atUtc;
  if (v.scheduleMode === "threshold") return sameNumber(d.thresholdUsd, v.thresholdUsd);
  return true;
}
const feeMatches = (d: StrategyDraft, v: FeeValues) =>
  d.feeLevel === v.feeLevel && sameNumber(d.maxFeePct, v.maxFeePct) && sameNumber(d.slippagePct, v.slippagePct);

export const detectTiming = (d: StrategyDraft): TimingId | "custom" => TIMING_ORDER.find((id) => timingMatches(d, TIMING_PRESETS[id])) ?? "custom";
export const detectFee = (d: StrategyDraft): FeeId | "custom" => FEE_ORDER.find((id) => feeMatches(d, FEE_PRESETS[id])) ?? "custom";

export const timingLabel = (id: TimingId | "custom") => tNow(`strategies.timing.${id}`);
export const feeLabel = (id: FeeId | "custom") => tNow(`strategies.fee.${id}`);

export function timingBlurb(id: TimingId): string {
  if (id === "pot") return tNow("strategies.timing.blurbPot", { amount: formatUsdWhole(Number(POT_USD)) });
  return tNow(id === "deposit" ? "strategies.timing.blurbDeposit" : "strategies.timing.blurbDaily");
}
export const feeBlurb = (id: FeeId) => tNow(`strategies.fee.blurb${id === "economy" ? "Economy" : id === "standard" ? "Standard" : "Fast"}`);

export const timingPatch = (id: TimingId): Partial<StrategyDraft> => ({ ...TIMING_PRESETS[id] });
export const feePatch = (id: FeeId): Partial<StrategyDraft> => ({ ...FEE_PRESETS[id] });

/** Short label for names and summaries, e.g. "On deposit · Economy". */
export function speedLabel(d: StrategyDraft): string {
  const timing = detectTiming(d);
  const fee = detectFee(d);
  return `${timingLabel(timing)} · ${feeLabel(fee)}`;
}
