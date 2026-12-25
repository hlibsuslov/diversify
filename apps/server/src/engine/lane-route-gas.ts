import { LANE_RUNNABLE, laneCoinAddress, laneRoutes, type ChainKey, type LaneGasNow, type LaneRoute } from "@diversify/shared";
import { originGas, type OriginGasDeps } from "./lane-gas.ts";

/**
 * The network fees the lane route model is priced at (packages/shared/src/lane-routes.ts): the engine's own estimate of a send, an
 * approval and a deposit on each chain, as the funder reads it for a quote's check (lane-gas.ts, through the driver's fee cache).
 *
 * Nothing runs on a timer. A chain is read when routes are asked for and its last reading is older than GAS_READ_EVERY_MS (after a
 * read that failed, its last try older than GAS_RETRY_MS), so a strategy with nothing owed reads nothing. Callers that ask while a read
 * runs share it. A caller waits GAS_READ_WAIT_MS at most; an answer that comes later is kept for the next one.
 *
 * The model counts the highest reading of the last GAS_HELD_MS:
 * - a fall counts only once it has lasted that long, so a dip of a few blocks makes no sum "big enough" and asks nobody for a quote
 *   that the fee, back up, would refuse;
 * - a rise counts at once (the quote would be refused anyway) and is forgotten that long after it ends.
 * When the chain can't be read, its last reading stands for GAS_LAST_USED_MS: an hour-old fee is a better guess than the measured
 * day's. Past that, or with no reading at all, the model falls back to its measured day; the funder, which reads the fee itself before
 * it asks, waits without a quote either way.
 */
export const GAS_READ_EVERY_MS = 5 * 60_000;
export const GAS_RETRY_MS = 30_000;
export const GAS_HELD_MS = 15 * 60_000;
export const GAS_LAST_USED_MS = 60 * 60_000;
/** A node that doesn't answer in this time is not waited for: the model keeps what it has, and takes the answer when it comes. */
export const GAS_READ_WAIT_MS = 3_000;

interface Reading {
  at: number;
  sendUsd: number;
  originUsd: number;
}

interface Book {
  deps: OriginGasDeps;
  readings: Map<ChainKey, Reading[]>;
  /** When a chain may be read again: GAS_READ_EVERY_MS after a reading, GAS_RETRY_MS after a try without one. */
  nextAt: Map<ChainKey, number>;
  /** The read that runs now, and when it started. */
  reading: Map<ChainKey, { since: number; done: Promise<void> }>;
}

/** Per chain registry (one per application): what was read through it. */
const books = new WeakMap<object, Book>();

type Chains = { enabled(chain: ChainKey): boolean };

/**
 * Lets the route model of this application follow its chains' network fees, priced by `prices` (returned as it is). Without it the
 * model stays at its measured day. Called again, it forgets what was read.
 */
export function followRouteGas<P extends OriginGasDeps["prices"]>(chains: OriginGasDeps["chains"] & Chains, prices: P): P {
  books.set(chains, { deps: { chains, prices }, readings: new Map(), nextAt: new Map(), reading: new Map() });
  return prices;
}

/** One read, however long the node takes: its reading is kept whenever it comes. */
async function read(book: Book, chain: ChainKey, now: number): Promise<void> {
  const asset = laneCoinAddress(chain, "USDC") ?? laneCoinAddress(chain, "USDT");
  if (!asset) return;
  const gas = await originGas(book.deps, chain, asset);
  if (!gas || !(gas.depositUsd > 0)) return;
  // The last reading stays whatever its age: heldRouteGas decides how long it is used.
  const kept = (book.readings.get(chain) ?? []).filter((r) => now - r.at < GAS_HELD_MS).slice(-50);
  const last = (book.readings.get(chain) ?? []).at(-1);
  book.readings.set(chain, [...(kept.length === 0 && last ? [last] : kept), { at: now, sendUsd: gas.depositUsd, originUsd: gas.approvalUsd + gas.depositUsd }]);
  book.nextAt.set(chain, now + GAS_READ_EVERY_MS);
}

/** The read of this chain to wait for: the one that runs, or a new one when it is due. A read that has run too long is not waited for. */
function readOf(book: Book, chain: ChainKey, now: number): Promise<void> | null {
  const running = book.reading.get(chain);
  if (running && now - running.since < GAS_READ_WAIT_MS) return running.done;
  if (now < (book.nextAt.get(chain) ?? Number.NEGATIVE_INFINITY)) return null;
  book.nextAt.set(chain, now + GAS_RETRY_MS);
  const entry = {
    since: now,
    done: read(book, chain, now)
      .catch(() => undefined)
      .finally(() => {
        if (book.reading.get(chain) === entry) book.reading.delete(chain);
      }),
  };
  book.reading.set(chain, entry);
  return entry.done;
}

/**
 * Reads the fee of each of these chains that is due, and waits for the reads that run, GAS_READ_WAIT_MS at most. Never throws.
 */
export async function readRouteGas(chains: Chains, of: readonly ChainKey[], now = Date.now()): Promise<void> {
  const book = books.get(chains);
  if (!book) return;
  const reads = [...new Set(of)].filter((chain) => chains.enabled(chain)).flatMap((chain) => readOf(book, chain, now) ?? []);
  if (reads.length === 0) return;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, GAS_READ_WAIT_MS);
    timer.unref?.();
  });
  await Promise.race([Promise.all(reads), late]);
  clearTimeout(timer);
}

/**
 * What the model counts now: per chain the highest reading of the last GAS_HELD_MS, or, with none, the last reading while it is
 * younger than GAS_LAST_USED_MS; a chain with neither is left out. Reads nothing.
 */
export function heldRouteGas(chains: Chains, now = Date.now()): LaneGasNow {
  const out: LaneGasNow = {};
  for (const [chain, readings] of books.get(chains)?.readings ?? []) {
    const recent = readings.filter((r) => now - r.at < GAS_HELD_MS);
    const last = readings.at(-1);
    const counted = recent.length > 0 ? recent : last && now - last.at < GAS_LAST_USED_MS ? [last] : [];
    if (counted.length === 0) continue;
    out[chain] = { sendUsd: Math.max(...counted.map((r) => r.sendUsd)), originUsd: Math.max(...counted.map((r) => r.originUsd)) };
  }
  return out;
}

/** The routes this engine can price and run, at the network fees held now. Reads nothing: for code that must not wait. */
export function laneRoutesHeld(chains: Chains, now = Date.now()): LaneRoute[] {
  return laneRoutes((chain) => chains.enabled(chain), LANE_RUNNABLE, { gas: heldRouteGas(chains, now) });
}

/** The same, after reading the fees of the chains named where their reading is due. */
export async function laneRoutesNow(chains: Chains, of: readonly ChainKey[], now = Date.now()): Promise<LaneRoute[]> {
  await readRouteGas(chains, of, now);
  return laneRoutesHeld(chains, now);
}
