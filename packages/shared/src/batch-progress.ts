import { z } from "zod";
import type { Execution } from "./api.ts";

/**
 * How a running batch goes: how many of its buys are bought and how many are left, since when it runs, and what it waits for
 * right now and why. The server and the dev mock both build it with batchProgress() from the rows they have; nothing is guessed.
 */

/**
 * What a batch waits for now.
 * buying: a buy is being quoted, signed or sent (the wallet does one at a time). confirming: sent, waiting for the chain.
 * delivering: the transfers after the buys. rate_limit / network: a provider limits requests or fails, retried after a pause.
 * retry: an attempt failed and is retried after a pause. market_closed: a stock buy waits for the US session. gas: the wallet needs
 * the chain's coin for fees. vault: nothing can be signed while the vault is locked. kill_switch: the emergency stop holds a buy
 * (one not yet quoted, or one it parked at its signature). wallet_busy: the next step is due, but another transaction of the same
 * wallet may be on the chain (another batch, a withdrawal) and the wallet does one at a time.
 * liquidity_slice: every buy is done, and the rest of a thin token's money waits for its next slice (ADR 0004).
 */
export const BatchWaitReason = z.enum([
  "buying",
  "confirming",
  "delivering",
  "rate_limit",
  "network",
  "retry",
  "market_closed",
  "gas",
  "vault",
  "kill_switch",
  "wallet_busy",
  "liquidity_slice",
]);
export type BatchWaitReason = z.infer<typeof BatchWaitReason>;

export const BatchProgress = z.object({
  /** The batch's token buys (a gas top-up is not counted). */
  total: z.number().int(),
  bought: z.number().int(),
  /** Buys still to be made or confirmed. */
  left: z.number().int(),
  /** Buys that ended without buying (failed, deferred back to the pot, cancelled). */
  notBought: z.number().int(),
  startedAt: z.string(),
  /** When the last of its transactions (buys and transfers) settled; null while one is still open. */
  finishedAt: z.string().nullable(),
  wait: z
    .object({
      reason: BatchWaitReason,
      /** When the wait is expected to end (a retry, the market's open, the next slice); null when the chain or a step decides. */
      until: z.string().nullable(),
      /** The token the wait is about, when it is one token's. */
      token: z.string().nullable(),
    })
    .nullable(),
});
export type BatchProgress = z.infer<typeof BatchProgress>;

/** One transaction of a batch as batchProgress reads it: the public row, and the server's own timing when it has one. */
export type ProgressLeg = Pick<Execution, "kind" | "status" | "error" | "assetOut" | "updatedAt"> &
  Partial<Pick<Execution, "errorCode">> & {
    /** When the engine tries it next (a retry or a wait), if later than now. */
    retryAt?: string | null;
    /** Not before this time (a stock leg waiting for the market). */
    notBefore?: string | null;
  };

const OPEN: ReadonlySet<Execution["status"]> = new Set(["held", "pending", "quoted", "simulated", "signed", "submitted"]);
const IN_FLIGHT: ReadonlySet<Execution["status"]> = new Set(["signed", "submitted"]);
const BUYS: ReadonlySet<Execution["kind"]> = new Set(["auto_buy", "manual_buy", "gas_topup"]);

const later = (a: string | null | undefined, b: string | null | undefined): string | null => {
  if (!a) return b ?? null;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
};

/** Why a step that is not due yet waits, read from what the executor wrote on it (engine/executor.ts handleError, waitForSession). */
function waitOf(leg: ProgressLeg, now: number): BatchWaitReason {
  if (leg.notBefore && Date.parse(leg.notBefore) > now) return "market_closed";
  const error = leg.error ?? "";
  if (/^Waiting for the US market/.test(error)) return "market_closed";
  if (/^Waiting for the vault/.test(error)) return "vault";
  if (/^Waiting for \S+ on the wallet to pay network fees/.test(error)) return "gas";
  if (leg.errorCode === "RPC_RATE_LIMITED" || /rate.?limit|too many requests|\b429\b/i.test(error)) return "rate_limit";
  if (/^Waiting for the network/.test(error)) return "network";
  return "retry";
}

/**
 * The progress of one batch. `legs` are its own transactions (buys and a gas top-up), `forwards` the transfers that followed them.
 * `killSwitch`: the emergency stop is on (the executor then starts no pending buy; one already quoted runs to its signature and is
 * parked there). `walletBusy`: another transaction of the wallet, outside this batch, may be on the chain. `slice`: a thin token of this batch was cut to its depth
 * and the rest waits until then. Rules, in order: the stop; a transaction on the chain; a step due now; otherwise the step that comes
 * back first, and why it waits; when nothing is open, a pending slice.
 */
export function batchProgress(
  input: {
    createdAt: string;
    legs: readonly ProgressLeg[];
    forwards?: readonly ProgressLeg[];
    killSwitch?: boolean;
    walletBusy?: boolean;
    slice?: { token: string; until: string } | null;
  },
  now = new Date(),
): BatchProgress {
  const t = now.getTime();
  const buys = input.legs.filter((l) => l.kind !== "gas_topup");
  const all = [...input.legs, ...(input.forwards ?? [])];
  const open = all.filter((l) => OPEN.has(l.status));
  const progress = {
    total: buys.length,
    bought: buys.filter((l) => l.status === "confirmed").length,
    left: buys.filter((l) => OPEN.has(l.status)).length,
    notBought: buys.filter((l) => !OPEN.has(l.status) && l.status !== "confirmed").length,
    startedAt: input.createdAt,
    finishedAt: open.length === 0 ? all.reduce<string | null>((max, l) => later(max, l.updatedAt), null) : null,
  };
  const wait = (reason: BatchWaitReason, leg: ProgressLeg | null, until: string | null = null) => ({
    ...progress,
    wait: { reason, until, token: leg?.kind === "gas_topup" ? null : (leg?.assetOut ?? null) },
  });

  if (open.length === 0) {
    const slice = input.slice && Date.parse(input.slice.until) > t ? input.slice : null;
    return slice ? { ...progress, wait: { reason: "liquidity_slice", until: slice.until, token: slice.token } } : { ...progress, wait: null };
  }
  // engine/executor.ts: tick() skips a pending buy while the stop is on; sign() puts a quoted one back as "Not signed: …"; broadcast()
  // parks one signed before the stop as "Signed, not sent: …".
  const stoppedHere = (l: ProgressLeg) => /^(Not signed|Signed, not sent): emergency stop/.test(l.error ?? "");
  const held = open.find((l) => l.status === "held" || stoppedHere(l) || (input.killSwitch === true && BUYS.has(l.kind) && l.status === "pending"));
  // A transaction already sent goes on whatever the stop says: the chain decides it.
  const sent = open.find((l) => IN_FLIGHT.has(l.status) && !stoppedHere(l));
  if (sent) return wait(BUYS.has(sent.kind) ? "confirming" : "delivering", sent);
  if (held) return wait("kill_switch", held, later(held.retryAt, held.notBefore));
  const due = (l: ProgressLeg) => (!l.retryAt || Date.parse(l.retryAt) <= t) && (!l.notBefore || Date.parse(l.notBefore) <= t);
  const dueBuy = open.find((l) => BUYS.has(l.kind) && due(l));
  const dueOther = open.find(due);
  if (input.walletBusy && (dueBuy ?? dueOther)) return wait("wallet_busy", dueBuy ?? dueOther ?? null);
  if (dueBuy) return wait("buying", dueBuy);
  if (dueOther) return wait("delivering", dueOther);
  // Nothing open is due, so every open step has a retryAt or notBefore in the future: `later` of the two is never null here.
  const next = open.reduce((a, b) => (Date.parse(later(b.retryAt, b.notBefore)!) < Date.parse(later(a.retryAt, a.notBefore)!) ? b : a));
  return wait(waitOf(next, t), next, later(next.retryAt, next.notBefore));
}
