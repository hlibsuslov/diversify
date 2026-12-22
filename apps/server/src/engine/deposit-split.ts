import { CASH, type BridgeState, type ChainKey, type DepositPart, type DepositPartStatus, type WaitRecord } from "@diversify/shared";

/** One credit a deposit made in a strategy's books, as stored: its lane reservation and what took it, both raw. */
export interface SplitCredit {
  id?: string;
  amount: string;
  /** null: the lane it landed on; `cash`; another lane's chain; `released:<x>`: a reservation given back to the lane it landed on. */
  reservedForLane: string | null;
  /** null while open; a batch id; `lane:<transfer>`; `ignored:<credit>`; `transfer:<strategy>` (closed into another strategy); `released:<strategy>` (freed when it closed); `withdraw:<execution>`; `withdraw-fee:<execution>` (coin a reverted withdrawal paid its fee with); `withdraw-sent:<execution>` (found sent by the owner). */
  batchId: string | null;
}

/** A part of some money and what became of it; `chain` where it isn't the chain the money was for. */
export interface Share {
  status: DepositPartStatus;
  amount: bigint;
  chain?: ChainKey;
  reason?: string;
  /** Waits for the owner's approval. */
  asks?: true;
}

/** What became of the money a batch took in one asset. What is none of these was bought. */
export interface BatchUse {
  spent: bigint;
  /** Back in the pot, and still there. */
  returned: bigint;
  /** Everything else, followed to its end (money-trail.ts), in the units of `spent`. */
  shares?: Share[];
}

export interface LaneMove {
  state: BridgeState;
  landed: "dest" | "source" | null;
  /** What became of the money it credited. */
  shares?: Share[];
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
  transfer(transferId: string): LaneMove | null;
  /** What a batch did with the money it took, in the deposit's coin. */
  returned(batchId: string): BatchUse;
  /** What became of a credit a withdrawal took, where some of it came back; null when all of it went. */
  withdrawn?(creditId: string): Share[] | null;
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
  "unsettled",
  "arrived",
  "refunded",
  "ignored",
  "closed",
  "withdrawn",
  "untraced",
];

const sumOf = (shares: readonly Share[]): bigint => shares.reduce((n, s) => n + s.amount, 0n);

type Piece = Share & { chain: ChainKey };

/** `amount` cut in the proportion of `shares`, which add up to at most `whole`; the rest is `rest`. Cut at running totals, so the parts add up to it. */
function cut(amount: bigint, shares: readonly Share[], whole: bigint, chain: ChainKey, rest: DepositPartStatus): Piece[] {
  const upTo = (part: bigint) => (whole <= 0n ? 0n : part >= whole ? amount : (2n * amount * part + whole) / (2n * whole));
  const out: Piece[] = [];
  let total = 0n;
  for (const s of shares) {
    const before = upTo(total);
    total += s.amount;
    out.push({ chain, ...s, amount: upTo(total) - before });
  }
  return [{ chain, status: rest, amount: amount - upTo(total) }, ...out].filter((p) => p.amount > 0n);
}

/** What one credit of a deposit became. The deposit's split and the feed's summary (deposit-summary.ts) both read credits with it. */
export function piecesOf(c: SplitCredit, ctx: Pick<SplitContext, "chain" | "dust" | "transfer" | "returned" | "withdrawn">): Piece[] {
  const amount = BigInt(c.amount);
  const lane = c.reservedForLane === null || c.reservedForLane.startsWith(RELEASED) ? null : c.reservedForLane;
  const batch = c.batchId;
  const one = (chain: ChainKey, status: DepositPartStatus): Piece[] => [{ chain, status, amount }];
  if (batch?.startsWith("ignored:") || (batch === null && ctx.dust)) return one(lane && lane !== CASH ? (lane as ChainKey) : ctx.chain, "ignored");
  // Taken by a withdrawal the owner confirmed (ADR 0006), whole or in part.
  if (batch?.startsWith("withdraw:") || batch?.startsWith("withdraw-fee:") || batch?.startsWith("withdraw-sent:")) {
    const on = lane && lane !== CASH ? (lane as ChainKey) : ctx.chain;
    const shares = (c.id && ctx.withdrawn?.(c.id)) || [];
    return shares.length ? cut(amount, shares, sumOf(shares), on, "withdrawn") : one(on, "withdrawn");
  }
  if (lane === CASH) return one(ctx.chain, "cash");
  const chain = lane === null ? ctx.chain : (lane as ChainKey);
  if (batch === null) return one(chain, lane === null ? "scheduled" : "held");
  if (batch.startsWith("transfer:") || batch.startsWith(RELEASED)) return one(chain, "closed");
  if (batch.startsWith(LANE_BATCH)) {
    const t = ctx.transfer(batch.slice(LANE_BATCH.length));
    if (t?.shares) return cut(amount, t.shares, sumOf(t.shares), chain, "untraced");
    if (t?.landed === "dest" || (t?.landed !== "source" && t?.state === "DELIVERED")) return one(chain, "arrived");
    if (t?.landed === "source") return one(chain, "refunded");
    if (t && UNSENT.includes(t.state)) return [{ chain, status: "held", amount, reason: NOT_SENT, ...(t.state === "PLANNED" ? { asks: true } : {}) }];
    return one(chain, t && STOPPED.includes(t.state) ? "stopped" : "in_transit");
  }
  if (batch.includes(":")) return one(chain, "untraced");
  // Taken by a batch: this credit's share of what the batch did.
  const { spent, returned, shares = [] } = ctx.returned(batch);
  return cut(amount, [{ status: "returned", amount: returned }, ...shares], spent, chain, "bought");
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
      // What the lane the deposit landed on waits for says nothing of money that has gone on to another.
      const next = status === "scheduled" && chain === ctx.chain ? ctx.scheduled : null;
      const wait = next ? next.wait : status === "held" && !reason ? ctx.heldWait?.(chain) : null;
      parts.set(key, {
        chain,
        status,
        raw,
        amount: raw.toString(),
        usd: null,
        reason: reason ?? (status === "held" ? ctx.heldReason(chain) : (next?.reason ?? null)),
        ...(wait ? { wait } : {}),
        nextAt: next?.nextAt ?? null,
      });
    }
  return [...parts.values()]
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))
    .map(({ raw, ...p }) => ({
      ...p,
      usd: ctx.usd === null || ctx.amount === 0n ? null : Math.round((ctx.usd * Number((raw * 1_000_000n) / ctx.amount)) / 1e4) / 100,
    }));
}
