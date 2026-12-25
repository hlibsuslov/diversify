/**
 * What the base fee of a chain has been lately, and what that says about buying now (evm-cheaper-buys.md, 4.4, steps 1 and 2).
 * Nothing here holds a batch back: a pot is spent when its schedule says so. The samples only word an advice in readiness.
 *
 * Why it is worth saying: on Ethereum the base fee of 13:00 to 18:00 UTC was three times that of the other hours (median 0.24
 * against 0.08 gwei over 7 days, 0.28 against 0.08 over 14; block headers to 2026-12-24, publicnode RPC, 1008 samples), and a
 * small batch buys fewer tokens at the higher fee.
 */
import { CHAINS, ChainKey, MAX_GAS_WAIT_HOURS, type StrategyReadiness } from "@diversify/shared";
import type { ChainRegistry } from "../chains/registry.ts";
import type { Store } from "../db/store.ts";

/** [unix seconds, base fee in gwei]. */
export type GasSample = [number, number];
type GasAdvice = NonNullable<StrategyReadiness["gasAdvice"]>[number];

/** The chains whose base fee is recorded: where a fee is a visible part of a small buy (ChainMeta.costlyGas). */
export const GAS_HISTORY_CHAINS: readonly ChainKey[] = ChainKey.options.filter((chain) => CHAINS[chain].costlyGas === true);
const SAMPLE_EVERY_S = 600;
const WINDOW_S = 7 * 86_400;
/** One per 10 minutes over the window the advice reads: the stored list never grows past this. */
export const MAX_GAS_SAMPLES = WINDOW_S / SAMPLE_EVERY_S;
/** Less than a day of samples says nothing about what is dear. */
const MIN_SPAN_S = 86_400;
/** A reading older than this is not "now". */
const FRESH_S = 1800;
/** A median is taken of readings from at least this many different hours: a day's worth, however far apart the first and last are. */
const MIN_HOURS_READ = 24;
const DEAR_HOURS = { from: 13, to: 18 };
/** The hours are called dear when their median is this many times that of the others, with enough samples of both. */
const DEAR_RATIO = 1.5;
const MIN_HOUR_SAMPLES = 12;

const historyKey = (chain: ChainKey) => `gasHistory:${chain}`;

/** A clock that was wrong for a moment leaves at most this many samples stamped later than now: they are dropped, more are waited out. */
const MISSTAMPED = 3;

/**
 * The list with a reading added, at most one per 10 minutes, never more than MAX_GAS_SAMPLES (the oldest dropped; the window is applied
 * when the list is read, so one reading stamped far ahead costs no history). The same list when nothing is added.
 */
export function withSample(samples: GasSample[], atS: number, gwei: number): GasSample[] {
  if (!(gwei > 0)) return samples;
  const ahead = samples.filter(([t]) => t > atS).length;
  // Many samples later than this reading: it is the reading whose stamp is off, and it is left out.
  if (ahead > MISSTAMPED) return samples;
  const kept = ahead > 0 ? samples.slice(0, samples.length - ahead) : samples;
  const last = kept.at(-1);
  if (last && atS - last[0] < SAMPLE_EVERY_S) return kept;
  return [...kept, [atS, gwei] as GasSample].slice(-MAX_GAS_SAMPLES);
}

const quantile = (sorted: number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
const median = (values: number[]): number =>
  quantile(
    [...values].sort((a, b) => a - b),
    0.5,
  );

export interface GasStanding {
  gwei: number;
  medianGwei: number;
  /** The last reading is in the dearest quarter of the window. */
  dear: boolean;
  /** How many times dearer 13:00 to 18:00 UTC has been than the other hours, when the samples show it; else null. */
  dearHoursRatio: number | null;
}

/**
 * Where the last reading stands in the last 7 days; null without a fresh reading or a day of samples: readings a day apart or more, from
 * 24 different hours or more (two old readings and a new one are no history).
 */
export function gasStanding(samples: GasSample[], nowS: number): GasStanding | null {
  const window = samples.filter(([t]) => t > nowS - WINDOW_S && t <= nowS);
  const first = window[0];
  const last = window.at(-1);
  if (!first || !last || last[0] - first[0] < MIN_SPAN_S || nowS - last[0] > FRESH_S) return null;
  if (new Set(window.map(([t]) => Math.floor(t / 3600))).size < MIN_HOURS_READ) return null;
  const sorted = window.map(([, g]) => g).sort((a, b) => a - b);
  const inDear = ([t]: GasSample) => {
    const hour = new Date(t * 1000).getUTCHours();
    return hour >= DEAR_HOURS.from && hour < DEAR_HOURS.to;
  };
  const dearHours = window.filter(inDear).map(([, g]) => g);
  const others = window.filter((s) => !inDear(s)).map(([, g]) => g);
  const ratio = dearHours.length >= MIN_HOUR_SAMPLES && others.length >= MIN_HOUR_SAMPLES ? median(dearHours) / median(others) : 0;
  return {
    gwei: last[1],
    medianGwei: quantile(sorted, 0.5),
    dear: last[1] > quantile(sorted, 0.75),
    dearHoursRatio: ratio >= DEAR_RATIO ? ratio : null,
  };
}

export interface GasWait {
  /** When the batch is bought at the latest, epoch ms. */
  until: number;
  gwei: number;
  /** It is bought once the fee is at or under this: the median of the last 7 days. */
  lineGwei: number;
}

/**
 * Whether a batch that has been due since `since` waits for a cheaper fee (ADR 0025): only while the base fee is above the median of the
 * last 7 days, and never past `maxHours` (12 at most) after it was due, nor past `latest`. Null: it is bought now. So is a batch on a
 * chain with less than a day of samples or no reading of the last half hour (gasStanding): what is not known is not waited for.
 * `read`: the driver's own last reading, which decides when it is newer than the last sample kept.
 */
export function gasWait(
  samples: GasSample[],
  o: { now: number; since: number; maxHours: number; latest?: number | null; read?: { at: number; gwei: number } | null },
): GasWait | null {
  const hours = Math.min(MAX_GAS_WAIT_HOURS, o.maxHours);
  if (!(hours > 0)) return null;
  // A start in the future is a clock that was set back: the wait counts from now, so it still ends.
  const until = Math.min(Math.min(o.since, o.now) + hours * 3_600_000, o.latest ?? Number.POSITIVE_INFINITY);
  if (until <= o.now) return null;
  const last = samples.at(-1);
  const readS = o.read ? Math.floor(o.read.at / 1000) : 0;
  const newer = o.read && o.read.gwei > 0 && readS <= o.now / 1000 && (!last || readS > last[0]);
  const standing = gasStanding(newer ? [...samples, [readS, o.read!.gwei]] : samples, Math.floor(o.now / 1000));
  if (!standing || !(standing.gwei > standing.medianGwei)) return null;
  return { until, gwei: standing.gwei, lineGwei: standing.medianGwei };
}

/** What a lane says while it waits. */
export const gasWaitReason = (chain: ChainKey, w: GasWait): string =>
  `Waiting for a cheaper network fee on ${CHAINS[chain].name}: ${gweiText(w.gwei)} gwei now; it buys at ${gweiText(w.lineGwei)} or lower, or at ${new Date(w.until).toISOString().slice(0, 16).replace("T", " ")} UTC at the latest`;

const gweiText = (g: number): string => (g >= 10 ? g.toFixed(0) : g >= 1 ? g.toFixed(1) : g.toFixed(2));

/** The advice for one chain, or null when the fee is not in the dearest quarter. `onClock`: the strategy buys by a calendar already. */
export function gasAdviceFor(chain: ChainKey, samples: GasSample[], nowS: number, onClock: boolean): GasAdvice | null {
  const standing = gasStanding(samples, nowS);
  if (!standing?.dear) return null;
  const hours = `${DEAR_HOURS.from}:00-${DEAR_HOURS.to}:00 UTC`;
  const nextAction =
    standing.dearHoursRatio === null
      ? "Nothing has to be done: a batch buys within the strategy's fee limit, and a later one may fit more tokens"
      : onClock
        ? `Over these 7 days the fee of ${hours} was ${standing.dearHoursRatio.toFixed(1)} times that of the other hours: run times outside them buy more tokens with a small batch`
        : `Over these 7 days the fee of ${hours} was ${standing.dearHoursRatio.toFixed(1)} times that of the other hours: a calendar schedule with run times outside them buys more tokens with a small batch`;
  return {
    chain,
    baseFeeGwei: standing.gwei,
    medianGwei: standing.medianGwei,
    message: `The network fee on ${chain} is in the dearest quarter of the last 7 days: ${gweiText(standing.gwei)} gwei now, ${gweiText(standing.medianGwei)} as a rule. A small batch buys fewer tokens at it`,
    nextAction,
  };
}

export const gasSamples = (store: Store, chain: ChainKey): GasSample[] => store.getKv<GasSample[]>(historyKey(chain)) ?? [];

/**
 * Keeps the base fee each driver read last, when it is newer than the last sample by 10 minutes. No request is made for it: a
 * driver nobody asked for a fee has nothing new, and that stretch stays without samples.
 */
export function recordBaseFees(store: Store, chains: ChainRegistry): void {
  for (const chain of GAS_HISTORY_CHAINS) {
    if (!chains.enabled(chain)) continue;
    const read = chains.get(chain).lastBaseFee?.();
    if (!read) continue;
    const before = gasSamples(store, chain);
    const after = withSample(before, Math.floor(read.at / 1000), Number(read.wei) / 1e9);
    if (after !== before) store.setKv(historyKey(chain), after);
  }
}

/** The advice of the chains a strategy buys on. */
export function gasAdvice(store: Store, chains: readonly ChainKey[], onClock: boolean, now = Date.now()): GasAdvice[] {
  return GAS_HISTORY_CHAINS.filter((c) => chains.includes(c)).flatMap((c) => gasAdviceFor(c, gasSamples(store, c), Math.floor(now / 1000), onClock) ?? []);
}
