import { NATIVE } from "@diversify/shared";
import type { DetectedDeposit } from "../types.ts";

export const WSOL_MINT = "So11111111111111111111111111111111111111112";

/** What a swap leaves on the wallet: one that buys wrapped SOL pays plain SOL (Jupiter unwraps it, wrapAndUnwrapSol), so it is measured and sent on as SOL. */
export const receivedAsset = (asset: string): string => (asset === WSOL_MINT ? NATIVE : asset);

/** Structural slices of an RPC jsonParsed transaction, so fixtures and kit's response types both fit. */
type Num = bigint | number;

export interface TokenBalanceEntry {
  /** A number in getTransaction responses, a bigint in simulateTransaction responses (kit upcasts integers it does not know). */
  accountIndex: Num;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string };
}

export interface BalanceMeta {
  preBalances: readonly Num[];
  postBalances: readonly Num[];
  preTokenBalances?: readonly TokenBalanceEntry[] | null;
  postTokenBalances?: readonly TokenBalanceEntry[] | null;
}

export interface ParsedTransaction {
  slot: Num;
  blockTime: Num | null;
  meta: (BalanceMeta & { err: unknown }) | null;
  transaction: { message: { accountKeys: readonly { pubkey: string; signer: boolean }[] } };
}

export interface TokenDelta {
  accountIndex: number;
  mint: string;
  delta: bigint;
}

/** Per token account owned by `owner`: how its balance changed in the tx (accounts opened or closed count from/to zero). */
export function tokenBalanceDeltas(meta: BalanceMeta, owner: string): TokenDelta[] {
  const rows = new Map<number, { mint: string; pre: bigint; post: bigint }>();
  for (const b of meta.preTokenBalances ?? []) {
    if (b.owner === owner) rows.set(Number(b.accountIndex), { mint: b.mint, pre: BigInt(b.uiTokenAmount.amount), post: 0n });
  }
  for (const b of meta.postTokenBalances ?? []) {
    if (b.owner !== owner) continue;
    const accountIndex = Number(b.accountIndex);
    rows.set(accountIndex, { mint: b.mint, pre: rows.get(accountIndex)?.pre ?? 0n, post: BigInt(b.uiTokenAmount.amount) });
  }
  return [...rows].sort(([a], [b]) => a - b).map(([accountIndex, row]) => ({ accountIndex, mint: row.mint, delta: row.post - row.pre }));
}

export function lamportDelta(meta: BalanceMeta, index: number): bigint | null {
  const pre = meta.preBalances[index];
  const post = meta.postBalances[index];
  return pre === undefined || post === undefined ? null : BigInt(post) - BigInt(pre);
}

/** The rent of the accounts of `mint` that this transaction opened for `owner`, by its own balances. Wrapped SOL sent into one is not rent. */
export function openedRent(meta: BalanceMeta, owner: string, mint: string): bigint {
  const there = new Set((meta.preTokenBalances ?? []).map((b) => Number(b.accountIndex)));
  let rent = 0n;
  for (const b of meta.postTokenBalances ?? []) {
    if (b.owner !== owner || b.mint !== mint || there.has(Number(b.accountIndex))) continue;
    const gained = (lamportDelta(meta, Number(b.accountIndex)) ?? 0n) - (mint === WSOL_MINT ? BigInt(b.uiTokenAmount.amount) : 0n);
    if (gained > 0n) rent += gained;
  }
  return rent;
}

/**
 * Incoming transfers to `wallet` in one transaction, one entry per balance that grew: native SOL
 * (logIndex -1) and each token account (logIndex = its account index). A transaction the wallet
 * signed is skipped: those are our own swaps and forwards, and counting what they deliver would make
 * the engine buy again with its own proceeds.
 */
export function extractDeposits(signature: string, tx: ParsedTransaction, wallet: string): DetectedDeposit[] {
  const meta = tx.meta;
  if (!meta || meta.err != null) return [];

  const keys = tx.transaction.message.accountKeys;
  if (keys.some((k) => k.signer && k.pubkey === wallet)) return [];

  const from = keys.find((k) => k.signer)?.pubkey ?? null;
  const height = BigInt(tx.slot);
  const timestamp = tx.blockTime == null ? null : Number(tx.blockTime) * 1000;
  const deposits: DetectedDeposit[] = [];

  const walletIndex = keys.findIndex((k) => k.pubkey === wallet);
  const lamports = walletIndex >= 0 ? lamportDelta(meta, walletIndex) : null;
  if (lamports !== null && lamports > 0n) {
    deposits.push({ txHash: signature, logIndex: -1, asset: NATIVE, amount: lamports, from, height, timestamp });
  }
  for (const { accountIndex, mint, delta } of tokenBalanceDeltas(meta, wallet)) {
    if (delta > 0n) deposits.push({ txHash: signature, logIndex: accountIndex, asset: mint, amount: delta, from, height, timestamp });
  }
  return deposits;
}

/**
 * How much of `asset` `owner` gained in a tx (never negative). Native balances are measured at
 * `ownerIndex`; `feePaid` is added back when the owner paid the fee, so a swap's output is not
 * understated by the fee. A swap into native SOL closes the owner's wSOL account, which also pays out
 * the wSOL (and rent) the account held before; that is not swap output, so it is taken back off.
 */
export function receivedAmount(meta: BalanceMeta, owner: string, asset: string, ownerIndex: number | null, feePaid: bigint): bigint {
  let total = 0n;
  if (asset === NATIVE) {
    const delta = ownerIndex === null ? null : lamportDelta(meta, ownerIndex);
    total = delta === null ? 0n : delta + feePaid;
    for (const row of tokenBalanceDeltas(meta, owner)) {
      const drained = row.mint === WSOL_MINT ? lamportDelta(meta, row.accountIndex) : null;
      if (drained !== null && drained < 0n) total += drained;
    }
  } else {
    for (const d of tokenBalanceDeltas(meta, owner)) if (d.mint === asset) total += d.delta;
  }
  return total > 0n ? total : 0n;
}

/**
 * Why a transaction does not spend exactly `amount` of `mint` from `owner` (null when it does): the owner's accounts of that coin
 * go down by the amount, no other token of the owner's goes down, and its SOL (at `ownerIndex`) by no more than `maxLamports`.
 * `atMost`: spending less is fine too (a swap through an order book leaves what doesn't fill a lot). With native SOL as the coin the
 * amount is part of the SOL. wSOL counts as SOL: a swap closes the owner's wSOL account, which pays what it held back as SOL.
 */
export function exactSpendError(
  meta: BalanceMeta,
  owner: string,
  ownerIndex: number,
  spend: { mint: string; amount: bigint; maxLamports: bigint; atMost?: boolean },
): string | null {
  const deltas = tokenBalanceDeltas(meta, owner);
  const coin = deltas.filter((d) => d.mint === spend.mint).reduce((sum, d) => sum + d.delta, 0n);
  const native = spend.mint === NATIVE;
  if (spend.atMost && !native && -coin > spend.amount) return `it would move ${-coin} of the coin, more than the ${spend.amount} being swapped`;
  if (!spend.atMost && coin !== -spend.amount) return `it would move ${-coin} of the coin, not exactly the ${spend.amount} being deposited`;
  if (deltas.some((d) => d.mint !== spend.mint && d.mint !== WSOL_MINT && d.delta < 0n)) return "it would take another token of the wallet's";
  const sol = lamportDelta(meta, ownerIndex);
  if (sol === null) return "the simulation shows no SOL balance for the wallet";
  const wsol = spend.mint === WSOL_MINT ? 0n : deltas.filter((d) => d.mint === WSOL_MINT && d.delta < 0n).reduce((sum, d) => sum + d.delta, 0n);
  const taken = -(sol + wsol);
  const allowed = spend.maxLamports + (native ? spend.amount : 0n);
  if (taken > allowed) return `it would take ${taken} lamports of SOL, more than the ${native ? "amount, " : ""}fee and rent allowed (${allowed})`;
  return null;
}
