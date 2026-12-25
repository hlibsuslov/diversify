import type { ChainKey } from "./chains.ts";
import type { StableCoin } from "./lanes.ts";

/**
 * Which debts between a strategy's lanes cancel in the books (ADR 0028). Pure: the server reads the debts and the prices, applies one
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

/** What a coin is taken to trade at on one chain for the books, and since when (Unix ms): `pegOf`'s answer. */
export interface PegPrice {
  usd: number;
  readAt: number;
}

/** One source's price of a coin, and when that source measured or was read (Unix ms). */
export interface PegReading {
  source: string;
  usd: number;
  readAt: number;
}

/**
 * How far from $1, and from each other, USDT and USDC may be for one to cancel the other at face value, percent. Just above what the
 * price source wanders on a quiet day: six readings of the two coins on Ethereum, BNB Smart Chain and Solana lay between $0.9985 and
 * $1.0004, 0.19% apart at most (DexScreener `tokens/v1`, 2026-12-25). Half the default bridge fee limit. ADR 0028.
 */
export const PEG_BAND_PCT = 0.25;
/** The oldest price the band is judged on: the age every limit that rests on a price allows (`engine/prices.ts`). */
export const PEG_MAX_AGE_MS = 15 * 60_000;
/**
 * How many sources must each say, fresh, that a coin is inside the band. One is not enough: the pools' price of Ethereum's USDT came
 * from a single pool holding $1,232 (DexScreener `tokens/v1`, 2026-12-25), which anyone can push to $1 while the coin trades elsewhere.
 */
export const PEG_SOURCES = 2;
/** A source this old no longer speaks against the peg: as long as the price trust listens to a coin's source (`price-trust.ts`). */
export const PEG_VETO_AGE_MS = 24 * 60 * 60_000;

/**
 * Whether a coin holds its peg by everything known about it, and at what price: at least `PEG_SOURCES` sources each fresh and inside
 * the band, and no source of the last day outside it (each source by its newest reading). The answer is the fresh reading furthest
 * from $1 and the oldest of their times. Null otherwise: it errs towards "not pegged", which only leaves a transfer to be made.
 */
export function pegOf(readings: readonly PegReading[], now: number): PegPrice | null {
  const newest = new Map<string, PegReading>();
  for (const r of readings) {
    if (!Number.isFinite(r.readAt) || r.readAt > now) return null;
    if ((newest.get(r.source)?.readAt ?? -Infinity) < r.readAt) newest.set(r.source, r);
  }
  const band = PEG_BAND_PCT / 100;
  const off = (r: PegReading) => (Number.isFinite(r.usd) ? Math.abs(r.usd - 1) : Infinity);
  const heard = [...newest.values()].filter((r) => now - r.readAt <= PEG_VETO_AGE_MS);
  if (heard.some((r) => off(r) > band)) return null;
  const fresh = heard.filter((r) => now - r.readAt <= PEG_MAX_AGE_MS);
  if (fresh.length < PEG_SOURCES) return null;
  const worst = fresh.reduce((a, r) => (off(r) > off(a) ? r : a));
  return { usd: worst.usd, readAt: Math.min(...fresh.map((r) => r.readAt)) };
}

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

/**
 * Whether the part of `passes` that goes on to the lane `keeps` is owed to joins a debt that is already there. Without one, a debt is
 * pointed on only whole: cut in two, each half could be below the smallest sum a transfer carries, and money that would have moved waits.
 */
const joins = (debts: readonly LaneDebt[], passes: LaneDebt, keeps: LaneDebt): boolean =>
  debts.some((d) => d.micros > 0n && d.from === passes.from && d.to === keeps.to && d.coin === passes.coin);

const pairKey = (passes: string, keeps: string): string => `${passes}>${keeps}`;
/** How a step is remembered as tried. */
export const stepKey = (s: Pick<NettingStep, "passes" | "keeps">): string => pairKey(s.passes, s.keeps);

/**
 * The next two debts to cancel, or null when none meet. The same coin first (it needs no price), pairs before chains (a pair ends
 * both debts where they are), then the larger sum; a chain never cuts a debt in two (`joins`); `sameValue` says whether two different coins may cancel (the peg band). `tried`:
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
      if (next.step.kind === "chain" && passes.micros > keeps.micros && !joins(debts, passes, keeps)) continue;
      if (best === null || before(next, best)) best = next;
    }
  }
  return best?.step ?? null;
}
