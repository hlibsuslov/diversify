import { LANE_RUNNABLE, laneCoinAddress, laneRoutes, type ChainKey, type LaneGasNow, type LaneRoute } from "@diversify/shared";
import { originGas, type OriginGasDeps } from "./lane-gas.ts";

/**
 * The network fees the lane route model is priced at (packages/shared/src/lane-routes.ts): the engine's own estimate of a send, an
 * approval and a deposit on each chain, as the funder reads it for a quote's check (lane-gas.ts, through the driver's fee cache).
 *
 * Nothing runs on a timer. A chain is read when routes are asked for and its last reading is older than GAS_READ_EVERY_MS, so a
 * strategy with nothing owed reads nothing. The model then counts the highest reading of the last GAS_HELD_MS:
 * - a fall counts only once it has lasted that long, so a dip of a few blocks makes no sum "big enough" and asks nobody for a quote
 *   that the fee, back up, would refuse;
 * - a rise counts at once (the quote would be refused anyway) and is forgotten that long after it ends, read again or not: a sum that
 *   was told a figure is never held to a stale spike.
 * With no reading (the fee or the coin's price can't be read) the model falls back to its measured day, and the funder, which reads
 * the fee itself before it asks, waits without a quote.
 */
export const GAS_READ_EVERY_MS = 5 * 60_000;
export const GAS_HELD_MS = 15 * 60_000;
/** A node that doesn't answer in this time is not waited for: the model keeps what it has. */
const GAS_READ_WAIT_MS = 3_000;

interface Reading {
  at: number;
  sendUsd: number;
  originUsd: number;
}

interface Book {
  deps: OriginGasDeps;
  readings: Map<ChainKey, Reading[]>;
  triedAt: Map<ChainKey, number>;
  reading: Map<ChainKey, Promise<void>>;
}

/** Per chain registry (one per application): what was read through it. */
const books = new WeakMap<object, Book>();

type Chains = { enabled(chain: ChainKey): boolean };

/**
 * Lets the route model of this application follow its chains' network fees, priced by `prices` (returned as it is). Without it the
 * model stays at its measured day. Called again, it forgets what was read.
 */
export function followRouteGas<P extends OriginGasDeps["prices"]>(chains: OriginGasDeps["chains"] & Chains, prices: P): P {
  books.set(chains, { deps: { chains, prices }, readings: new Map(), triedAt: new Map(), reading: new Map() });
  return prices;
}

async function read(book: Book, chain: ChainKey, now: number): Promise<void> {
  const asset = laneCoinAddress(chain, "USDC") ?? laneCoinAddress(chain, "USDT");
  if (!asset) return;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), GAS_READ_WAIT_MS);
    timer.unref?.();
  });
  const gas = await Promise.race([originGas(book.deps, chain, asset), late]);
  clearTimeout(timer);
  if (!gas || !(gas.depositUsd > 0)) return;
  const kept = (book.readings.get(chain) ?? []).filter((r) => now - r.at < GAS_HELD_MS);
  book.readings.set(chain, [...kept, { at: now, sendUsd: gas.depositUsd, originUsd: gas.approvalUsd + gas.depositUsd }]);
}

/** Reads the fee of each of these chains whose last reading (or try) is older than GAS_READ_EVERY_MS. Never throws. */
export async function readRouteGas(chains: Chains, of: readonly ChainKey[], now = Date.now()): Promise<void> {
  const book = books.get(chains);
  if (!book) return;
  const due = [...new Set(of)].filter((chain) => chains.enabled(chain) && now - (book.triedAt.get(chain) ?? Number.NEGATIVE_INFINITY) >= GAS_READ_EVERY_MS);
  await Promise.all(
    due.map((chain) => {
      const running = book.reading.get(chain);
      if (running) return running;
      book.triedAt.set(chain, now);
      const p = read(book, chain, now)
        .catch(() => undefined)
        .finally(() => book.reading.delete(chain));
      book.reading.set(chain, p);
      return p;
    }),
  );
}

/** What the model counts now: per chain the highest reading of the last GAS_HELD_MS; a chain with none is left out. Reads nothing. */
export function heldRouteGas(chains: Chains, now = Date.now()): LaneGasNow {
  const out: LaneGasNow = {};
  for (const [chain, readings] of books.get(chains)?.readings ?? []) {
    const recent = readings.filter((r) => now - r.at < GAS_HELD_MS);
    if (recent.length === 0) continue;
    out[chain] = { sendUsd: Math.max(...recent.map((r) => r.sendUsd)), originUsd: Math.max(...recent.map((r) => r.originUsd)) };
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
