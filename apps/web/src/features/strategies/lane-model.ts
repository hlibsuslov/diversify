import {
  type LaneShare,
  addressFamily,
  basketChains,
  CHAINS,
  itemChain,
  type AddressFamily,
  type Basket,
  type ChainKey,
  type LaneWait,
  type Strategy,
  type StrategyLane,
  laneShares,
} from "@diversify/shared";
import type { BatchPreview } from "@/lib/types";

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

/** How a waiting sum is told: `off` while nothing may move it, `below` the smallest transfer, else waiting for what the reason names. */
export function owedKind(wait: Pick<LaneWait, "usd" | "minTransferUsd">, movesOn: boolean): "never" | "off" | "below" | "waiting" {
  if (!movesOn) return "off";
  const status = owedStatus(wait);
  return status === "never" ? "never" : status === "waits" ? "below" : "waiting";
}

/** What a chain's closed preview row says: how much is missing before it buys, else its batch, else whether it waits at all. */
export function laneRow(
  plan: Pick<BatchPreview, "legs" | "totalUsd" | "feeEstimateUsd" | "status">,
  potUsd: number,
  targetUsd: number | null,
): { kind: "short"; usd: number } | { kind: "batch"; usd: number | null; feeUsd: number | null; waiting: boolean } | { kind: "waiting" } | { kind: "nothing" } {
  if (targetUsd !== null && potUsd < targetUsd) return { kind: "short", usd: Math.round((targetUsd - potUsd) * 100) / 100 };
  const waiting = plan.status === "waiting";
  if (plan.legs.length > 0) return { kind: "batch", usd: plan.totalUsd, feeUsd: plan.feeEstimateUsd, waiting };
  return { kind: waiting ? "waiting" : "nothing" };
}

/** A stablecoin trades a little under $1 at times, and the engine values each send at its price: this much over the minimum. */
const UNDER_PAR = 1.005;

/**
 * What to send to each chain's own address when the strategy moves nothing: `usd` over the basket's token weights (the stablecoin
 * share follows each send), in cents that add up. A send under the minimum deposit is set aside for good (engine/dust.ts), so such
 * a part is never proposed: it is saved up and sent once in `every` deposits, `usd` then being that send.
 */
export function sendPlan(shares: readonly LaneShare[], usd: number, minDepositUsd: number | null): { chain: ChainKey; usd: number; every: number }[] {
  const total = shares.reduce((sum, s) => sum + s.bps, 0);
  if (!(usd > 0) || total <= 0) return [];
  const cents = Math.round(usd * 100);
  const parts = shares.map((s) => Math.floor((cents * s.bps) / total));
  const largest = shares.reduce((best, s, i) => (s.bps > shares[best]!.bps ? i : best), 0);
  parts[largest]! += cents - parts.reduce((sum, p) => sum + p, 0);
  const floor = minDepositUsd === null ? 0 : Math.ceil(minDepositUsd * UNDER_PAR * 100 - 1e-9);
  return shares.flatMap((s, i) => {
    const part = parts[i]!;
    if (part <= 0) return [];
    const every = Math.max(1, Math.ceil(floor / part));
    return [{ chain: s.chain, usd: (part * every) / 100, every }];
  });
}

/** The chains the strategy would buy on besides its own, over every basket it may buy. */
const otherChains = (s: Pick<Strategy, "chain" | "allocation">, baskets: readonly Basket[]): ChainKey[] => {
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds;
  return [...new Set(baskets.filter((b) => ids.includes(b.id)).flatMap((b) => laneShares(b).map((x) => x.chain)))].filter((c) => c !== s.chain);
};

/**
 * The chain a save would add to a strategy that has one: its stored switch for moves may be one the owner never saw, so the save
 * asks first. Null for a strategy already on several chains, a closed one, or a change that adds none.
 */
export function gainsChain(
  strategy: Pick<Strategy, "lanes" | "lifecycle" | "chain" | "allocation">,
  baskets: readonly Basket[],
  after: { strategy: Pick<Strategy, "chain" | "allocation">; baskets: readonly Basket[] },
): ChainKey | null {
  if (strategy.lanes.length > 0 || strategy.lifecycle === "closing" || strategy.lifecycle === "archived") return null;
  if (otherChains(strategy, baskets).length > 0) return null;
  return otherChains(after.strategy, after.baskets)[0] ?? null;
}

/** What one lane's batch is made of: its status, size, fee, buys and where they go (the preview's own fields). */
export type PlanData = Pick<BatchPreview, "status" | "waitingReason" | "blockingReasons" | "nextCheckAt" | "totalUsd" | "feeEstimateUsd" | "legs" | "delivery">;

/** A strategy's next batch chain by chain: one plan per lane, with the money owed to the lane. */
export interface PreviewSection {
  chain: ChainKey;
  plan: PlanData;
  owed: LaneWait[];
}

/**
 * The preview of a strategy with lanes as sections: its own chain's lane first (the preview's top level), then the others in the
 * order the server sends them. Empty for a strategy on one chain: its preview is one plan. The top level carries no `owed`, so what
 * is owed to the strategy's own chain is read from the strategy's state.
 */
export function previewSections(strategy: Pick<Strategy, "chain"> & { state: Pick<Strategy["state"], "lanes"> }, preview: BatchPreview): PreviewSection[] {
  if (!preview.lanes?.length) return [];
  const homeOwed = strategy.state.lanes.find((l) => l.chain === strategy.chain)?.owed ?? [];
  return [{ chain: strategy.chain, plan: preview, owed: homeOwed }, ...preview.lanes.map(({ chain, owed, ...plan }) => ({ chain, plan, owed }))];
}

/** One chain family a strategy buys on, with the chains of it: a forwarding strategy needs one address for each. */
export interface DeliveryFamily {
  family: AddressFamily;
  /** The chains of this family the baskets touch, the strategy's own chain first when it is of this family. */
  chains: ChainKey[];
  /** The strategy's own family: its address is the destination's `address`, the others' are in `family`. */
  own: boolean;
  /** No basket buys on it yet: the address may be given in advance, so that a token of this family can be added to a basket. */
  later?: true;
}

/**
 * The chain families a strategy on `home` buys on with these baskets, its own first. One entry (or none) for a basket on one family.
 * `ahead`: chains it keeps, or is asked for, an address on without buying there yet; their families come last.
 */
export function deliveryFamilies(home: ChainKey | undefined, baskets: readonly Basket[], ahead: readonly ChainKey[] = []): DeliveryFamily[] {
  if (!home) return [];
  const chains = [home];
  for (const basket of baskets) for (const chain of basketChains(basket)) if (!chains.includes(chain)) chains.push(chain);
  const out: DeliveryFamily[] = [];
  for (const chain of chains) {
    const family = addressFamily(chain);
    if (!family) continue;
    const found = out.find((f) => f.family === family);
    if (found) found.chains.push(chain);
    else out.push({ family, chains: [chain], own: family === addressFamily(home) });
  }
  const buying = out.length;
  for (const chain of ahead) {
    const family = addressFamily(chain);
    const found = out.findIndex((f) => f.family === family);
    if (family && found < 0) out.push({ family, chains: [chain], own: false, later: true });
    else if (found >= buying) out[found]!.chains.push(chain);
  }
  return out;
}

/** The chains of a family as one label: "Ethereum · BNB Smart Chain". */
export const familyLabel = (f: Pick<DeliveryFamily, "chains">): string => f.chains.map((c) => CHAINS[c].name).join(" · ");

/** One address a forwarding strategy sends to, with the chains it serves ("Ethereum · BNB Smart Chain"; empty on a strategy on one chain). */
export interface DeliveryTarget {
  address: string;
  label: string;
}

/** Every address a strategy forwards to, its own family's first; none when it holds. */
export function deliveryTargets(s: Pick<Strategy, "chain" | "lanes" | "destination">): DeliveryTarget[] {
  const d = s.destination;
  if (d.mode !== "forward") return [];
  const chains = s.lanes.length > 0 ? s.lanes.map((l) => l.chain) : [s.chain];
  const served = (family: AddressFamily | null) => (s.lanes.length > 0 ? familyLabel({ chains: chains.filter((c) => addressFamily(c) === family) }) : "");
  const others = (["evm", "solana"] as const).flatMap((family) => {
    const address = d.family?.[family];
    return address ? [{ address, label: served(family) || (family === "solana" ? "Solana" : "EVM") }] : [];
  });
  return [{ address: d.address, label: served(addressFamily(s.chain)) }, ...others];
}
