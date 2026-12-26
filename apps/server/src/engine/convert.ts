import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  CHAINS,
  NATIVE,
  normalizeAsset,
  type ChainKey,
  type ConvertConfirmation,
  type ConvertRecipient,
  type ConvertResult,
  type ConvertResultLeg,
} from "@diversify/shared";
import type { ExecutionRow, Store, WalletRow } from "../db/store.ts";
import { publicExecution } from "../db/store.ts";
import { addressBook, inAddressBook, isAllowedTransferDestination, isOwnWallet } from "./address-book.ts";
import type { EventBus } from "../db/events.ts";
import type { KeyBuy } from "./key-buys.ts";
import type { KeySend } from "./key-sends.ts";
import { getPrimary, isBlockedAddress } from "./primary-wallet.ts";
import { queueWithdrawal } from "./withdrawals.ts";

/**
 * Convert and send (see packages/shared/src/convert.ts): the pieces that need no network. Each input is one manual buy of the target
 * asset, delivered by the engine's own direct delivery or forward; an input that already is the target asset is a plain withdrawal.
 * The buys of one confirmed operation share a groupId, and every leg has an idempotency key, so a repeated request starts nothing twice.
 */

/** A stock bought through a conversion may sit this far above its share price: what a strategy allows by default. */
export const CONVERT_MAX_PREMIUM_PCT = 2;
/** How long a preview's confirmation holds: quotes move, so it is short. */
export const CONVERT_PLAN_TTL_MS = 5 * 60_000;
/** When the plan with this expiry was previewed (ISO): what it says holds from then on. */
export const previewedAt = (expiresAt: string): string => new Date(Date.parse(expiresAt) - CONVERT_PLAN_TTL_MS).toISOString();
/** The network fees of the operation may come out this much over the preview's estimate before it needs a new confirmation. */
export const CONVERT_FEE_HEADROOM = 1.25;

/** Something the owner (or an agent) can fix: a code, what is wrong and what to do about it. */
export class ConvertError extends Error {
  readonly code: string;
  readonly nextAction: string;
  readonly status: number;
  constructor(code: string, message: string, nextAction: string, status = 400) {
    super(message);
    this.code = code;
    this.nextAction = nextAction;
    this.status = status;
  }
}

export interface ResolvedRecipient {
  kind: "self" | "primary" | "own_wallet" | "address_book" | "new_address";
  /** Normalized. */
  address: string;
  label: string | null;
  walletId: string | null;
  /** The source wallet itself: the asset stays where it is and nothing is delivered. */
  same: boolean;
}

/**
 * Where a conversion may be paid, as the server allows it: the wallet itself, the chain's primary wallet, another wallet of this
 * installation whose key is held here, an address-book address, or (only with the master password, checked by the caller) a new
 * address. Zero, burn and system addresses are never paid.
 */
export function resolveRecipient(store: Store, w: WalletRow, to: ConvertRecipient, isValidAddress: (address: string) => boolean): ResolvedRecipient {
  const self = normalizeAsset(w.chain, w.address);
  const labelOf = (address: string) =>
    store.listWallets().find((x) => x.chain === w.chain && normalizeAsset(w.chain, x.address) === address)?.label ??
    addressBook(store).find((e) => e.chain === w.chain && e.address === address)?.label ??
    null;
  const make = (kind: ResolvedRecipient["kind"], address: string, walletId: string | null = null): ResolvedRecipient => ({
    kind,
    address,
    label: labelOf(address),
    walletId,
    same: address === self,
  });
  switch (to.kind) {
    case "self":
      return make("self", self, w.id);
    case "primary": {
      const primary = getPrimary(store, w.chain);
      if (!primary) {
        throw new ConvertError(
          "no_primary_wallet",
          `No primary wallet on ${CHAINS[w.chain].name}`,
          "Set one (PUT /api/primary-wallets/:chain), or pick another recipient.",
          409,
        );
      }
      const address = normalizeAsset(w.chain, primary.address);
      if (address !== self && !isAllowedTransferDestination(store, w.chain, address)) {
        throw new ConvertError(
          "recipient_not_allowed",
          "The primary wallet is no longer one of your wallets or in the address book",
          "Set the primary wallet again, or pick another recipient.",
          409,
        );
      }
      return make("primary", address, primary.walletId);
    }
    case "wallet": {
      const other = store.getWallet(to.walletId);
      if (!other || other.chain !== w.chain)
        throw new ConvertError("bad_wallet", `No wallet with this id on ${CHAINS[w.chain].name}`, "Pick one of your wallets on this chain.");
      const address = normalizeAsset(w.chain, other.address);
      if (address !== self && !isOwnWallet(store, w.chain, address)) {
        throw new ConvertError(
          "not_own_wallet",
          "That wallet is watch-only, disabled or has no key here",
          "Pick a wallet with its key on this installation, or an address-book address.",
        );
      }
      return make(other.id === w.id ? "self" : "own_wallet", address, other.id);
    }
    case "address": {
      if (!isValidAddress(to.address)) throw new ConvertError("bad_address", "Invalid address for this network", "Check the address and the network.");
      const address = normalizeAsset(w.chain, to.address);
      if (isBlockedAddress(w.chain, address))
        throw new ConvertError("blocked_address", "That is a zero, burn or system address: nothing can be sent there", "Pick another recipient.");
      if (address === self) return make("self", address, w.id);
      if (inAddressBook(store, w.chain, address)) return make("address_book", address);
      if (isOwnWallet(store, w.chain, address))
        return make("own_wallet", address, store.listWallets().find((x) => x.chain === w.chain && normalizeAsset(w.chain, x.address) === address)?.id ?? null);
      return make("new_address", address);
    }
  }
}

// ---------------- the confirmation's hash ----------------

/** Lives as long as the process: a plan made before a restart must be previewed again. */
const PLAN_KEY = randomBytes(32);

function canonical(c: Omit<ConvertConfirmation, "planHash">): unknown[] {
  const to = c.to.kind === "wallet" ? ["wallet", c.to.walletId] : c.to.kind === "address" ? ["address", c.to.address] : [c.to.kind];
  return [
    c.walletId,
    c.asset,
    to,
    c.inputs.map((i) => [i.asset, i.amount]),
    c.slippageBps,
    c.maxImpactBps,
    c.maxFeePct,
    c.bounds.minOut.map((m) => [m.asset, m.amount]),
    c.bounds.maxFeesUsd,
    c.bounds.recipient,
    c.bounds.mode,
    c.bounds.expiresAt,
  ];
}

/** Vouches for a list of values this process put together (a plan's bounds). */
export function signPlan(parts: unknown[]): string {
  return createHmac("sha256", PLAN_KEY).update(JSON.stringify(parts)).digest("hex");
}

export function planHolds(planHash: string, parts: unknown[]): boolean {
  const expected = Buffer.from(signPlan(parts), "hex");
  const given = Buffer.from(planHash, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Vouches that the bounds are the ones a preview of this server computed for exactly these inputs, and that nobody widened them since. */
export function planHashOf(c: Omit<ConvertConfirmation, "planHash">): string {
  return signPlan(canonical(c));
}

export function planHashHolds(c: ConvertConfirmation): boolean {
  const { planHash, ...rest } = c;
  return planHolds(planHash, canonical(rest));
}

// ---------------- queueing and reading an operation ----------------

export interface ConvertLegQueue {
  asset: string;
  amount: bigint;
  /** convert: a manual buy of the target. send: the asset already is the target, a withdrawal. */
  action: "convert" | "send";
  /** What the confirmation promised the swap at least (base units of the target); null for a send. */
  minOut: bigint | null;
  /** The coin its network fees need (the transfer after a buy included): counted as in flight until it ends. */
  feeReserve?: bigint | null;
}

export interface ConvertQueue {
  groupId: string;
  target: string;
  /** Null: the asset stays on the wallet. */
  to: string | null;
  legs: ConvertLegQueue[];
  slippageBps: number;
  maxImpactBps: number;
  maxFeePct: number;
  /** Asked for by an API key (ADR 0009): what each input counts toward the cap, by asset. */
  keySend?: { keyId: string; request: string; usd: ReadonlyMap<string, number> };
  /** By an API key too: what each input counts toward the limit for buying by keys, by asset: the swapped, and one sent as it is that funds a strategy. */
  keyBuys?: ReadonlyMap<string, KeyBuy>;
}

const GROUP_KINDS = "('manual_buy', 'withdraw')";

/** The executions that make up an operation: one per input (a buy, or a transfer for an input that already is the target). */
export function groupExecutions(store: Store, groupId: string, walletId?: string): ExecutionRow[] {
  const rows = store.db
    .prepare(
      `SELECT id FROM executions WHERE kind IN ${GROUP_KINDS} AND json_extract(params, '$.groupId') = ? ${walletId ? "AND wallet_id = ?" : ""} ORDER BY created_at, rowid`,
    )
    .all(...(walletId ? [groupId, walletId] : [groupId])) as { id: string }[];
  return rows.map((r) => store.getExecution(r.id)!);
}

/**
 * Queues the whole operation in one transaction, so it is all there or not at all. The same group again returns what it first
 * created: a second click, a retried request or a timeout never converts twice. Checks (who may, where to, the bounds) are the caller's.
 */
export function queueConvert(
  store: Store,
  bus: EventBus,
  w: WalletRow,
  q: ConvertQueue,
  mode: ExecutionRow["mode"],
): { executions: ExecutionRow[]; repeated: boolean } {
  const out = store.transaction(() => {
    const existing = groupExecutions(store, q.groupId, w.id);
    if (existing.length) return { executions: existing, repeated: true };
    const executions: ExecutionRow[] = [];
    for (const leg of q.legs) {
      const idempotencyKey = `${q.groupId}:${leg.asset}`;
      const keySend: KeySend | undefined = q.keySend && {
        keyId: q.keySend.keyId,
        request: q.keySend.request,
        usd: q.keySend.usd.get(leg.asset) ?? 0,
      };
      if (leg.action === "send") {
        const queued = queueWithdrawal(store, bus, w, {
          asset: leg.asset,
          amount: leg.amount.toString(),
          to: q.to!,
          idempotencyKey,
          groupId: q.groupId,
          mode,
          ...(leg.feeReserve ? { feeReserve: leg.feeReserve } : {}),
          ...(keySend ? { keySend } : {}),
          ...(q.keyBuys?.has(leg.asset) ? { keyBuy: q.keyBuys.get(leg.asset)! } : {}),
        });
        executions.push(store.getExecution(queued.id)!);
        continue;
      }
      const e = store.insertExecution({
        kind: "manual_buy",
        mode,
        status: "pending",
        chain: w.chain,
        walletId: w.id,
        depositId: null,
        strategyId: null,
        parentId: null,
        assetIn: leg.asset,
        assetOut: q.target,
        amountIn: leg.amount.toString(),
        toAddress: q.to,
        params: {
          operation: "convert_send",
          groupId: q.groupId,
          idempotencyKey,
          slippageBps: q.slippageBps,
          dex: "auto",
          maxPriceImpactBps: q.maxImpactBps,
          maxFeePct: q.maxFeePct,
          maxPremiumPct: CONVERT_MAX_PREMIUM_PCT,
          ...(leg.minOut !== null ? { floorOut: leg.minOut.toString(), floorIn: leg.amount.toString() } : {}),
          // A route that can't pay the recipient directly buys to the wallet and sends on: the money still ends up where the owner chose.
          ...(q.to ? { delivery: "direct_or_forward" } : {}),
          // One confirmed on paper never goes out live, whatever the mode is when its turn comes.
          runMode: mode,
          ...(leg.feeReserve ? { feeReserve: leg.feeReserve.toString() } : {}),
          ...(keySend ? { apiSend: keySend } : {}),
          ...(q.keyBuys?.has(leg.asset) ? { apiBuy: q.keyBuys.get(leg.asset) } : {}),
        },
      });
      if (e) executions.push(e);
    }
    return { executions, repeated: false };
  });
  if (!out.repeated) {
    bus.log(
      "info",
      "convert",
      `Convert and send queued from ${w.label}: ${q.legs.length} input(s) into ${q.target === NATIVE ? CHAINS[w.chain].nativeSymbol : q.target}`,
      {
        groupId: q.groupId,
        walletId: w.id,
      },
    );
  }
  return out;
}

const WAITING = new Set(["pending", "quoted", "held"]);
const FAILED = new Set(["failed", "cancelled", "skipped"]);

function symbolOf(store: Store, chain: ChainKey, asset: string): string | null {
  return asset === NATIVE ? CHAINS[chain].nativeSymbol : (store.getToken(chain, asset)?.symbol ?? null);
}

function legOf(store: Store, e: ExecutionRow): ConvertResultLeg {
  const forward =
    e.kind === "manual_buy"
      ? (store.db.prepare("SELECT id FROM executions WHERE parent_id = ? AND kind = 'forward'").get(e.id) as { id: string } | undefined)
      : undefined;
  const fwd = forward ? store.getExecution(forward.id)! : null;
  const base = { asset: e.assetIn, symbol: symbolOf(store, e.chain, e.assetIn), execution: publicExecution(e), forward: fwd ? publicExecution(fwd) : null };
  const action = e.kind === "withdraw" ? ("send" as const) : ("convert" as const);
  const failed = (error: string | null) => ({ ...base, action, amountIn: e.amountIn, status: "failed" as const, received: null, error });
  if (FAILED.has(e.status)) return failed(e.error);
  if (WAITING.has(e.status)) return { ...base, action, amountIn: e.amountIn, status: "waiting", received: null, error: e.error };
  if (e.status !== "confirmed")
    return { ...base, action, amountIn: e.amountIn, status: e.kind === "withdraw" ? "delivering" : "converting", received: null, error: e.error };
  if (e.kind === "withdraw") return { ...base, action, amountIn: e.amountIn, status: "done", received: e.amountIn, error: null };
  // A bought asset that was to be paid to someone else: direct (the swap paid it) or forwarded (bought to the wallet, then sent).
  const forwarded = e.toAddress !== null && e.delivery !== "direct" && e.delivery !== "none";
  if (!forwarded) return { ...base, action, amountIn: e.amountIn, status: "done", received: e.actualOut, error: null };
  if (e.params.recipientRemoved === true) return failed("Bought, but not sent on: it stays on the wallet. Its recipient was removed.");
  if (!fwd || WAITING.has(fwd.status) || fwd.status === "signed" || fwd.status === "submitted" || fwd.status === "simulated") {
    return { ...base, action, amountIn: e.amountIn, status: "delivering", received: null, error: fwd?.error ?? null };
  }
  if (fwd.status === "confirmed") return { ...base, action, amountIn: e.amountIn, status: "done", received: fwd.amountIn, error: null };
  return failed(`Bought, but not sent on: it stays on the wallet. ${fwd.error ?? ""}`.trim());
}

/** An operation as one answer: how many inputs went through, each one's state and what it yielded. Null when there is no such group. */
export function convertResult(store: Store, groupId: string, repeated = false): ConvertResult | null {
  const rows = groupExecutions(store, groupId);
  if (!rows.length) return null;
  const legs = rows.map((e) => legOf(store, e));
  const first = rows[0]!;
  const buy = rows.find((e) => e.kind === "manual_buy");
  const count = (...s: ConvertResultLeg["status"][]) => legs.filter((l) => s.includes(l.status)).length;
  return {
    groupId,
    walletId: first.walletId,
    asset: buy?.assetOut ?? first.assetIn,
    recipient: first.toAddress,
    repeated,
    total: legs.length,
    done: count("done"),
    inFlight: count("converting", "delivering"),
    failed: count("failed"),
    waiting: count("waiting"),
    legs,
  };
}
