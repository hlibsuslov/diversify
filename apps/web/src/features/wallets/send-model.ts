import {
  CHAINS,
  formatUnits,
  itemChain,
  laneCoinAddress,
  NATIVE,
  normalizeAsset,
  parseUnits,
  StableCoin,
  TERMINAL_STATUSES,
  toFloat,
  type Balance,
  type Basket,
  type ChainKey,
  type Execution,
  type Strategy,
  type WithdrawEstimate,
} from "@diversify/shared";
import type { Mood } from "@diversify/shared/mascot";
import { workMood } from "@/features/activity/batch-mood";
import { checkAddress } from "@/lib/address-check";
import { normalizeDecimal } from "@/lib/format";

/** One token (single), a hand-picked few with an amount each (multiple), or every token the wallet holds (all). */
export type SendMode = "single" | "multiple" | "all";

export const CHIPS = [25, 50, 75] as const;
export const MAX = 100;

/** One token to send: base units, and what they are worth at the price the balance was valued at. */
export interface Planned {
  asset: string;
  symbol: string;
  decimals: number;
  amount: bigint;
  usd: number | null;
}

/** What the owner chose for one token: a share of what can be sent, or a typed amount. A share wins until the owner types. */
export interface Entry {
  preset: number | null;
  text: string;
}

/** Base units as a plain decimal for the amount field ("1234.5", no grouping). */
export const plain = (value: bigint, decimals: number): string => formatUnits(value, decimals, decimals).replace(/,/g, "");

/** A fee in two significant digits, rounded up so the shown fee is never below the real one. */
export function feeText(value: bigint, decimals: number): string {
  const step = 10n ** BigInt(Math.max(0, value.toString().length - 2));
  return formatUnits(((value + step - 1n) / step) * step, decimals, decimals);
}

/** USD value of `amount` at the price the balance was valued at; null when the balance has no USD value. */
export function usdOf(b: { amount: string; decimals: number; usdValue: number | null }, amount: bigint): number | null {
  const held = toFloat(b.amount, b.decimals);
  if (b.usdValue === null || held <= 0 || amount < 0n) return null;
  return (b.usdValue / held) * toFloat(amount, b.decimals);
}

/** The typed amount of one token; an amount that doesn't parse is -1, which the row refuses. */
export function typed(b: Balance, amount: string): Planned {
  let base = -1n;
  try {
    base = parseUnits(normalizeDecimal(amount || "0"), b.decimals);
  } catch {}
  return { asset: b.asset, symbol: b.symbol, decimals: b.decimals, amount: base, usd: usdOf(b, base) };
}

/**
 * The most a token can send. Without an estimate (the RPC is down) the whole balance is offered: the engine still takes the
 * fee out of a native amount. With the wallet's free amount known, no more than that: the rest is strategies' money (ADR 0006),
 * which the owner takes only by typing it and confirming it on Review.
 */
export function sendableOf(b: Pick<Balance, "amount">, estimate: WithdrawEstimate | undefined, free?: bigint): bigint {
  const max = estimate ? BigInt(estimate.max) : BigInt(b.amount);
  return free !== undefined && free < max ? free : max;
}

/** The part of a planned amount that is credited to strategies or owed to lanes: above the wallet's free amount. */
export const committedOf = (amount: bigint, free: bigint | undefined): bigint => (free !== undefined && amount > free ? amount - free : 0n);

/** The amount field's text: the share of what can be sent while a share is picked, else what was typed. */
export function entryText(b: Balance, entry: Entry | undefined, estimate: WithdrawEstimate | undefined, free?: bigint): string {
  if (entry?.preset != null) return plain((sendableOf(b, estimate, free) * BigInt(entry.preset)) / 100n, b.decimals);
  return entry?.text ?? "";
}

/**
 * Whether one token's amount can go to review, and if not, why. "committed": it takes strategies' money too, which Review asks the
 * owner to confirm with the master password (live only: a paper withdrawal can't take it, "notFree").
 */
export type RowStatus = "ready" | "committed" | "empty" | "invalid" | "above" | "notFree" | "fee";

export function rowStatus(b: Balance, planned: Planned, text: string, estimate: WithdrawEstimate | undefined, free?: bigint, live = false): RowStatus {
  if (!text.trim()) return "empty";
  if (planned.amount <= 0n) return "invalid";
  if (planned.amount > BigInt(b.amount)) return "above";
  if (b.asset === NATIVE && estimate?.max === "0") return "fee";
  if (committedOf(planned.amount, free) > 0n) return live ? "committed" : "notFree";
  return "ready";
}

/** A row that can go on to Review. */
export const canGo = (status: RowStatus): boolean => status === "ready" || status === "committed";

/** What the recipient gets: a native amount the fee doesn't fit beside is sent as the balance minus the fee, as the engine does. */
export function receivedOf(p: Planned, nativeEstimate: WithdrawEstimate | undefined): bigint {
  return p.asset === NATIVE && nativeEstimate && p.amount > BigInt(nativeEstimate.max) ? BigInt(nativeEstimate.max) : p.amount;
}

/**
 * What the source wallet holds after the transfer. A token loses what is sent; the chain's coin loses what is sent and every
 * fee, so it is an estimate ("about"), and never below zero. Tokens and the coin that end at zero are left out.
 */
export function remainingAfter(
  balances: readonly Balance[],
  plan: readonly Planned[],
  received: (p: Planned) => bigint,
  totalFee: bigint,
): { balance: Balance; amount: bigint }[] {
  return balances
    .map((balance) => {
      const sent = plan.find((p) => p.asset === balance.asset);
      const out = (sent ? received(sent) : 0n) + (balance.asset === NATIVE && plan.length > 0 ? totalFee : 0n);
      const left = BigInt(balance.amount) - out;
      return { balance, amount: left > 0n ? left : 0n };
    })
    .filter((r) => r.amount > 0n);
}

/** The address shape of a chain: a first check before the server's (which also refuses zero, burn and system addresses). */
export function looksLikeAddress(chain: ChainKey, address: string): boolean {
  if (chain === "solana" || chain === "solana-devnet") return SOLANA_SHAPE.test(address);
  return EVM_SHAPE.test(address);
}

const EVM_SHAPE = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_SHAPE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Why a typed address can't be used: not an address, one of the other network family, a checksum that fails, or the sending wallet. */
export type AddressProblem = "format" | "network" | "checksum" | "self";

/**
 * The local check of a typed recipient: the chain's shape, then the sending wallet itself, then the checksum (EIP-55 on EVM
 * chains, 32 bytes of base58 on Solana). Nothing is corrected: the address is used exactly as typed or refused.
 */
export function addressProblem(wallet: { chain: ChainKey; address: string }, address: string): AddressProblem | null {
  if (!address) return null;
  if (!looksLikeAddress(wallet.chain, address)) return otherFamily(wallet.chain, address) ? "network" : "format";
  if (address.toLowerCase() === wallet.address.toLowerCase()) return "self";
  if (checkAddress(wallet.chain, address)?.level === "error") return CHAINS[wallet.chain].kind === "evm" ? "checksum" : "format";
  return null;
}

/** The other address family than `chain`'s, when `address` belongs to it: a Solana address on an EVM chain or the reverse. */
export function otherFamily(chain: ChainKey, address: string): "EVM" | "Solana" | null {
  const solana = CHAINS[chain].kind === "solana";
  if (!solana && SOLANA_SHAPE.test(address) && checkAddress("solana", address)?.level === "ok") return "Solana";
  if (solana && EVM_SHAPE.test(address)) return "EVM";
  return null;
}

/** An EVM address in one case only: valid, but it carries no checksum that would catch a typo. */
export const lacksChecksum = (chain: ChainKey, address: string): boolean => checkAddress(chain, address)?.level === "warn";

/** The EVM chain id an EIP-681 payment link names ("ethereum:0x…@56"); null when it names none. */
export function linkChainId(text: string): number | null {
  const m = /^ethereum:(?:pay-)?0x[0-9a-fA-F]{40}@(\d+)/i.exec(text.trim());
  return m ? Number(m[1]) : null;
}

/**
 * The address a scanned or pasted text holds: a bare address, or a payment link ("ethereum:0x…@1?value=1", "solana:Addr?amount=1").
 * Null when none of it is an address of `chain`.
 */
export function addressFromText(chain: ChainKey, text: string): string | null {
  const raw = text.trim();
  const candidates = [raw, raw.replace(/^[a-z][a-z0-9+.-]*:(\/\/)?/i, "").split(/[?@/]/)[0] ?? ""];
  return candidates.find((c) => looksLikeAddress(chain, c)) ?? null;
}

/**
 * Where one transfer stands, in the words the owner needs: nothing left the wallet (not_sent), waiting to be signed (queued),
 * signed and on its way (submitted), sent and waiting for the network (awaiting), done (confirmed), refused after it was sent
 * (failed), or a signed transaction whose fate is not settled yet (unknown: never offer to send again until it is).
 */
export type TransferPhase = "queued" | "submitted" | "awaiting" | "confirmed" | "not_sent" | "failed" | "unknown";

type Tracked = Pick<Execution, "status" | "fundsStatus" | "phase" | "transactionSubmitted"> & Partial<Pick<Execution, "error">>;

/** How the engine words an end the chain has proven (engine/executor.ts): the transaction was refused, or never landed and never can. */
const PROVEN = /^(On-chain failure|Transaction expired before inclusion \(max attempts)/;

/**
 * A transfer that ended after something was signed, without a proof that the money stayed. The server says UNVERIFIED of every failed transfer
 * that was ever signed, a refused one too; what is not proven stays in doubt, so that nobody sends twice.
 */
export const fateUnknown = (ex: Pick<Execution, "status" | "fundsStatus"> & Partial<Pick<Execution, "error">>): boolean =>
  (ex.fundsStatus === "UNVERIFIED" || ex.fundsStatus === "IN_FLIGHT") && TERMINAL_STATUSES.includes(ex.status) && !PROVEN.test(ex.error ?? "");

export function transferPhase(ex: Tracked): TransferPhase {
  switch (ex.status) {
    case "confirmed":
      return "confirmed";
    case "failed":
    case "cancelled":
    case "skipped":
      if (ex.fundsStatus === "NOT_SENT" || ex.transactionSubmitted === false) return "not_sent";
      // The chain confirmed the transfer even though the record ended otherwise: the money arrived.
      if (ex.fundsStatus === "TRANSFERRED") return "confirmed";
      if (fateUnknown(ex)) return "unknown";
      return "failed";
    case "signed":
      return "submitted";
    case "submitted":
      return "awaiting";
    default:
      return ex.phase === "CONFIRMING" ? "awaiting" : ex.phase === "SIGNED" ? "submitted" : "queued";
  }
}

/** A whole send (one or several assets) as one result; `partial` when some arrived and the others ended without arriving. */
export type TransferOutcome = TransferPhase | "partial";

const IN_FLIGHT: readonly TransferPhase[] = ["queued", "submitted", "awaiting"];

export function transferOutcome(phases: readonly TransferPhase[], notQueued = 0): TransferOutcome {
  if (phases.length === 0) return notQueued > 0 ? "not_sent" : "queued";
  // Assets of the plan that never got queued count as not sent.
  if (notQueued > 0) return transferOutcome([...phases, ...Array<TransferPhase>(notQueued).fill("not_sent")]);
  // An unsettled transaction outranks everything: the owner must not act on a guess.
  if (phases.includes("unknown")) return "unknown";
  // Still moving: the earliest stage among those in flight.
  const moving = IN_FLIGHT.find((p) => phases.includes(p));
  if (moving) return moving;
  if (phases.every((p) => p === "confirmed")) return "confirmed";
  if (phases.includes("confirmed")) return "partial";
  return phases.includes("failed") ? "failed" : "not_sent";
}

const ENDS: Partial<Record<TransferOutcome, Mood>> = { confirmed: "glad", partial: "partial", not_sent: "sad", failed: "sad", unknown: "check" };

/** What the mascot does over a send: how it ended, or the step the engine took last; it waits with a transfer that waits for gas, the vault, a node or a hold. */
export function sendMood(
  outcome: TransferOutcome,
  transfers: readonly (Pick<Execution, "status" | "phase" | "updatedAt"> & Partial<Pick<Execution, "error">>)[],
): Mood {
  const end = ENDS[outcome];
  if (end) return end;
  const [latest] = transfers.filter(workMood).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return (latest && workMood(latest)) ?? "wait";
}

/** A retry is offered only where nothing can have left the wallet. */
export const canRetry = (ex: Tracked): boolean => ex.status === "failed" && transferPhase(ex) === "not_sent";

type Buyer = Pick<Strategy, "walletId" | "chain" | "lanes" | "triggerAssets" | "allocation" | "lifecycle">;

/** Mirrors what the engine credits (planner.ts: singleChainShareOf, laneShareOf); the two must say the same. */
function buysWith(s: Buyer, baskets: readonly Pick<Basket, "id" | "chain" | "items">[], chain: ChainKey, asset: string): boolean {
  const ids = s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds;
  const lanes = s.lanes.length > 0;
  // What a basket buys is never spent again; a strategy across chains looks at the items of this chain only.
  const bought = baskets
    .filter((b) => ids.includes(b.id))
    .some((b) =>
      b.items.some((i) => {
        const at = itemChain(i, b);
        return (!lanes || at === chain) && [i.token, ...(i.alternatives ?? [])].some((t) => normalizeAsset(at, t) === asset);
      }),
    );
  if (bought) return false;
  if (lanes) {
    // Money moves between chains only as USDT or USDC: nothing else is taken on any of its wallets.
    const coin = StableCoin.options.find((c) => laneCoinAddress(chain, c) === asset);
    if (!coin) return false;
    const home = laneCoinAddress(s.chain, coin);
    return s.triggerAssets.some((t) => t === "*" || normalizeAsset(s.chain, t) === home);
  }
  // The chain's coin pays fees: "any token" never includes it.
  if (asset === NATIVE) return s.triggerAssets.includes(NATIVE);
  return s.triggerAssets.some((t) => t === "*" || normalizeAsset(s.chain, t) === asset);
}

/** Which of `assets`, sent to this wallet, no strategy using it would buy with; null when no strategy uses it. A closed one buys nothing; a paused one may go on. */
export function notInvested(
  strategies: readonly Buyer[],
  baskets: readonly Pick<Basket, "id" | "chain" | "items">[],
  wallet: { id: string; chain: ChainKey },
  assets: readonly string[],
): string[] | null {
  const users = strategies.filter((s) => s.walletId === wallet.id || s.lanes.some((l) => l.walletId === wallet.id));
  if (users.length === 0) return null;
  const buyers = users.filter((s) => s.lifecycle !== "closing" && s.lifecycle !== "settlement_pending");
  return assets.filter((a) => !buyers.some((s) => buysWith(s, baskets, wallet.chain, normalizeAsset(wallet.chain, a))));
}

/** Recipients that get all of it bought with come first; the order within each half stays. */
export function investedFirst<T>(list: readonly T[], leftBy: (item: T) => string[] | null): T[] {
  const invests = (item: T) => Number(leftBy(item)?.length === 0);
  return [...list].sort((a, b) => invests(b) - invests(a));
}
