import {
  basketChains,
  destinationOn,
  hasClock,
  laneCoinAddress,
  nextRunAfter,
  normalizeAsset,
  StableCoin,
  subBasket,
  utcMinute,
  type Basket,
  type ChainKey,
} from "@diversify/shared";
import { laneBatchId, lanesHashOf, listBridgeOps, transitionBridgeOp } from "../db/bridge-store.ts";
import type { Store, StrategyRow } from "../db/store.ts";

/**
 * Lanes of a strategy with a basket on several chains (docs/CHAIN_LANES.md, phase 2). The scheduler, the executor and settlement
 * stay per chain: a lane is the strategy seen as one chain of it, a lane view, so none of their code learns about lanes. A view
 * is the strategy's row with that chain and that chain's wallet, plus `lane` (which chain) and `primary` (what the strategy itself
 * is: its own wallet, DEX and destination). Executions made on a view keep the strategy's id.
 */

/** A lane: a chain and the strategy's wallet there. */
export interface Lane {
  chain: ChainKey;
  walletId: string;
}

/** What tells a strategy's chains: its own, its baskets and where else it takes deposits. */
type ChainsOf = Pick<StrategyRow, "chain" | "allocation"> & { depositChains?: readonly ChainKey[] | undefined };

/** Every chain the strategy has a wallet on: those it may buy on, then those it only takes deposits on (ADR 0031). */
export const strategyChains = (store: Store, s: ChainsOf): ChainKey[] => [...new Set([...buyingChains(store, s), ...(s.depositChains ?? [])])];

/** The chains the strategy only takes deposits on: what lands there is owed to the chains it buys on. */
export function depositOnlyChains(store: Store, s: ChainsOf): ChainKey[] {
  const buys = buyingChains(store, s);
  return (s.depositChains ?? []).filter((c) => !buys.includes(c));
}

/** Every chain the strategy's baskets touch (all rotation slots), its own chain first: the only ones money is ever moved to. */
export function buyingChains(store: Store, s: Pick<StrategyRow, "chain" | "allocation">): ChainKey[] {
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds;
  const out: ChainKey[] = [s.chain];
  for (const id of ids) {
    const basket = store.getBasket(id);
    for (const chain of basket ? basketChains(basket) : []) if (!out.includes(chain)) out.push(chain);
  }
  return out;
}

/**
 * The strategy's lanes as they are now, the way the owner's approval of its transfers names them. A chain the basket has left is not named as
 * one that buys nothing: the owner approved moves to it once, and fewer directions than approved are no reason to ask again.
 */
export function lanesHashNow(store: Store, s: StrategyRow): string {
  const chains = store.lanesOf(s).map((l) => l.chain);
  const depositOnly = depositOnlyChains(store, s);
  return lanesHashOf(
    chains,
    chains.filter((c) => depositOnly.includes(c)),
  );
}

/** Whether any basket of the strategy (all rotation slots) has a token on `chain`. */
export function basketsTouch(store: Store, s: Pick<StrategyRow, "allocation">, chain: ChainKey): boolean {
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds;
  return ids.some((id) => {
    const basket = store.getBasket(id);
    return basket ? basketChains(basket).includes(chain) : false;
  });
}

/**
 * Frees what is owed to a lane that will never get it: on a chain the strategy's baskets no longer touch (no lane there would spend
 * it, and the lane funder would pay to bridge it to a wallet that waits for tokens that are gone), or on any chain while the strategy's
 * moves between chains are off (ADR 0011). The lane the money sits on spends it instead. Credits already in a transfer are not
 * touched (a refund comes back through here on the funder's next pass).
 */
export function releaseStrandedReservations(store: Store, s: StrategyRow): number {
  return store.releaseLaneReservations(s.id, s.laneTransfers ? buyingChains(store, s) : []);
}

/**
 * The owner's switch "Moves between chains" of one strategy (ADR 0005, 0011), in one transaction. Off: a proposal that waits for the
 * owner ends (it sent nothing), and what is owed to other lanes belongs to the lane it sits on. A transfer that was approved keeps its
 * credits: the bridge's own machine finishes it, or ends it unsent and frees them. On: only deposits planned from now on are split.
 */
export function switchLaneTransfers(store: Store, strategyId: string, on: boolean): { freed: number } {
  return store.transaction(() => {
    store.setLaneTransfers(strategyId, on);
    return { freed: on ? 0 : endMoves(store, strategyId) };
  });
}

/**
 * An edit that takes a strategy from one chain to several turns its moves off, whoever makes it (ADR 0011): on one chain the switch meant
 * nothing, so a stored "on" is a default nobody chose. The owner turns it on afterwards. Call it in the transaction of the edit with the
 * chains it had before; true when it turned something off. A strategy already on several chains keeps its switch.
 */
export function movesOffOnNewChain(store: Store, strategyId: string, chainsBefore: readonly ChainKey[]): boolean {
  const s = store.getStrategy(strategyId);
  if (!s?.laneTransfers || chainsBefore.length > 1 || strategyChains(store, s).length < 2) return false;
  switchLaneTransfers(store, strategyId, false);
  return true;
}

/** Gives back what a strategy with its moves off still holds for other lanes, proposals waiting for the owner included. How many credits. */
export function endMoves(store: Store, strategyId: string): number {
  return store.transaction(() => {
    let freed = store.releaseLaneReservations(strategyId, []);
    for (const p of listBridgeOps(store, { strategyId, states: ["PLANNED"] })) {
      if (p.kind !== "lane") continue;
      freed += (store.db.prepare("SELECT COUNT(*) n FROM credits WHERE batch_id = ?").get(laneBatchId(p.id)) as { n: number }).n;
      transitionBridgeOp(store, p.id, ["PLANNED"], {
        state: "FAILED",
        error: "Moves between chains were turned off for this strategy; nothing was sent",
        note: null,
      });
    }
    return freed;
  });
}

/**
 * The strategy as one lane sees it. The primary lane is the strategy itself; another lane has its chain and wallet, buys on the
 * best DEX of its chain (a DEX named for the home chain means nothing there) and delivers what it buys on its own chain to its chain
 * family's address, under the strategy's delivery policy. Nothing bought ever moves across chains.
 */
export function laneView(s: StrategyRow, lane: Lane): StrategyRow {
  const primary = { chain: s.chain, walletId: s.walletId, dex: s.dex, destination: s.destination };
  if (lane.chain === s.chain && lane.walletId === s.walletId) return { ...s, lane: lane.chain, primary };
  return { ...s, chain: lane.chain, walletId: lane.walletId, dex: "auto", destination: laneDestination(s, lane.chain), lane: lane.chain, primary };
}

/** Where a lane on `chain` delivers: the strategy's address for that chain's family, else (a family with no address) it holds. */
function laneDestination(s: Pick<StrategyRow, "chain" | "destination">, chain: ChainKey): StrategyRow["destination"] {
  const address = destinationOn(s.destination, s.chain, chain);
  return s.destination.mode === "forward" && address ? { mode: "forward", address, delivery: s.destination.delivery } : { mode: "hold" };
}

/** The views of every lane of a strategy, the primary first; empty for a strategy on one chain. */
export function laneViews(store: Store, s: StrategyRow): StrategyRow[] {
  return store.lanesOf(s).map((lane) => laneView(s, lane));
}

/** The lane of a strategy whose wallet this is, as a view; null when the wallet is not one of its lanes (nothing for a strategy on one chain). */
export function laneOfWallet(store: Store, s: StrategyRow, walletId: string): StrategyRow | null {
  return laneViews(store, s).find((v) => v.walletId === walletId) ?? null;
}

/**
 * The assets a strategy's trigger list names, as they are on `chain`. On the strategy's own chain they are the list; on another
 * lane's chain only the stablecoins that exist there (the same coin by name), the one money a lane is paid in, and nothing for a
 * coin the chain doesn't have. "Any token" (`*`) stays as it is.
 */
export function triggerAssetsOn(s: Pick<StrategyRow, "chain" | "triggerAssets" | "primary">, chain: ChainKey): string[] {
  const home = s.primary?.chain ?? s.chain;
  return s.triggerAssets.flatMap((t) => {
    if (t === "*" || chain === home) return [t === "*" ? t : normalizeAsset(chain, t)];
    const coin = StableCoin.options.find((c) => laneCoinAddress(home, c) === normalizeAsset(home, t));
    const there = coin ? laneCoinAddress(chain, coin) : null;
    return there ? [there] : [];
  });
}

/** The same lane of the strategy as it is stored now (what a plan made on a view is checked against before it is committed). */
export function refreshLane(store: Store, s: StrategyRow): StrategyRow | null {
  const current = store.getStrategy(s.id);
  if (!current || !s.lane) return current;
  const lane = store.lanesOf(current).find((l) => l.chain === s.lane);
  return lane ? laneView(current, lane) : null;
}

/** A basket as the lane `s` sees it: only the items on its chain, weights back to 100%. The whole basket for a strategy on one chain. */
export function laneBasket(store: Store, s: Pick<StrategyRow, "lane">, basketId: string): Basket | null {
  const basket = store.getBasket(basketId);
  return basket && s.lane ? subBasket(basket, s.lane) : basket;
}

/** Whether this view is a lane other than the strategy's own (its wallet and chain are not the strategy's). */
export function isRemoteLane(s: Pick<StrategyRow, "lane" | "primary">): boolean {
  return s.lane !== undefined && s.primary !== undefined && s.lane !== s.primary.chain;
}

/**
 * When this lane (or a strategy on one chain) next buys on its schedule: the next run after its own last batch, or after the strategy
 * was made when it never bought. A time already past means the buy is due and happens as soon as there is money. Null for a schedule
 * with no clock (per deposit, threshold): those spend whenever there is money (or enough of it).
 */
export function nextRunOf(store: Store, s: StrategyRow): Date | null {
  if (!hasClock(s.schedule)) return null;
  const last = s.lane ? store.lastLaneBatchAt(s.id, isRemoteLane(s) ? s.chain : null) : store.lastBatchAt(s.id);
  return nextRunAfter(s.schedule, new Date(last ?? s.createdAt));
}

/**
 * How long before a lane's next scheduled buy the money owed to it starts moving there. Relay fills in seconds (docs/CHAIN_LANES.md:
 * 1 to 12 s), but a transfer also waits for the funder's 30 s tick, the source chain's confirmations (about 2.5 minutes on Ethereum),
 * the monitor to see the fill, and, when a quote is over the owner's limit, a 10-minute wait before the next ask. Half an hour covers
 * a few such rounds, and still leaves the money where it landed for nearly the whole interval, which is the point of waiting.
 */
export const LANE_FUNDING_LEAD_MS = 30 * 60_000;

/**
 * The smallest pot a lane's scheduler spends on its own schedule (planFree): a threshold strategy's minimum batch is the larger of the
 * schedule's and the strategy's own; any other schedule has the strategy's own, if it set one.
 */
export function minBatchOf(s: Pick<StrategyRow, "schedule" | "minBatchUsd">): number | null {
  return s.schedule.mode === "threshold" ? Math.max(s.schedule.minBatchUsd, s.minBatchUsd ?? 0) : s.minBatchUsd;
}

/**
 * A threshold lane buys once its pot reaches its minimum batch, so money owed to it is needed only when the pot and what is owed
 * together get there. The minimum batch while they still fall short of it; null when the money should move (they reach it, or the
 * lane's schedule is not a threshold: see fundingWaitsFor for an interval).
 */
export function fundingWaitsForPot(lane: Pick<StrategyRow, "schedule" | "minBatchUsd">, potUsd: number, owedUsd: number): number | null {
  if (lane.schedule.mode !== "threshold") return null;
  const min = minBatchOf(lane) ?? 0;
  return potUsd + owedUsd + 1e-9 < min ? min : null;
}

/**
 * The next scheduled buy of a lane whose owed money should still wait where it landed: now is earlier than the lead time before that
 * buy. Null when the money should move: the lane's strategy spends it as it comes (it is needed now), or the buy is near or overdue.
 */
export function fundingWaitsFor(store: Store, lane: StrategyRow, nowMs: number): Date | null {
  const next = nextRunOf(store, lane);
  return next && next.getTime() - LANE_FUNDING_LEAD_MS > nowMs ? next : null;
}

/** What is said of money owed to a lane that is not needed there yet (the funder's outcome and the strategy's state). */
export const nextBuyReason = (nextBuy: Date): string => `Moves shortly before the lane's next buy, ${utcMinute(nextBuy)} UTC`;
export const potReason = (minBatchUsd: number): string => `Moves when the lane's pot reaches $${minBatchUsd.toFixed(2)}`;

/**
 * Where a cooldown is kept. A strategy on one chain has one, under its id as it always did; so does a pause that is about the strategy
 * as a whole (its daily cap). A lane of a strategy on several chains has its own, under the id and its chain (`lane`), so one lane
 * that can't buy (no gas for fees, a fee over the limit, a refused token) pauses that lane and none of the others.
 */
export function cooldownKey(strategyId: string, lane?: ChainKey | null): string {
  return lane ? `cooldown:${strategyId}:${lane}` : `cooldown:${strategyId}`;
}

/** The cooldowns that hold a lane back: the strategy's, then (for a lane view) the lane's own. */
export function cooldownKeysOf(s: Pick<StrategyRow, "id" | "lane">): string[] {
  return s.lane ? [cooldownKey(s.id), cooldownKey(s.id, s.lane)] : [cooldownKey(s.id)];
}

/** What per-lane memory (why a lane waits, what a lane owes its tokens) is keyed by: the strategy's id, plus the chain of a remote lane. */
export function laneKey(s: Pick<StrategyRow, "id" | "lane" | "primary">): string {
  return isRemoteLane(s) ? `${s.id}:${s.lane}` : s.id;
}
