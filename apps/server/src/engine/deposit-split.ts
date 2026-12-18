import { CASH, type BridgeState, type ChainKey, type DepositPart, type DepositPartStatus } from "@diversify/shared";

/** One credit a deposit made in a strategy's books, as stored: its lane reservation and what took it, both raw. */
export interface SplitCredit {
  amount: string;
  /** null: the lane it landed on; `cash`; another lane's chain; `released:<x>`: a reservation given back to the lane it landed on. */
  reservedForLane: string | null;
  /** null while open; a batch id; `lane:<transfer>`; `ignored:<credit>`; `transfer:<strategy>` (closed into another strategy). */
  batchId: string | null;
}

export interface SplitContext {
  /** The chain the deposit landed on. */
  chain: ChainKey;
  amount: bigint;
  usd: number | null;
  /** The deposit is below the strategy's minDepositUsd: its open parts are set aside at the next look, so they are already shown so. */
  dust: boolean;
  transferState(transferId: string): BridgeState | null;
  /** Why money owed to `chain` waits where it landed (the lane state's own words). */
  heldReason(chain: ChainKey): string | null;
  /** What the lane the deposit landed on waits for before it buys, and when it buys next on an interval. */
  scheduled: { reason: string | null; nextAt: string | null };
}

const LANE_BATCH = "lane:";
const RELEASED = "released:";
const ORDER: DepositPartStatus[] = ["scheduled", "bought", "cash", "held", "in_transit", "arrived", "refunded", "ignored", "closed"];

function statusOf(c: SplitCredit, ctx: SplitContext): { chain: ChainKey; status: DepositPartStatus } {
  const lane = c.reservedForLane === null || c.reservedForLane.startsWith(RELEASED) ? null : c.reservedForLane;
  const batch = c.batchId;
  if (batch?.startsWith("ignored:") || (batch === null && ctx.dust))
    return { chain: lane && lane !== CASH ? (lane as ChainKey) : ctx.chain, status: "ignored" };
  if (lane === CASH) return { chain: ctx.chain, status: "cash" };
  if (lane !== null) {
    const chain = lane as ChainKey;
    if (batch === null) return { chain, status: "held" };
    if (batch.startsWith(LANE_BATCH)) {
      const state = ctx.transferState(batch.slice(LANE_BATCH.length));
      return { chain, status: state === "DELIVERED" ? "arrived" : state === "SETTLED" ? "refunded" : "in_transit" };
    }
    return { chain, status: batch.startsWith("transfer:") ? "closed" : "bought" };
  }
  if (batch === null) return { chain: ctx.chain, status: "scheduled" };
  return { chain: ctx.chain, status: batch.startsWith("transfer:") ? "closed" : "bought" };
}

/**
 * What became of a deposit's credits in one strategy's books, one part per chain and status: bought or waiting for the next buy where
 * it landed, kept as cash, held for another lane, moving to it or arrived, set aside as dust. A part's USD is the deposit's value in
 * proportion to its amount (the deposit is one coin). Reads nothing: the route gathers the context.
 */
export function depositParts(credits: readonly SplitCredit[], ctx: SplitContext): DepositPart[] {
  const parts = new Map<string, DepositPart & { raw: bigint }>();
  for (const c of credits) {
    const { chain, status } = statusOf(c, ctx);
    const key = `${status}:${chain}`;
    const raw = (parts.get(key)?.raw ?? 0n) + BigInt(c.amount);
    parts.set(key, {
      chain,
      status,
      raw,
      amount: raw.toString(),
      usd: null,
      reason: status === "held" ? ctx.heldReason(chain) : status === "scheduled" ? ctx.scheduled.reason : null,
      nextAt: status === "scheduled" ? ctx.scheduled.nextAt : null,
    });
  }
  return [...parts.values()]
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))
    .map(({ raw, ...p }) => ({
      ...p,
      usd: ctx.usd === null || ctx.amount === 0n ? null : Math.round((ctx.usd * Number((raw * 1_000_000n) / ctx.amount)) / 1e4) / 100,
    }));
}
