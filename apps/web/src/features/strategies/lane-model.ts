import { CHAINS, itemChain, type Basket, type ChainKey, type LaneWait, type StrategyLane } from "@diversify/shared";

/** The lanes that are paid to one address: an EVM wallet can be the same address on Ethereum and BNB Smart Chain, or a different one. */
export interface DepositGroup {
  address: string;
  lanes: StrategyLane[];
}

const sameAddress = (a: string, b: string, chain: ChainKey) => (CHAINS[chain].kind === "evm" ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Lanes with the same address are one entry (one place to send to); different addresses stay apart, in the order the lanes come. */
export function depositGroups(lanes: readonly StrategyLane[]): DepositGroup[] {
  const groups: DepositGroup[] = [];
  for (const lane of lanes) {
    const group = groups.find((g) => sameAddress(g.address, lane.address, lane.chain) && CHAINS[g.lanes[0]!.chain].kind === CHAINS[lane.chain].kind);
    if (group) group.lanes.push(lane);
    else groups.push({ address: lane.address, lanes: [lane] });
  }
  return groups;
}

/** The chains of a group as one label: "Ethereum · BNB Smart Chain". */
export const groupLabel = (group: DepositGroup): string => group.lanes.map((l) => CHAINS[l.chain].name).join(" · ");

/** How many distinct tokens the baskets list on each chain: what each lane has to open accounts or fees for. */
export function tokensPerChain(baskets: readonly Basket[]): Map<ChainKey, number> {
  const seen = new Map<ChainKey, Set<string>>();
  for (const basket of baskets)
    for (const item of basket.items) {
      if (item.token === "cash") continue;
      const chain = itemChain(item, basket);
      seen.set(chain, (seen.get(chain) ?? new Set()).add(item.token.toLowerCase()));
    }
  return new Map([...seen].map(([chain, tokens]) => [chain, tokens.size]));
}

/** Where money owed to a lane stands: no route ever moves it within the limit, it is big enough to move, or it waits for a minimum. */
export function owedStatus(wait: Pick<LaneWait, "usd" | "minTransferUsd">): "never" | "ready" | "waits" {
  if (wait.minTransferUsd === null) return "never";
  return wait.usd >= wait.minTransferUsd ? "ready" : "waits";
}
