/**
 * What a liquidity chip says, as plain data: one tone, the size it names, and the text for both. No React here, so it is tested on
 * its own (test/liquidity-chip.test.ts). The grades and their sizes come from the server's profile (packages/shared/src/liquidity.ts);
 * nothing is graded or extrapolated here.
 */
import { COMFORT_COST_PCT, type LiquidityStep } from "@diversify/shared";
import type { LiquidityView, LookupState } from "@/hooks/use-liquidity";
import { formatCompactUsd, formatUsd, formatUsdWhole } from "@/lib/format";
import type { Translate } from "@/lib/i18n";

/** A grade, or a state with none: its measurement waits, it is old, or the buy is above the largest size tested. */
/** "failed": the profile couldn't be read (refused, offline), which says nothing about the token. */
export type ChipTone = "deep" | "ok" | "thin" | "none" | "closed" | "unknown" | "measuring" | "stale" | "beyond" | "failed";

export interface ChipModel {
  tone: ChipTone;
  /** The size the label names: deep and ok, up to which it is comfortable; thin, the most it takes; beyond, the largest size tested. */
  usd: number | null;
  /** Shown quieter: nothing is claimed yet. */
  muted: boolean;
  /** The size named is the largest one measured: it may go further. */
  atTestedMax?: boolean;
}

/** A size as the ladder names it: $10, $100, $1K, $10K. */
export function sizeText(usd: number): string {
  return usd >= 1_000 ? formatCompactUsd(usd) : Number.isInteger(usd) ? formatUsdWhole(usd) : formatUsd(usd);
}

export function chipModel(profile: LiquidityView | undefined): ChipModel {
  if (!profile) return { tone: "unknown", usd: null, muted: true };
  if (profile.queued) return { tone: "measuring", usd: null, muted: true };
  if (profile.stale) return { tone: "stale", usd: null, muted: true };
  switch (profile.grade) {
    case "deep":
    case "ok":
      return {
        tone: profile.grade,
        usd: profile.comfortableUsd,
        muted: false,
        atTestedMax: profile.comfortableUsd !== null && profile.comfortableUsd === profile.testedUpToUsd,
      };
    case "thin":
      return { tone: "thin", usd: profile.limitUsd, muted: false };
    case "none":
    case "closed":
      return { tone: profile.grade, usd: null, muted: false };
    case "unknown":
      // Fresh and measured, but one buy is above the largest size: say how far it was tested, claim nothing past it.
      return profile.steps.length > 0 && profile.testedUpToUsd !== null
        ? { tone: "beyond", usd: profile.testedUpToUsd, muted: true }
        : { tone: "unknown", usd: null, muted: true };
    default: {
      const never: never = profile.grade;
      return never;
    }
  }
}

/** A looked-up row: its profile when the answer came, "failed" when it didn't (never "Not measured" for an unanswered question). */
export function lookupChipModel(profile: LiquidityView | undefined, state: Exclude<LookupState, "loading">): ChipModel {
  return state === "failed" ? { tone: "failed", usd: null, muted: true } : chipModel(profile);
}

/** The chip's words: the grade, and the size after it when there is one ("Deep", "up to $10K"). */
export function chipText(model: ChipModel, t: Translate): { name: string; detail: string | null } {
  const usd = model.usd === null ? null : sizeText(model.usd);
  switch (model.tone) {
    case "deep":
    case "ok":
      // Comfortable at the largest size measured: the limit is the measurement, not the market ("up to $10K+").
      return { name: t(`liquidity.${model.tone}`), detail: usd && t("liquidity.upTo", { usd: model.atTestedMax ? `${usd}+` : usd }) };
    case "thin":
      return { name: t("liquidity.thin"), detail: usd && t("liquidity.max", { usd }) };
    case "beyond":
      return { name: t("liquidity.beyond", { usd: usd ?? "" }), detail: null };
    case "none":
    case "closed":
    case "unknown":
    case "measuring":
    case "stale":
    case "failed":
      return { name: t(`liquidity.${model.tone}`), detail: null };
  }
}

/** The whole label on one line, and the name a screen reader gets. */
export function chipLabel(model: ChipModel, t: Translate): string {
  const { name, detail } = chipText(model, t);
  return detail ? `${name} · ${detail}` : name;
}

export interface LadderRow {
  usd: number;
  /** One way, %; null when this size didn't fill. */
  costPct: number | null;
  /** The venue is shut at this size (a stock outside its session), not out of depth. */
  closed: boolean;
  /** Costs more than comfortable. */
  dear: boolean;
  /** The size one buy falls in: the smallest measured size that covers it. */
  covers: boolean;
}

/** The ladder the popover tabulates: each measured size, with the one that covers the buy marked. */
export function ladderRows(steps: readonly LiquidityStep[], buyUsd: number): LadderRow[] {
  const covering = steps.find((s) => s.usd >= buyUsd);
  return steps.map((s) => ({
    usd: s.usd,
    costPct: s.costPct,
    closed: s.costPct === null && s.status === "MARKET_CLOSED",
    dear: s.costPct === null || s.costPct > COMFORT_COST_PCT,
    covers: s === covering,
  }));
}
