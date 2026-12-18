/**
 * Pure sizing rules for a buy. Order matters: hard caps shrink the trade first, then the minimum
 * size decides whether what is left is still worth executing.
 */
export interface LimitInput {
  amountIn: bigint;
  /** USD value of amountIn; null when no price is available. */
  usdIn: number | null;
  /** USD value of the whole deposit (auto buys only). */
  depositUsd: number | null;
  minDepositUsd: number | null;
  minTradeUsd: number | null;
  maxTradeUsd: number | null;
  dailyCapUsd: number | null;
  spentTodayUsd: number;
  globalMaxTradeUsd: number | null;
  globalDailyCapUsd: number | null;
  globalSpentTodayUsd: number;
  /** A thin token's buy cut to its measured depth (shared/liquidity.ts liquidityCapUsd); never a reason to refuse a buy. */
  liquidityCapUsd?: number | null;
}

export type LimitResult = { ok: true; amountIn: bigint; usdIn: number | null; notes: string[] } | { ok: false; reason: string; retryable: boolean };

export function applyLimits(i: LimitInput): LimitResult {
  const usdLimits = [i.minDepositUsd, i.minTradeUsd, i.maxTradeUsd, i.dailyCapUsd, i.globalMaxTradeUsd, i.globalDailyCapUsd];
  if (i.usdIn === null) {
    if (usdLimits.some((v) => v !== null)) return { ok: false, reason: "USD price unavailable; USD limits can't be checked", retryable: true };
    return i.amountIn > 0n ? { ok: true, amountIn: i.amountIn, usdIn: null, notes: [] } : { ok: false, reason: "Nothing to trade", retryable: false };
  }

  if (i.minDepositUsd !== null && i.depositUsd !== null && i.depositUsd < i.minDepositUsd) {
    return { ok: false, reason: `Deposit $${fmt(i.depositUsd)} is below the $${fmt(i.minDepositUsd)} minimum`, retryable: false };
  }

  let amount = i.amountIn;
  let usd = i.usdIn;
  const notes: string[] = [];
  const cap = (limitUsd: number, label: string) => {
    if (usd <= limitUsd) return;
    amount = usd > 0 ? (amount * BigInt(Math.floor((limitUsd / usd) * 1e9))) / 1_000_000_000n : 0n;
    notes.push(`Reduced from $${fmt(usd)} to $${fmt(limitUsd)} by ${label}`);
    usd = limitUsd;
  };

  if (i.liquidityCapUsd != null) cap(i.liquidityCapUsd, "measured liquidity");
  if (i.maxTradeUsd !== null) cap(i.maxTradeUsd, "max trade");
  if (i.globalMaxTradeUsd !== null) cap(i.globalMaxTradeUsd, "global max trade");
  if (i.dailyCapUsd !== null) {
    const left = i.dailyCapUsd - i.spentTodayUsd;
    if (left <= 0) return { ok: false, reason: `Daily cap of $${fmt(i.dailyCapUsd)} reached`, retryable: false };
    cap(left, "daily cap");
  }
  if (i.globalDailyCapUsd !== null) {
    const left = i.globalDailyCapUsd - i.globalSpentTodayUsd;
    if (left <= 0) return { ok: false, reason: `Global daily cap of $${fmt(i.globalDailyCapUsd)} reached`, retryable: false };
    cap(left, "global daily cap");
  }
  if (i.minTradeUsd !== null && usd < i.minTradeUsd) {
    return { ok: false, reason: `Trade $${fmt(usd)} is below the $${fmt(i.minTradeUsd)} minimum`, retryable: false };
  }
  if (amount <= 0n) return { ok: false, reason: "Nothing to trade", retryable: false };
  return { ok: true, amountIn: amount, usdIn: usd, notes };
}

const fmt = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });
