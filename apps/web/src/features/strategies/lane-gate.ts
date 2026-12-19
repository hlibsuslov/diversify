import { CASH, itemChain, type Basket, type ChainKey, type Settings, type StrategyLane } from "@diversify/shared";

/**
 * Whether money owed between a strategy's chains may start moving, and if not, what holds it: off (bridging), lanesOff (the global
 * `autoLanes`), stopped (the emergency stop), strategyOff (the strategy's own switch, ADR 0005), inactive (the strategy is paused or closed: the funder funds active strategies only). The
 * server's order (`startBlocker`, then the strategy's lifecycle, engine/lane-funder.ts), without the vault, which the panel reports on its
 * own. `paper`: every move is simulated (paper trading, or live trading not allowed by the server). `live`: real moves may start; the
 * server still decides per transfer (money of a simulated deposit moves on paper).
 */
export type LaneMoveGate = "off" | "lanesOff" | "stopped" | "strategyOff" | "inactive" | "paper" | "live";

export function laneMoveGate(
  s: Pick<Settings, "crossChain" | "killSwitch" | "tradingMode" | "liveAllowedByEnv">,
  active: boolean,
  strategyOn = true,
): LaneMoveGate {
  if (!s.crossChain.enabled) return "off";
  if (!s.crossChain.autoLanes) return "lanesOff";
  if (s.killSwitch) return "stopped";
  if (!strategyOn) return "strategyOff";
  if (!active) return "inactive";
  return s.tradingMode === "live" && s.liveAllowedByEnv ? "live" : "paper";
}

/** One lane of a strategy as the basket places it: its share of the basket (bps, cash left out), its tokens there, its wallet. */
export interface LaneRow {
  chain: ChainKey;
  bps: number;
  tokens: string[];
  address: string;
}

/**
 * The strategy's lanes in its own order (primary first), each with what the active basket puts on its chain. A lane whose chain left
 * the basket keeps its row at 0%: its wallet still exists and may hold money. Empty for a strategy on one chain or an unknown basket.
 */
export function laneRows(lanes: readonly StrategyLane[], basket: Basket | undefined): LaneRow[] {
  if (!basket) return [];
  return lanes.map((lane) => {
    const items = basket.items.filter((i) => i.token !== CASH && itemChain(i, basket) === lane.chain);
    return {
      chain: lane.chain,
      bps: items.reduce((sum, i) => sum + i.weightBps, 0),
      tokens: items.map((i) => i.token),
      address: lane.address,
    };
  });
}
