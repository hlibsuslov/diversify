/** Pure rules of the pop-up notifications (hooks/use-live-stream.ts): what is worth one, what it says, and saying it once. */
import { errorCodeOf, formatUnits, type ActivityTrace, type BridgeOp, type Deposit, type Execution, type Strategy } from "@diversify/shared";

/** Four decimals from a whole unit up, six below; null when the decimals are unknown: base units are never shown. */
export function toastAmount(amount: string, decimals: number | null | undefined, symbol: string | null | undefined): string | null {
  if (decimals === null || decimals === undefined) return null;
  const whole = BigInt(amount) >= 10n ** BigInt(decimals);
  return `${formatUnits(amount, decimals, whole ? 4 : 6)}${symbol ? ` ${symbol}` : ""}`;
}

/** The strategies a deposit's money is for, or null. */
export function paysInto(
  d: Pick<Deposit, "walletId">,
  strategies: readonly (Pick<Strategy, "name" | "walletId" | "enabled"> & { lanes: readonly { walletId: string }[] })[],
): string | null {
  const names = strategies.filter((s) => s.enabled && (s.walletId === d.walletId || s.lanes.some((l) => l.walletId === d.walletId))).map((s) => s.name);
  return names.join(", ") || null;
}

export interface BatchOutcome {
  kind: "bought" | "failed";
  /** What the confirmed buys bought. */
  assets: string[];
  usd: number | null;
  total: number;
  failed: { code: string | null; text: string | null } | null;
}

/** Null while anything of the batch is still moving (retries included), and when nothing was bought or failed. */
export function batchOutcome(trace: {
  health: ActivityTrace["health"];
  legs: readonly { execution: Execution; delivery?: ActivityTrace["legs"][number]["delivery"] }[];
}): BatchOutcome | null {
  if (trace.health === "in_progress" || trace.health === "stopped") return null;
  const buys = trace.legs.map((l) => l.execution).filter((e) => e.kind === "auto_buy" || e.kind === "manual_buy");
  const done = buys.filter((e) => e.status === "confirmed");
  const broken = trace.legs.flatMap((l) => [l.execution, ...(l.delivery?.execution ? [l.delivery.execution] : [])]).find((e) => e.status === "failed");
  if (!broken && done.length === 0) return null;
  return {
    kind: broken ? "failed" : "bought",
    assets: done.flatMap((e) => (e.assetOut ? [e.assetOut] : [])),
    usd: done.some((e) => e.usdValue === null) || done.length === 0 ? null : done.reduce((n, e) => n + (e.usdValue ?? 0), 0),
    total: buys.length,
    failed: broken ? { code: broken.dvfCode !== undefined ? broken.dvfCode : errorCodeOf(broken.error, broken.errorCode), text: broken.error } : null,
  };
}

export type MoveNews = "waits" | "arrived" | "returned" | "needsYou" | "failed" | "retrying";

/** What a move's state is worth saying; null while it is simply on its way. */
export function moveNews(op: BridgeOp): MoveNews | null {
  if (op.mode === "paper") return null;
  switch (op.state) {
    case "PLANNED":
      return op.kind === "lane" ? "waits" : null;
    case "SETTLED":
    case "DELIVERED":
      // The server's note of a refund (engine/bridge.ts).
      return op.note?.startsWith("Refunded") ? "returned" : "arrived";
    case "RECOVERY_REQUIRED":
    case "REQUOTE_REQUIRED":
      return "needsYou";
    case "FAILED":
      // One nobody approved moved nothing: declined, or expired before an answer.
      if (op.retry) return op.retry === "pending" ? "retrying" : null;
      return op.approvedBy ? "failed" : null;
    default:
      return null;
  }
}

type Memory = Pick<Storage, "getItem" | "setItem">;
const SEEN = "diversify.toasts.seen";
const KEEP = 300;

/** True for the first to ask about `key`: across reloads and tabs, which share the storage. */
export function claim(storage: Memory, key: string, now: number): boolean {
  let seen: [string, number][] = [];
  try {
    seen = JSON.parse(storage.getItem(SEEN) ?? "[]") as [string, number][];
  } catch {
    // A broken record only means something may be said twice.
  }
  if (seen.some(([k]) => k === key)) return false;
  try {
    storage.setItem(SEEN, JSON.stringify([...seen, [key, now]].slice(-KEEP)));
  } catch {
    // Storage full or blocked: say it.
  }
  return true;
}

/** Events that come close together share one pop-up, updated in place. */
export class Group<T> {
  private items: T[] = [];
  private last = -Infinity;
  private n = 0;
  constructor(
    private readonly name: string,
    private readonly windowMs: number,
  ) {}
  add(item: T, now: number): { id: string; items: T[] } {
    if (now - this.last > this.windowMs) {
      this.items = [];
      this.n++;
    }
    this.last = now;
    this.items = [...this.items, item];
    return { id: `${this.name}:${this.n}`, items: this.items };
  }
}

/** The facts of one line, those that are known. */
export const groupLine = (facts: readonly (string | null | undefined)[]): string => facts.filter(Boolean).join(" · ");
