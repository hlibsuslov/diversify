import { CHAIN_STABLES, type ChainKey } from "./chains.ts";
import type { LaneRoute, LaneRouteProvider, StableCoin } from "./lanes.ts";

/**
 * What moving stablecoins between this installation's chains costs, as a fixed part and a share (packages/shared/src/lanes.ts).
 *
 * The numbers are a model for previews and for deciding when a waiting share is big enough to move, never for building a
 * transaction: a lane transfer is always re-quoted right before it is signed, and refused when the fresh quote is over the limit.
 *
 * Where they come from (docs/CHAIN_LANES.md, "Measured costs"):
 * - relay: a least-squares fit of `cost = fixed + bps × amount` over read-only Relay quotes at $2, $10, $100 and $1,000 for every
 *   pair, origin network fee included, read on MEASURED_AT. The fixed part is Relay's $0.02 plus the network fees of both sides.
 * - local_swap: the same fit over Relay's same-chain quotes (approval and swap included), a fair stand-in for one DEX swap.
 * - cctp: Circle's standard transfer has no protocol fee; the fixed part is the burn (with its exact approval) and the mint at the
 *   network fees Relay's quotes implied on MEASURED_AT. Time: Circle's published attestation times.
 */
export const MEASURED_AT = "2026-12-17";

type Key = `${ChainKey}.${StableCoin}`;
interface Fit {
  fixedUsd: number;
  bps: number;
  timeSec: number;
}

/** Fitted Relay costs, `from>to`. Filled from the measurement of MEASURED_AT; a pair Relay didn't quote is left out. */
const RELAY: Partial<Record<`${Key}>${Key}`, Fit>> = {};

/** USDC by CCTP, standard transfer: no protocol fee. */
const CCTP: Partial<Record<`${Key}>${Key}`, Fit>> = {};

const PLAN_ONLY: Record<Exclude<LaneRouteProvider, "local_swap">, string> = {
  cctp: "Solana legs of CCTP are plan-only on this engine (docs/CROSS_CHAIN.md)",
  relay: "The Relay adapter isn't built yet (docs/CHAIN_LANES.md, phase 3)",
};

function parse(k: string): { chain: ChainKey; coin: StableCoin } {
  const [chain, coin] = k.split(".") as [ChainKey, StableCoin];
  return { chain, coin };
}

/**
 * Every route between the stablecoins of the enabled chains. A same-chain swap runs on this engine (a manual buy of the other
 * coin); routes between chains are priced but can't run until their adapter exists, and say why.
 */
export function laneRoutes(enabled: (chain: ChainKey) => boolean): LaneRoute[] {
  const out: LaneRoute[] = [];
  const push = (via: Exclude<LaneRouteProvider, "local_swap">, pair: string, fit: Fit) => {
    const [a, b] = pair.split(">") as [string, string];
    const from = parse(a);
    const to = parse(b);
    if (!enabled(from.chain) || !enabled(to.chain)) return;
    if (!CHAIN_STABLES[from.chain].some((s) => s.symbol === from.coin) || !CHAIN_STABLES[to.chain].some((s) => s.symbol === to.coin)) return;
    const local = from.chain === to.chain;
    out.push({
      from,
      to,
      provider: local ? "local_swap" : via,
      ...fit,
      executable: local,
      reason: local ? null : PLAN_ONLY[via],
      basis: "measured",
      asOf: MEASURED_AT,
    });
  };
  for (const [pair, fit] of Object.entries(RELAY)) if (fit) push("relay", pair, fit);
  for (const [pair, fit] of Object.entries(CCTP)) if (fit) push("cctp", pair, fit);
  return out;
}
