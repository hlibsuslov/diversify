import { z } from "zod";

/**
 * Where the time of one transaction (a buy, a forward) goes, measured by the executor (engine/step-timing.ts), in milliseconds.
 * Measurement only: nothing here changes the order, the retries or the signing of a transaction. Read it with docs/design/buy-speed.md.
 *
 * The phases (quote, simulate, sign, send, confirm) and the waits between steps (tick, retry) do not overlap, and with `other`
 * they add up to `total`. `pacing` and `rpcWait` are parts of the phases ("of which"), never added to them. `handoff` is before
 * `total`: from the moment the wallet was free (and the buy due) to its first step.
 */
export const StepTiming = z.object({
  /** Before the first step: the wallet was free and the buy due, the executor had not picked it up yet. */
  handoff: z.number().int().nonnegative(),
  /** Getting ready to sign: quotes, the swap build, balance and fee checks. */
  quote: z.number().int().nonnegative(),
  /** Of all phases: waiting for a turn at the DEX's rate limit (apps/server/src/chains/solana/jupiter-pace.ts). */
  pacing: z.number().int().nonnegative(),
  /**
   * Waiting at the Solana RPC pool (an endpoint cooling after HTTP 429, a retry round, the queue to an endpoint), mostly inside the
   * phases above and some in `other`. Approximate: a request shared by two steps counts for the one that started it.
   */
  rpcWait: z.number().int().nonnegative(),
  simulate: z.number().int().nonnegative(),
  sign: z.number().int().nonnegative(),
  /** Handing the signed transaction to the network, the first time and every re-send. */
  send: z.number().int().nonnegative(),
  /** Asking the chain whether a sent transaction landed. */
  confirm: z.number().int().nonnegative(),
  /** Between two steps, once the next was due: the executor's loop (the 1.5 s poll while a transaction is on the chain). */
  tick: z.number().int().nonnegative(),
  /**
   * Between two steps, before the next was due: a scheduled pause. A retry after an error or a rate limit, but also a stock buy
   * waiting for the market's open and the spacing of expiry checks, so one stock leg can add hours here.
   */
  retry: z.number().int().nonnegative(),
  /** The rest of `total`: the engine's own checks and writes. */
  other: z.number().int().nonnegative(),
  /** From the first step to the end. */
  total: z.number().int().nonnegative(),
});
export type StepTiming = z.infer<typeof StepTiming>;

export const STEP_TIMING_KEYS = Object.keys(StepTiming.shape) as (keyof StepTiming)[];

/** A batch's timing: the median of each field over its measured buys, and over the transfers that followed them. */
export const BatchTiming = z.object({
  buys: z.number().int(),
  buy: StepTiming.nullable(),
  forwards: z.number().int(),
  forward: StepTiming.nullable(),
});
export type BatchTiming = z.infer<typeof BatchTiming>;

/**
 * The gap between two Jupiter requests while its answers name no limit (apps/server/src/chains/solana/jupiter-pace.ts; they do name one,
 * 2026-12-22). Keyless access is 0.5 RPS and was seen to answer 429 at 1.2 s spacing; the free key tier is 1 RPS (https://developers.jup.ag/docs/portal/migration).
 */
export const JUPITER_MIN_INTERVAL_MS = { keyless: 2_100, keyed: 1_100 } as const;

/**
 * Seconds Jupiter's keyless limit alone takes to build the swaps of `buys` Solana buys: 5 at once, then one per interval ("Jupiter's
 * own limits" in docs/design/buy-speed.md, measured 2026-12-22). A batch of 30 waits about 50 s for it, whatever the chain does.
 */
export const keylessBuildSeconds = (buys: number): number => (Math.max(0, buys - 5) * JUPITER_MIN_INTERVAL_MS.keyless) / 1000;
/** From this many Solana tokens in a basket that wait is over half a minute, and the editor says so once. */
export const KEYLESS_SLOW_FROM = 20;

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
}

/** The median of every field; null for none. A median per field: the fields of the result need not add up. */
export function medianTiming(timings: readonly StepTiming[]): StepTiming | null {
  if (timings.length === 0) return null;
  return Object.fromEntries(STEP_TIMING_KEYS.map((k) => [k, median(timings.map((t) => t[k]))])) as StepTiming;
}

export function batchTiming(entries: readonly { kind: string; timing: StepTiming }[]): BatchTiming | null {
  const buys = entries.filter((e) => e.kind === "auto_buy").map((e) => e.timing);
  const forwards = entries.filter((e) => e.kind === "forward").map((e) => e.timing);
  if (buys.length + forwards.length === 0) return null;
  return { buys: buys.length, buy: medianTiming(buys), forwards: forwards.length, forward: medianTiming(forwards) };
}
