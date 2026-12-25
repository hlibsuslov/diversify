import type { ChainKey } from "./chains.ts";
import type { StableCoin } from "./lanes.ts";

/**
 * Which debts between a strategy's lanes cancel in the books (ADR 0023). Pure: the server reads the debts and the prices, applies one
 * step at a time in a database transaction (`engine/lane-netting.ts`) and asks again.
 *
 * A step takes two debts that meet in a lane: `passes` is owed to it, `keeps` is what it owes on. The lane keeps its own money, up to
 * the smaller of the two, and the debt owed to it is pointed at the lane it owed (a chain); when that lane is the one that owed it,
 * both keep their own (a pair). Every lane's balance of owed and owing stays what it was, no debt grows, and each step leaves at most
 * as many debts as it found: of the two it takes the smaller is gone, and at most one comes in its place.
 */

/** What one lane holds for another, in one coin, in millionths of a dollar at face value. */
export interface LaneDebt {
  key: string;
  from: ChainKey;
  to: ChainKey;
  coin: StableCoin;
  micros: bigint;
}

export interface NettingStep {
  /** The debt owed to the lane in the middle. */
  passes: string;
  /** The debt the lane in the middle keeps for itself. */
  keeps: string;
  kind: "pair" | "chain";
  micros: bigint;
}

/** A coin's believed market price on one chain, and when it was read (Unix ms). */
export interface PegPrice {
  usd: number;
  readAt: number;
}

/**
 * How far from $1, and from each other, USDT and USDC may be for one to cancel the other at face value, percent. Just above what the
 * price source wanders on a quiet day: six readings of the two coins on Ethereum, BNB Smart Chain and Solana lay between $0.9985 and
 * $1.0004, 0.19% apart at most (DexScreener `tokens/v1`, 2026-12-25). Half the default bridge fee limit. ADR 0023.
 */
export const PEG_BAND_PCT = 0.25;
/** The oldest price the band is judged on: the age every limit that rests on a price allows (`engine/prices.ts`). */
export const PEG_MAX_AGE_MS = 15 * 60_000;

/** Whether two coins are worth the same for the books: both prices known, fresh, near $1 and near each other. */
export function pegHolds(a: PegPrice | null | undefined, b: PegPrice | null | undefined, now: number): boolean {
  if (!a || !b) return false;
  const band = PEG_BAND_PCT / 100;
  const sound = (p: PegPrice) => Number.isFinite(p.usd) && Math.abs(p.usd - 1) <= band && now - p.readAt <= PEG_MAX_AGE_MS && p.readAt <= now;
  return sound(a) && sound(b) && Math.abs(a.usd - b.usd) <= band;
}

/** Two debts with money in them that meet in a lane: the second is owed on by the lane the first is owed to. */
const meet = (passes: LaneDebt, keeps: LaneDebt): boolean =>
  keeps !== passes && passes.micros > 0n && keeps.micros > 0n && passes.from !== passes.to && keeps.from !== keeps.to && keeps.from === passes.to;

interface Candidate {
  step: NettingStep;
  rank: number;
  order: string;
}

function candidate(passes: LaneDebt, keeps: LaneDebt): Candidate {
  const kind = keeps.to === passes.from ? "pair" : "chain";
  const micros = passes.micros < keeps.micros ? passes.micros : keeps.micros;
  return {
    step: { passes: passes.key, keeps: keeps.key, kind, micros },
    rank: (passes.coin === keeps.coin ? 0 : 2) + (kind === "pair" ? 0 : 1),
    // Lanes and coins before the keys, which a caller may make of random ids: the same books net the same way.
    order: [passes.from, passes.to, passes.coin, keeps.to, keeps.coin, pairKey(passes.key, keeps.key)].join("|"),
  };
}

/** Whether `a` is taken before `b`: by rank, then the larger sum, then a fixed order. */
function before(a: Candidate, b: Candidate): boolean {
  if (a.rank !== b.rank) return a.rank < b.rank;
  if (a.step.micros !== b.step.micros) return a.step.micros > b.step.micros;
  return a.order < b.order;
}

const pairKey = (passes: string, keeps: string): string => `${passes}>${keeps}`;
/** How a step is remembered as tried. */
export const stepKey = (s: Pick<NettingStep, "passes" | "keeps">): string => pairKey(s.passes, s.keeps);

/**
 * The next two debts to cancel, or null when none meet. The same coin first (it needs no price), pairs before chains (a pair ends
 * both debts where they are), then the larger sum; `sameValue` says whether two different coins may cancel (the peg band). `tried`:
 * steps the books could not make (`stepKey`), not offered again.
 */
export function nextNetting(
  debts: readonly LaneDebt[],
  opts: { sameValue?: (a: LaneDebt, b: LaneDebt) => boolean; tried?: ReadonlySet<string> } = {},
): NettingStep | null {
  let best: Candidate | null = null;
  for (const passes of debts) {
    for (const keeps of debts) {
      if (!meet(passes, keeps) || opts.tried?.has(pairKey(passes.key, keeps.key))) continue;
      if (passes.coin !== keeps.coin && !opts.sameValue?.(passes, keeps)) continue;
      const next = candidate(passes, keeps);
      if (best === null || before(next, best)) best = next;
    }
  }
  return best?.step ?? null;
}
