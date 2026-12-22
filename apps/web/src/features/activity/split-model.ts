/**
 * Pure rules of "Where it went": the server's parts (one per chain and status) as the few lines the owner reads, and what a
 * waiting share still needs, from the strategy's own state.
 */
import type { ChainKey, DepositPart, DepositSummary, DepositPartStatus, LaneWait, Strategy, WaitRecord } from "@diversify/shared";

export interface SplitLine {
  status: DepositPartStatus;
  /** The chains in this line: one for a line that waits or moves, all of them for what is over or stays. */
  chains: ChainKey[];
  /** Null when any of its parts has no price. */
  usd: number | null;
  reason: string | null;
  nextAt: string | null;
  wait?: WaitRecord | undefined;
}

/** Needs the owner, then spent, then what still waits or moves, then what stays. */
const ORDER: DepositPartStatus[] = [
  "stopped",
  "unsettled",
  "buying",
  "bought",
  "scheduled",
  "held",
  "refunded",
  "in_transit",
  "arrived",
  "returned",
  "cash",
  "ignored",
  "closed",
  "withdrawn",
  "untraced",
];
/** Statuses whose chain says nothing more to act on or wait for: one line over every chain. */
const MERGED: ReadonlySet<DepositPartStatus> = new Set(["buying", "bought", "returned", "cash", "ignored", "closed", "withdrawn", "untraced"]);

export function splitLines(parts: readonly DepositPart[]): SplitLine[] {
  const lines = new Map<string, SplitLine>();
  for (const p of parts) {
    const key = MERGED.has(p.status) ? p.status : `${p.status}:${p.chain}`;
    const line = lines.get(key);
    if (!line) {
      lines.set(key, { status: p.status, chains: [p.chain], usd: p.usd, reason: p.reason, nextAt: p.nextAt, wait: p.wait });
      continue;
    }
    if (!line.chains.includes(p.chain)) line.chains.push(p.chain);
    line.usd = line.usd === null || p.usd === null ? null : Math.round((line.usd + p.usd) * 100) / 100;
    if (line.reason !== p.reason) {
      line.reason = null;
      line.wait = undefined;
    }
  }
  return [...lines.values()].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
}

export interface Waiting {
  wait: LaneWait;
  /** At least this many more deposits with the same share reach the smallest transfer; null when that isn't the thing waited for. */
  moreDeposits: number | null;
}

/**
 * Everything owed to `chain` from the chain the deposit landed on, which is what moves together. Null when the state holds no such
 * sum, or several (USDT and USDC wait apart, and the deposit's parts don't say which).
 */
export function waitingFor(strategy: Strategy | undefined, from: ChainKey, chain: ChainKey, shareUsd: number | null): Waiting | null {
  const owed = strategy?.state.lanes.find((l) => l.chain === chain)?.owed.filter((w) => w.from.chain === from) ?? [];
  const wait = owed.length === 1 ? owed[0]! : null;
  if (!wait) return null;
  const short = wait.minTransferUsd === null ? 0 : wait.minTransferUsd - wait.usd;
  return { wait, moreDeposits: short > 0 && shareUsd !== null && shareUsd > 0 ? Math.ceil(short / shareUsd) : null };
}

export type GistKind = "needsYou" | "buying" | "bought" | "waiting" | "kept" | "untraced";

const GIST: Partial<Record<DepositPartStatus, GistKind>> = {
  stopped: "needsYou",
  unsettled: "needsYou",
  untraced: "untraced",
  buying: "buying",
  bought: "bought",
  scheduled: "waiting",
  held: "waiting",
  refunded: "waiting",
  in_transit: "waiting",
  arrived: "waiting",
  returned: "waiting",
  cash: "kept",
};
const GIST_ORDER: GistKind[] = ["needsYou", "buying", "bought", "waiting", "kept", "untraced"];
/** More than this is a list, not a summary. */
const GIST_SHOWN = 3;

/** One strategy's share in up to three words. Null sums stay null: a total missing a part would be a smaller, wrong one. */
export function gistOf(parts: readonly DepositPart[]): { kind: GistKind; usd: number | null }[] {
  const sums = new Map<GistKind, number | null>();
  for (const p of parts) {
    const kind = GIST[p.status];
    if (!kind) continue;
    const sum = sums.has(kind) ? sums.get(kind)! : 0;
    sums.set(kind, sum === null || p.usd === null ? null : Math.round((sum + p.usd) * 100) / 100);
  }
  return GIST_ORDER.flatMap((kind) => (sums.has(kind) ? [{ kind, usd: sums.get(kind)! }] : [])).slice(0, GIST_SHOWN);
}

export type SummaryKind = GistKind | "taken";

/**
 * A deposit's `summary` as the few words of its row, what needs the owner first; null when no part has an outcome to name (set aside,
 * closed out, withdrawn), so the row keeps saying who sent it. `taken` leads when the strategies took less than arrived.
 */
export function summaryItems(s: DepositSummary, usdValue: number | null): { kind: SummaryKind; usd: number }[] | null {
  const all: [GistKind, number][] = [
    ["needsYou", s.needsYouUsd],
    ["buying", s.buyingUsd],
    ["bought", s.boughtUsd],
    ["waiting", s.waitingUsd],
    ["kept", s.keptUsd],
    ["untraced", s.untracedUsd],
  ];
  const items = all.flatMap(([kind, usd]) => (usd > 0 ? [{ kind: kind as SummaryKind, usd }] : []));
  if (items.length === 0) return null;
  const partial = usdValue !== null && usdValue - s.takenUsd >= 0.01;
  return [...(partial ? [{ kind: "taken" as const, usd: s.takenUsd }] : []), ...items].slice(0, GIST_SHOWN);
}
