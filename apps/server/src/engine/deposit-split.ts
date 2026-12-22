import { CASH, type BridgeState, type ChainKey, type DepositPart, type DepositPartStatus, type WaitRecord } from "@diversify/shared";

/** One credit a deposit made in a strategy's books, as stored: its lane reservation and what took it, both raw. */
export interface SplitCredit {
  amount: string;
  /** null: the lane it landed on; `cash`; another lane's chain; `released:<x>`: a reservation given back to the lane it landed on. */
  reservedForLane: string | null;
  /** null while open; a batch id; `lane:<transfer>`; `ignored:<credit>`; `transfer:<strategy>` (closed into another strategy); `withdraw:<execution>`; `withdraw-fee:<execution>` (coin a reverted withdrawal paid its fee with); `withdraw-sent:<execution>` (found sent by the owner). */
  batchId: string | null;
}

/** What became of the money a batch took in one asset. What is none of these was bought. */
export interface BatchUse {
  spent: bigint;
  /** Back in the pot: a buy that didn't go through, or a token that couldn't be bought. */
  returned: bigint;
  /** Held by buys that are not confirmed. */
  buying?: bigint;
  /** The stablecoin share it left in the wallet. */
  kept?: bigint;
}

export interface SplitContext {
  /** The chain the deposit landed on. */
  chain: ChainKey;
  amount: bigint;
  usd: number | null;
  /** The deposit is below the strategy's minDepositUsd: its open parts are set aside at the next look, so they are already shown so. */
  dust: boolean;
  /**
   * A lane transfer's state, and where the money it moved was credited: `dest` (filled), `source` (refunded) or not yet. An arrival
   * and a refund both pass SETTLED and end DELIVERED, so only that credit tells them apart.
   */
  transfer(transferId: string): { state: BridgeState; landed: "dest" | "source" | null } | null;
  /** What a batch did with the money it took, in the deposit's coin. */
  returned(batchId: string): BatchUse;
  /** Why money owed to `chain` waits where it landed (the lane state's own words). */
  heldReason(chain: ChainKey): string | null;
  /** The same wait as a code and figures. */
  heldWait?(chain: ChainKey): WaitRecord | null;
  /** What the lane the deposit landed on waits for before it buys, and when it buys next on an interval (null while paused). */
  scheduled: { reason: string | null; wait?: WaitRecord | null; nextAt: string | null };
}

const LANE_BATCH = "lane:";
const RELEASED = "released:";
const NOT_SENT = "A transfer is planned; nothing sent yet";
/** A transfer in these states has sent nothing yet: the money still waits where it landed. */
const UNSENT: readonly BridgeState[] = ["PLANNED", "APPROVED"];
/** A transfer in these states waits for the owner: not moving, so not in transit. */
const STOPPED: readonly BridgeState[] = ["RECOVERY_REQUIRED", "REQUOTE_REQUIRED"];
const ORDER: DepositPartStatus[] = [
  "scheduled",
  "buying",
  "bought",
  "returned",
  "cash",
  "held",
  "in_transit",
  "stopped",
  "arrived",
  "refunded",
  "ignored",
  "closed",
  "withdrawn",
];

type Piece = { chain: ChainKey; status: DepositPartStatus; amount: bigint; reason?: string };

/** What one credit of a deposit became. The deposit's split and the feed's summary (deposit-summary.ts) both read credits with it. */
export function piecesOf(c: SplitCredit, ctx: Pick<SplitContext, "chain" | "dust" | "transfer" | "returned">): Piece[] {
  const amount = BigInt(c.amount);
  const lane = c.reservedForLane === null || c.reservedForLane.startsWith(RELEASED) ? null : c.reservedForLane;
  const batch = c.batchId;
  const one = (chain: ChainKey, status: DepositPartStatus, reason?: string): Piece[] => [{ chain, status, amount, ...(reason ? { reason } : {}) }];
  if (batch?.startsWith("ignored:") || (batch === null && ctx.dust)) return one(lane && lane !== CASH ? (lane as ChainKey) : ctx.chain, "ignored");
  // Taken by a withdrawal the owner confirmed (ADR 0006); the change of a credit it took in part is a credit of its own.
  if (batch?.startsWith("withdraw:") || batch?.startsWith("withdraw-fee:") || batch?.startsWith("withdraw-sent:"))
    return one(lane && lane !== CASH ? (lane as ChainKey) : ctx.chain, "withdrawn");
  if (lane === CASH) return one(ctx.chain, "cash");
  const chain = lane === null ? ctx.chain : (lane as ChainKey);
  if (batch === null) return one(chain, lane === null ? "scheduled" : "held");
  if (batch.startsWith("transfer:")) return one(chain, "closed");
  if (batch.startsWith(LANE_BATCH)) {
    const t = ctx.transfer(batch.slice(LANE_BATCH.length));
    if (t?.landed === "dest" || (t?.landed !== "source" && t?.state === "DELIVERED")) return one(chain, "arrived");
    if (t?.landed === "source") return one(chain, "refunded");
    if (t && UNSENT.includes(t.state)) return one(chain, "held", NOT_SENT);
    return one(chain, t && STOPPED.includes(t.state) ? "stopped" : "in_transit");
  }
  // Taken by a batch: this credit's share of what the batch did. Cut at running totals, so the parts always add up to the credit.
  const { spent, returned, buying = 0n, kept = 0n } = ctx.returned(batch);
  const upTo = (part: bigint) => (spent <= 0n ? 0n : part >= spent ? amount : (amount * part) / spent);
  const [back, open, cash] = [upTo(returned), upTo(returned + buying), upTo(returned + buying + kept)];
  return [
    { chain, status: "bought" as const, amount: amount - cash },
    { chain, status: "returned" as const, amount: back },
    { chain, status: "buying" as const, amount: open - back },
    { chain, status: "cash" as const, amount: cash - open },
  ].filter((p) => p.amount > 0n);
}

/**
 * What became of a deposit's credits in one strategy's books, one part per chain and status: bought, given back by a buy that didn't
 * go through, or waiting for the next buy where it landed; kept as cash; held for another lane, moving to it, stopped for the owner,
 * arrived or refunded; set aside as dust. A part's USD is the deposit's value in proportion to its amount (the deposit is one coin).
 * Reads nothing: the route gathers the context.
 */
export function depositParts(credits: readonly SplitCredit[], ctx: SplitContext): DepositPart[] {
  const parts = new Map<string, DepositPart & { raw: bigint }>();
  for (const c of credits)
    for (const { chain, status, amount, reason } of piecesOf(c, ctx)) {
      const key = `${status}:${chain}`;
      const raw = (parts.get(key)?.raw ?? 0n) + amount;
      const wait = status === "scheduled" ? ctx.scheduled.wait : status === "held" && !reason ? ctx.heldWait?.(chain) : null;
      parts.set(key, {
        chain,
        status,
        raw,
        amount: raw.toString(),
        usd: null,
        reason: reason ?? (status === "held" ? ctx.heldReason(chain) : status === "scheduled" ? ctx.scheduled.reason : null),
        ...(wait ? { wait } : {}),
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
