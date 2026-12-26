/**
 * What a liquidity chip says, as plain data: one tone, the size it names, and the text for both. No React here, so it is tested on
 * its own (test/liquidity-chip.test.ts). The grades and their sizes come from the server's profile (packages/shared/src/liquidity.ts);
 * nothing is graded or extrapolated here.
 */
import { COMFORT_COST_PCT, type LiquidityStep, type MeasureWait } from "@diversify/shared";
import type { LiquidityView, LookupState } from "@/hooks/use-liquidity";
import { formatAge, formatClock, formatCompactUsd, formatUsd, formatUsdWhole } from "@/lib/format";
import type { Translate } from "@/lib/i18n";

/** A grade, or a state with none: its measurement waits, it is old, or the buy is above the largest size tested. */
/** "failed": the profile couldn't be read (refused, offline), which says nothing about the token. */
export type ChipTone = "deep" | "ok" | "thin" | "none" | "closed" | "unknown" | "measuring" | "stale" | "beyond" | "between" | "failed";

export interface ChipModel {
  tone: ChipTone;
  /** The size the label names: deep and ok, up to which it is comfortable; thin, the most it takes; beyond, the largest size tested; between, the buy. */
  usd: number | null;
  /** Shown quieter: nothing is claimed yet. */
  muted: boolean;
  /** The size named is the largest one measured: it may go further. */
  atTestedMax?: boolean;
  /** The profile shown is measured again: it stays shown until the new one comes (stale-while-revalidate). */
  refreshing?: boolean;
  /** The profile's age, said once it is older than AGE_SHOWN_MS ("8h"); null when it is younger or there is none. */
  age?: string | null;
  /** Measuring: its place in the server's queue (1 is next). */
  position?: number | null;
  /** Why it isn't measured now ("today's checks used up, next at 02:00"). */
  wait?: MeasureWait | null;
  /** No quote yet: the pools' size, shown as context and never as a grade (rule 4: only a quote proves liquidity). */
  poolsUsd?: number | null;
}

/** A profile younger than this needs no age on the chip: the popover says when it was checked. */
export const AGE_SHOWN_MS = 6 * 3_600_000;

/** A size as the ladder names it: $10, $100, $1K, $10K. */
export function sizeText(usd: number): string {
  return usd >= 1_000 ? formatCompactUsd(usd) : Number.isInteger(usd) ? formatUsdWhole(usd) : formatUsd(usd);
}

export function chipModel(profile: LiquidityView | undefined, now = Date.now()): ChipModel {
  if (!profile) return { tone: "unknown", usd: null, muted: true };
  const extra = {
    refreshing: profile.queued && !profile.wait,
    age: profile.checkedAt !== null && now - Date.parse(profile.checkedAt) >= AGE_SHOWN_MS ? formatAge(profile.checkedAt, now) : null,
  };
  // "Measuring" only when nothing was measured yet: an earlier profile is shown, with its age, until the new one comes.
  if (profile.steps.length === 0)
    return profile.wait
      ? { tone: "unknown", usd: null, muted: true, wait: profile.wait }
      : profile.queued
        ? { tone: "measuring", usd: null, muted: true, position: profile.position ?? null }
        : { tone: "unknown", usd: null, muted: true, poolsUsd: profile.poolsUsd };
  if (profile.stale) return { tone: "stale", usd: null, muted: true, ...extra };
  return { ...graded(profile), ...extra };
}

function graded(profile: LiquidityView): ChipModel {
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
      // Fresh, but not at this buy: a larger size failed and a smaller one didn't, which says nothing about the buy between them.
      if (profile.testedUpToUsd !== null && profile.testedUpToUsd >= profile.buyUsd) return { tone: "between", usd: profile.buyUsd, muted: true };
      // Above the largest size measured: say how far it was tested, claim nothing past it.
      return profile.testedUpToUsd !== null ? { tone: "beyond", usd: profile.testedUpToUsd, muted: true } : { tone: "unknown", usd: null, muted: true };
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

/** Why a token waits for its measurement, and when it is tried next. */
export const waitText = (w: MeasureWait, t: Translate): string => t(`liquidity.wait.${w.why}`, { at: formatClock(w.until) });

/** The chip's words: the grade, and what follows it when there is something ("Deep", "up to $10K · 8h"). */
export function chipText(model: ChipModel, t: Translate): { name: string; detail: string | null } {
  const { name, detail } = words(model, t);
  const tail = [detail, model.age ?? null].filter((x): x is string => Boolean(x)).join(" · ");
  return { name, detail: tail === "" ? null : tail };
}

function words(model: ChipModel, t: Translate): { name: string; detail: string | null } {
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
    case "between":
      return { name: t("liquidity.notAtSize", { usd: usd ?? "" }), detail: null };
    case "unknown":
      return {
        name: t("liquidity.unknown"),
        detail: model.wait ? waitText(model.wait, t) : model.poolsUsd != null ? t("liquidity.poolsNotQuote", { usd: formatCompactUsd(model.poolsUsd) }) : null,
      };
    case "measuring":
      return { name: t("liquidity.measuring"), detail: model.position ? t("liquidity.inQueue", { n: model.position }) : null };
    case "none":
    case "closed":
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

/**
 * The one or two words a list's badge has room for. A state with no grade keeps its own word, so a missing measurement never reads as
 * a bad one; the full name and the numbers are in the badge's details and its accessible name.
 */
export function badgeText(model: Pick<ChipModel, "tone">, t: Translate): string {
  switch (model.tone) {
    case "beyond":
    case "between":
      return t("liquidity.short.untested");
    case "unknown":
    case "closed":
    case "failed":
      return t(`liquidity.short.${model.tone}`);
    default:
      return t(`liquidity.${model.tone}`);
  }
}

/** How far quotes proved the token, as the details name it; null when the state names no size of its own. */
export function depthText(model: ChipModel, profile: LiquidityView | undefined, t: Translate): string | null {
  const usd = model.usd === null ? null : sizeText(model.usd);
  switch (model.tone) {
    case "deep":
    case "ok":
      return usd && t("liquidity.details.upTo", { usd: model.atTestedMax ? `${usd}+` : usd });
    case "thin":
      return usd && t("liquidity.max", { usd });
    case "beyond":
    case "between":
      return profile?.testedUpToUsd == null ? null : t("liquidity.tested", { usd: sizeText(profile.testedUpToUsd) });
    default:
      return null;
  }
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
