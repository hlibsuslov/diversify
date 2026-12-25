import { CHAINS, CHAIN_STABLES, type ChainKey } from "./chains.ts";
import { StableCoin, type LaneAsset, type LaneRoute, type LaneRouteProvider } from "./lanes.ts";

/**
 * What moving stablecoins between this installation's chains costs, as a fixed part and a share (packages/shared/src/lanes.ts).
 *
 * The numbers are a model for previews and for deciding when a waiting share is big enough to ask for a quote, never for building a
 * transaction: a lane transfer is always re-quoted right before it is signed, and refused when the fresh quote is over the limit.
 * The model sets no amount and raises no limit.
 *
 * It is held as facts, each with its date (docs/CHAIN_LANES.md, "Measured costs"), not as one fit per pair:
 * - Relay's price list: a flat $0.02 and a service fee per direction, in basis points. Read from quotes on 2026-12-17 and again on
 *   2026-12-24: the same to 0.1 bps on every pair.
 * - Network fees of both sides, which move with the chain's gas price: given by the caller as what a send of a stablecoin costs there
 *   now (`LaneGas`), and scaled from the day they were measured. Unknown: the measured day's figure.
 * - The price between USDT and USDC, which moves by the day (`CoinPrice`).
 * Fixtures: apps/server/test/fixtures/relay-quotes-2026-12-17.jsonl and -12-24.jsonl; the test that holds the model against both is
 * apps/server/test/lanes/route-model.test.ts.
 */
export const MEASURED_AT = "2026-12-24";

/** What a chain's network fee is now, USD, by the engine's own estimate at the standard level. */
export interface LaneGas {
  /** One send of a stablecoin (an ERC-20 or SPL transfer). */
  sendUsd: number;
  /** The transactions of a lane transfer that leave the chain: the approval, where the chain has one, and the deposit. */
  originUsd?: number;
}
export type LaneGasNow = Partial<Record<ChainKey, LaneGas>>;

/** What a dollar of one coin costs in the other beyond a dollar, basis points; negative: it is bought at a discount. */
export interface CoinPrice {
  asOf: string;
  usdtToUsdcBps: number;
  usdcToUsdtBps: number;
}

/**
 * Inside Relay's quotes of 2026-12-24 (fixture; in − out − Relay's fees, $10 to $1,000): USDT to USDC +5.0 to +5.4, USDC to USDT −2.7
 * to −3.1. On 2026-12-17 it was +9.3 and −7.1: it moves by several basis points in a week.
 */
export const COIN_PRICE: CoinPrice = { asOf: "2026-12-24", usdtToUsdcBps: 5.2, usdcToUsdtBps: -2.8 };

export interface LaneRouteFacts {
  gas?: LaneGasNow;
  coinPrice?: CoinPrice;
}

/**
 * Network fees on the day they were measured, USD, beside what a send of a stablecoin cost on the chain that day (`sendUsd`): the
 * model scales the others by today's send.
 * - originUsd: the approval and the deposit as Relay's quotes of 2026-12-24 counted them (USDC rows: Relay's figure for an Ethereum
 *   USDT deposit carried no gas limit and is too low). Ethereum $0.0145 to $0.0205, BNB Smart Chain $0.0017 to $0.0025, Solana $0.0006.
 * - destinationUsd: the solver's fill, `relayerGasUsd` of the same quotes. Ethereum $0.0084 to $0.0185, BNB Smart Chain $0.0015 to
 *   $0.0020, Solana $0.0001 (USDT) to $0.0026 (USDC).
 * - swapUsd: the approval and the swap of Relay's same-chain quotes, measured on 2026-12-17 only and scaled to this day's gas.
 * - sendUsd: Ethereum 65,000 gas at 0.0685 gwei (eth_gasPrice 0.067 to 0.070 during the run) and ETH $1,560; BNB Smart Chain 65,000
 *   gas at its minimum of 0.05 gwei and BNB $463 (its node was not reachable that day); Solana 5,800 lamports at SOL $61.
 */
const GAS_AT_MEASURE = {
  ethereum: { sendUsd: 0.00695, originUsd: 0.0172, destinationUsd: 0.0137, swapUsd: 0.105 },
  bsc: { sendUsd: 0.0015, originUsd: 0.0022, destinationUsd: 0.0017, swapUsd: 0.0107 },
  solana: { sendUsd: 0.00035, originUsd: 0.0006, destinationUsd: 0.0011, swapUsd: 0.0005 },
} satisfies Partial<Record<ChainKey, Required<LaneGas> & { destinationUsd: number; swapUsd: number }>>;

/** The chains the model has routes between: those whose network fees were measured. */
type RelayChain = keyof typeof GAS_AT_MEASURE;
const RELAY_CHAINS = Object.keys(GAS_AT_MEASURE) as RelayChain[];
const isRelayChain = (chain: ChainKey): chain is RelayChain => chain in GAS_AT_MEASURE;

/** Relay's execution fee, on every quote (docs.relay.link/references/api/api_core_concepts/fees, read 2026-12-24). */
const RELAY_FLAT_USD = 0.02;
/** Another coin on arrival: Relay's 0.01% stablecoin swap fee (same page; in every quote of both fixtures). */
const RELAY_SWAP_BPS = 1;

/**
 * Relay's service fee by direction and the coin sent, basis points: the slope of `relayerServiceUsd` between $10 and $1,000 in the
 * quotes of 2026-12-24, equal to those of 2026-12-17 within 0.1 bps. It is Relay's own charge (its docs call it the solver's
 * rebalancing cost), not the price between the coins, and a transfer of the same coin pays it too.
 */
const RELAY_SERVICE_BPS: Record<`${RelayChain}>${RelayChain}`, Record<StableCoin, number> | undefined> = {
  "ethereum>bsc": { USDT: 7, USDC: 7 },
  "bsc>ethereum": { USDT: 10, USDC: 10 },
  "bsc>solana": { USDT: 12, USDC: 12 },
  "solana>bsc": { USDT: 11, USDC: 8.25 },
  "ethereum>solana": { USDT: 3, USDC: 3 },
  "solana>ethereum": { USDT: 5, USDC: 0.8 },
  "ethereum>ethereum": undefined,
  "bsc>bsc": undefined,
  "solana>solana": undefined,
};

/** Typical seconds until Relay's fill, from the quotes' own `timeEstimate` (both fixtures); a swap on one chain: one block. */
const RELAY_TIME_SEC: Record<`${RelayChain}>${RelayChain}`, number> = {
  "ethereum>bsc": 1,
  "bsc>ethereum": 4,
  "bsc>solana": 1,
  "solana>bsc": 1,
  "ethereum>solana": 1,
  "solana>ethereum": 4,
  "ethereum>ethereum": 12,
  "bsc>bsc": 0.45,
  "solana>solana": 0,
};

/** A route's cost taken apart; `priceBps` keeps its sign. */
export interface LaneRouteParts {
  /** Relay's flat fee; 0 for a swap on one chain. */
  flatUsd: number;
  /** The network fee the source wallet pays: the larger of Relay's figure and the engine's own, as the quote's check counts it. */
  originUsd: number;
  /** The solver's network fee on the destination, inside what Relay keeps. */
  destinationUsd: number;
  serviceBps: number;
  priceBps: number;
  /** What the fee limit must leave free beside the cost for the transfer to be signed (engine/lane-gas.ts, signingRoom). */
  roomUsd: number;
  timeSec: number;
}

const priceBpsOf = (from: StableCoin, to: StableCoin, price: CoinPrice): number =>
  from === to ? 0 : from === "USDT" ? price.usdtToUsdcBps : price.usdcToUsdtBps;

/**
 * What Relay's route between two stablecoins is made of at these network fees and this price between the coins; null where Relay has
 * no such route in the model. A pair on one chain is Relay's same-chain swap, a stand-in for one DEX swap.
 */
export function relayRouteParts(from: LaneAsset, to: LaneAsset, facts: LaneRouteFacts = {}): LaneRouteParts | null {
  if (!isRelayChain(from.chain) || !isRelayChain(to.chain) || (from.chain === to.chain && from.coin === to.coin)) return null;
  const scale = (chain: RelayChain) => (facts.gas?.[chain]?.sendUsd ?? GAS_AT_MEASURE[chain].sendUsd) / GAS_AT_MEASURE[chain].sendUsd;
  const pair = `${from.chain}>${to.chain}` as const;
  const priceBps = priceBpsOf(from.coin, to.coin, facts.coinPrice ?? COIN_PRICE);
  const timeSec = RELAY_TIME_SEC[pair];
  if (from.chain === to.chain) {
    const swapUsd = GAS_AT_MEASURE[from.chain].swapUsd * scale(from.chain);
    return { flatUsd: 0, originUsd: swapUsd, destinationUsd: 0, serviceBps: RELAY_SWAP_BPS, priceBps, roomUsd: 0, timeSec };
  }
  const service = RELAY_SERVICE_BPS[pair];
  if (!service) return null;
  const quoted = GAS_AT_MEASURE[from.chain].originUsd * scale(from.chain);
  const own = facts.gas?.[from.chain]?.originUsd ?? quoted;
  const originUsd = Math.max(quoted, own);
  // Signed only while the limit has room for this many times the engine's own estimate, whatever Relay counted.
  const roomUsd = Math.max(0, (CHAINS[from.chain].signingRoom ?? 1) * own - originUsd);
  return {
    flatUsd: RELAY_FLAT_USD,
    originUsd,
    destinationUsd: GAS_AT_MEASURE[to.chain].destinationUsd * scale(to.chain),
    serviceBps: service[from.coin] + (from.coin === to.coin ? 0 : RELAY_SWAP_BPS),
    priceBps,
    roomUsd,
    timeSec,
  };
}

/** What a quote of this size is expected to cost on the route, the day's price between the coins counted as it is (gain or loss). */
export function routePartsCostUsd(p: LaneRouteParts, usd: number): number {
  return p.flatUsd + p.originUsd + p.destinationUsd + (usd * (p.serviceBps + p.priceBps)) / 10_000;
}

/**
 * USDC by CCTP, standard transfer: no protocol fee (Circle's fee API, read 2026-12-24). Fixed, in sends of the chain: on Ethereum an
 * exact approval and the burn (about 175k gas) or the mint (about 150k gas); on Solana one transaction, and a burn there also locks
 * the rent of its event account for five days (0.0014317 SOL for 428 bytes, getMinimumBalanceForRentExemption on 2026-12-24), which
 * this engine has no step to take back. Time: Circle's finality page (Ethereum 15 to 19 minutes; Solana about 17 to 25 seconds).
 */
const CCTP: { from: RelayChain; to: RelayChain; sends: Partial<Record<RelayChain, number>>; timeSec: number }[] = [
  { from: "ethereum", to: "solana", sends: { ethereum: 175 / 65, solana: 1 }, timeSec: 1_000 },
  { from: "solana", to: "ethereum", sends: { solana: 1 + 1_431_700 / 5_800, ethereum: 150 / 65 }, timeSec: 25 },
];

const PLAN_ONLY: Record<Exclude<LaneRouteProvider, "local_swap">, string> = {
  cctp: "Solana legs of CCTP are plan-only on this engine (docs/CROSS_CHAIN.md)",
  relay: "Relay transfers are not turned on in this engine",
};

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** The providers the lane funder moves money with (engine/lane-funder.ts): what a preview may call executable. */
export const LANE_RUNNABLE: ReadonlySet<LaneRouteProvider> = new Set(["relay"]);

/**
 * Every route between the stablecoins of the enabled chains, priced at these network fees (`facts.gas`; the measured day's where a
 * chain's are not given). A same-chain swap runs on this engine (a manual buy of the other coin); a route between chains runs when
 * its provider is in `runnable` (the engine has an adapter for it: Relay, in the lane funder), and is only priced otherwise, saying why.
 *
 * A route's share never counts on a gain: a coin that is bought at a discount today adds nothing, since the price between the coins
 * moves by more than that in a week and a route that counted on it would ask for quotes that can't pass.
 */
export function laneRoutes(
  enabled: (chain: ChainKey) => boolean,
  runnable: ReadonlySet<LaneRouteProvider> = new Set(),
  facts: LaneRouteFacts = {},
): LaneRoute[] {
  const out: LaneRoute[] = [];
  const stable = (a: LaneAsset) => CHAIN_STABLES[a.chain].some((s) => s.symbol === a.coin);
  const push = (
    via: Exclude<LaneRouteProvider, "local_swap">,
    from: LaneAsset,
    to: LaneAsset,
    cost: Pick<LaneRoute, "fixedUsd" | "bps" | "timeSec" | "roomUsd">,
  ) => {
    if (!enabled(from.chain) || !enabled(to.chain) || !stable(from) || !stable(to)) return;
    const local = from.chain === to.chain;
    const executable = local || runnable.has(via);
    out.push({
      from,
      to,
      provider: local ? "local_swap" : via,
      ...cost,
      executable,
      reason: executable ? null : PLAN_ONLY[via],
      basis: "measured",
      asOf: MEASURED_AT,
    });
  };
  const assets = RELAY_CHAINS.flatMap((chain) => StableCoin.options.map((coin) => ({ chain, coin })));
  for (const from of assets) {
    for (const to of assets) {
      const p = relayRouteParts(from, to, facts);
      if (!p) continue;
      push("relay", from, to, {
        fixedUsd: round4(p.flatUsd + p.originUsd + p.destinationUsd),
        bps: round4(p.serviceBps + Math.max(0, p.priceBps)),
        timeSec: p.timeSec,
        ...(p.roomUsd > 0 && { roomUsd: round4(p.roomUsd) }),
      });
    }
  }
  for (const c of CCTP) {
    const sendUsd = (chain: RelayChain) => facts.gas?.[chain]?.sendUsd ?? GAS_AT_MEASURE[chain].sendUsd;
    const fixedUsd = RELAY_CHAINS.reduce((sum, chain) => sum + (c.sends[chain] ?? 0) * sendUsd(chain), 0);
    push("cctp", { chain: c.from, coin: "USDC" }, { chain: c.to, coin: "USDC" }, { fixedUsd: round4(fixedUsd), bps: 0, timeSec: c.timeSec });
  }
  return out;
}
