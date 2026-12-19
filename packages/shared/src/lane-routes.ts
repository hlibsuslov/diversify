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

/**
 * Fitted Relay costs, `from>to`, from quotes at $10 and $1,000 (origin network fee included). A negative share (the coin bought
 * at a premium that day) is kept as 0: the model never counts on a gain. The share is mostly the price between the coins (USDT
 * was 7 to 10 bps under USDC that day, BNB Smart Chain's USDT a little more), not a fee: same-token bridging has none.
 */
const RELAY: Partial<Record<`${Key}>${Key}`, Fit>> = {
  "bsc.USDC>bsc.USDT": { fixedUsd: 0.01, bps: 0.0, timeSec: 0.45 },
  "bsc.USDC>ethereum.USDC": { fixedUsd: 0.0643, bps: 9.93, timeSec: 3 },
  "bsc.USDC>ethereum.USDT": { fixedUsd: 0.0611, bps: 3.86, timeSec: 3 },
  "bsc.USDC>solana.USDC": { fixedUsd: 0.0221, bps: 12.0, timeSec: 1 },
  "bsc.USDC>solana.USDT": { fixedUsd: 0.0222, bps: 5.91, timeSec: 1 },
  "bsc.USDT>bsc.USDC": { fixedUsd: 0.0109, bps: 9.01, timeSec: 0.45 },
  "bsc.USDT>ethereum.USDC": { fixedUsd: 0.0598, bps: 20.24, timeSec: 4.5 },
  "bsc.USDT>ethereum.USDT": { fixedUsd: 0.0568, bps: 10.0, timeSec: 4.5 },
  "bsc.USDT>solana.USDC": { fixedUsd: 0.0222, bps: 22.24, timeSec: 1 },
  "bsc.USDT>solana.USDT": { fixedUsd: 0.0218, bps: 12.0, timeSec: 1 },
  "ethereum.USDC>bsc.USDC": { fixedUsd: 0.0655, bps: 7.06, timeSec: 1 },
  "ethereum.USDC>bsc.USDT": { fixedUsd: 0.0647, bps: 0.99, timeSec: 1 },
  "ethereum.USDC>ethereum.USDT": { fixedUsd: 0.2459, bps: 0.0, timeSec: 12 },
  "ethereum.USDC>solana.USDC": { fixedUsd: 0.0641, bps: 3.03, timeSec: 1 },
  "ethereum.USDC>solana.USDT": { fixedUsd: 0.0639, bps: 0.0, timeSec: 1 },
  "ethereum.USDT>bsc.USDC": { fixedUsd: 0.0638, bps: 17.27, timeSec: 1 },
  "ethereum.USDT>bsc.USDT": { fixedUsd: 0.0691, bps: 7.0, timeSec: 1 },
  "ethereum.USDT>ethereum.USDC": { fixedUsd: 0.2822, bps: 9.38, timeSec: 12 },
  "ethereum.USDT>solana.USDC": { fixedUsd: 0.0643, bps: 13.29, timeSec: 1 },
  "ethereum.USDT>solana.USDT": { fixedUsd: 0.0642, bps: 3.01, timeSec: 1 },
  "solana.USDC>bsc.USDC": { fixedUsd: 0.0217, bps: 8.26, timeSec: 1 },
  "solana.USDC>bsc.USDT": { fixedUsd: 0.0215, bps: 2.18, timeSec: 1 },
  "solana.USDC>ethereum.USDC": { fixedUsd: 0.06, bps: 0.91, timeSec: 4 },
  "solana.USDC>ethereum.USDT": { fixedUsd: 0.0577, bps: 0.0, timeSec: 4 },
  "solana.USDC>solana.USDT": { fixedUsd: 0.0009, bps: 0.0, timeSec: 0 },
  "solana.USDT>bsc.USDC": { fixedUsd: 0.0229, bps: 21.22, timeSec: 1 },
  "solana.USDT>bsc.USDT": { fixedUsd: 0.0226, bps: 11.0, timeSec: 1 },
  "solana.USDT>ethereum.USDC": { fixedUsd: 0.0611, bps: 15.2, timeSec: 4 },
  "solana.USDT>ethereum.USDT": { fixedUsd: 0.0588, bps: 4.97, timeSec: 4 },
  "solana.USDT>solana.USDC": { fixedUsd: 0.0002, bps: 9.0, timeSec: 0 },
};

/**
 * USDC by CCTP, standard transfer: no protocol fee. Fixed: on Ethereum an exact approval and the burn (about 175k gas) or the mint
 * (about 150k gas) at the gas price Relay's quotes implied (about $0.38 per million gas); on Solana a few thousand lamports.
 * Time: Circle's published attestation (Ethereum finality about 16 minutes; Solana about 25 seconds).
 */
const CCTP: Partial<Record<`${Key}>${Key}`, Fit>> = {
  "ethereum.USDC>solana.USDC": { fixedUsd: 0.07, bps: 0, timeSec: 1_000 },
  "solana.USDC>ethereum.USDC": { fixedUsd: 0.06, bps: 0, timeSec: 25 },
};

const PLAN_ONLY: Record<Exclude<LaneRouteProvider, "local_swap">, string> = {
  cctp: "Solana legs of CCTP are plan-only on this engine (docs/CROSS_CHAIN.md)",
  relay: "Relay transfers are not turned on in this engine",
};

function parse(k: string): { chain: ChainKey; coin: StableCoin } {
  const [chain, coin] = k.split(".") as [ChainKey, StableCoin];
  return { chain, coin };
}

/** The providers the lane funder moves money with (engine/lane-funder.ts): what a preview may call executable. */
export const LANE_RUNNABLE: ReadonlySet<LaneRouteProvider> = new Set(["relay"]);

/**
 * Every route between the stablecoins of the enabled chains. A same-chain swap runs on this engine (a manual buy of the other
 * coin); a route between chains runs when its provider is in `runnable` (the engine has an adapter for it: Relay, in the lane
 * funder), and is only priced otherwise, saying why.
 */
export function laneRoutes(enabled: (chain: ChainKey) => boolean, runnable: ReadonlySet<LaneRouteProvider> = new Set()): LaneRoute[] {
  const out: LaneRoute[] = [];
  const push = (via: Exclude<LaneRouteProvider, "local_swap">, pair: string, fit: Fit) => {
    const [a, b] = pair.split(">") as [string, string];
    const from = parse(a);
    const to = parse(b);
    if (!enabled(from.chain) || !enabled(to.chain)) return;
    if (!CHAIN_STABLES[from.chain].some((s) => s.symbol === from.coin) || !CHAIN_STABLES[to.chain].some((s) => s.symbol === to.coin)) return;
    const local = from.chain === to.chain;
    const executable = local || runnable.has(via);
    out.push({
      from,
      to,
      provider: local ? "local_swap" : via,
      ...fit,
      executable,
      reason: executable ? null : PLAN_ONLY[via],
      basis: "measured",
      asOf: MEASURED_AT,
    });
  };
  for (const [pair, fit] of Object.entries(RELAY)) if (fit) push("relay", pair, fit);
  for (const [pair, fit] of Object.entries(CCTP)) if (fit) push("cctp", pair, fit);
  return out;
}
