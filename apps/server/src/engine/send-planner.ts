import { NATIVE, type SendRefusalCode } from "@diversify/shared";
import type { TransferFacts } from "../chains/types.ts";

/**
 * What a send of several assets takes from the wallet, asset by asset (ADR 0035). Pure: the caller gathers what the chain and the books
 * say at one moment, this decides. The rules are those of a single withdrawal (ADR 0006): only free money, unless the owner takes what is
 * credited to strategies with the master password; every transfer's network fee and rent is set apart in the chain's coin before the
 * next one is looked at, and the coin itself comes last, so its "max" is what is left after all of them.
 */
export interface SendAsk {
  asset: string;
  amount: bigint | "max";
}

/** What of an asset on the wallet is spoken for: open credits of its strategies, and open operations. */
export interface SpokenFor {
  credited: bigint;
  flying: bigint;
}

export interface PlannedSend {
  asset: string;
  amount: bigint;
  /** What may be sent without the password, and what more with it. */
  free: bigint;
  credited: bigint;
  /** Null: it is sent. */
  refusal: { code: SendRefusalCode; passwordHelps: boolean; detail: string | null } | null;
  /** What arrives; null: known only after the transfer. */
  receives: bigint | null;
  /** The coin kept for its network fee and rent, and the part of that the free coin doesn't cover. */
  reserve: bigint;
  feeShort: bigint;
  /** Taken from strategies' credits: of the asset, and of the coin for a token's fee. */
  committed: bigint;
  committedFee: bigint;
}

export interface SendInputs {
  asks: readonly SendAsk[];
  /** By asset; the coin's are always there. */
  facts: ReadonlyMap<string, TransferFacts>;
  spoken: (asset: string) => SpokenFor;
  /** What is kept for a transfer estimated at this ceiling: some more where gas prices move (feeReserveOf). */
  reserveOf: (fee: { maxFee: bigint }) => bigint;
  live: boolean;
  /** The owner confirmed taking strategies' money with the master password. */
  takeCredited: boolean;
}

/** Splits a balance as every spender of free money does: what is in flight first, then the strategies' credits, the rest is free. */
function room(balance: bigint, { credited, flying }: SpokenFor): { free: bigint; credited: bigint } {
  const outside = balance - flying;
  const free = outside - credited;
  if (free > 0n) return { free, credited };
  return { free: 0n, credited: outside > 0n ? outside : 0n };
}

export function planSend(o: SendInputs): PlannedSend[] {
  const factsOf = (asset: string) => {
    const f = o.facts.get(asset);
    if (!f) throw new Error(`send_facts_missing:${asset}`); // the caller reads the coin and every asset it asks about
    return f;
  };
  const coin = factsOf(NATIVE);
  // What is left of the coin as the transfers take their fees out of it.
  const left = room(coin.balance, o.spoken(NATIVE));
  const token = (ask: SendAsk): PlannedSend => {
    const f = factsOf(ask.asset);
    const { free, credited } = room(f.balance, o.spoken(ask.asset));
    const amount = ask.amount === "max" ? free : ask.amount;
    const reserve = o.reserveOf(f) + f.rent;
    const feeShort = reserve > left.free ? reserve - left.free : 0n;
    const committed = amount > free ? amount - free : 0n;
    const plan = { asset: ask.asset, amount, free, credited, receives: arrives(f, amount), reserve, feeShort, committed, committedFee: feeShort };
    const refusal =
      f.blocked !== null
        ? { code: f.blocked.code, passwordHelps: false, detail: f.blocked.detail }
        : refuse(o, { amount, short: committed, credited, fee: feeShort, feeCredited: left.credited });
    if (refusal) return { ...plan, refusal };
    left.free -= reserve - feeShort;
    left.credited -= feeShort;
    return { ...plan, refusal: null };
  };
  const last = (ask: SendAsk): PlannedSend => {
    const reserve = o.reserveOf(coin) + coin.rent;
    // It pays its own fee: what the free part can't pay of it is taken with the amount.
    const feeShort = reserve > left.free ? reserve - left.free : 0n;
    const free = left.free > reserve ? left.free - reserve : 0n;
    const amount = ask.amount === "max" ? free : ask.amount;
    const committed = amount > free ? amount - free + feeShort : 0n;
    const refusal =
      coin.blocked !== null
        ? { code: coin.blocked.code, passwordHelps: false, detail: coin.blocked.detail }
        : refuse(o, { amount, short: committed, credited: left.credited, fee: 0n, feeCredited: 0n });
    return { asset: NATIVE, amount, free, credited: left.credited, receives: amount, reserve, feeShort, committed, committedFee: 0n, refusal };
  };
  const tokens = new Map(o.asks.filter((a) => a.asset !== NATIVE).map((a) => [a.asset, token(a)]));
  return o.asks.map((a) => tokens.get(a.asset) ?? last(a));
}

function refuse(
  { live, takeCredited }: SendInputs,
  need: { amount: bigint; short: bigint; credited: bigint; fee: bigint; feeCredited: bigint },
): PlannedSend["refusal"] {
  if (need.amount <= 0n) return { code: "nothing_to_send", passwordHelps: false, detail: null };
  if (need.short > need.credited) return { code: "not_available", passwordHelps: false, detail: null };
  if (need.fee > need.feeCredited) return { code: "fee_not_free", passwordHelps: false, detail: null };
  if (need.short === 0n && need.fee === 0n) return null;
  // A paper withdrawal can't take strategies' money: it would leave the books without money the wallet still holds.
  if (live && takeCredited) return null;
  return { code: need.short > 0n ? "committed_funds" : "fee_not_free", passwordHelps: live, detail: null };
}

function arrives({ withheld }: TransferFacts, amount: bigint): bigint | null {
  if (withheld === null) return amount;
  if (typeof withheld === "string") return null;
  const kept = (amount * BigInt(withheld.bps) + 9_999n) / 10_000n;
  return amount - (kept < withheld.max ? kept : withheld.max);
}

/** Transactions a send of so many tokens (and the coin) is, where a transaction carries `perTx` of them. */
export const sendTransactions = (tokens: number, coin: boolean, perTx: number): number => Math.ceil(tokens / perTx) + (coin ? 1 : 0);
