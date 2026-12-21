import {
  buildErrorReport,
  errorCodeOf,
  type Basket,
  type ChainKey,
  type ErrorReport,
  type Execution,
  type FailureSeen,
  type Strategy,
  type Token,
} from "@diversify/shared";

const HOUR_MS = 3_600_000;

/** Failures of a real month, by how often they were counted on 2026-12-21: one coin shortage 37 times, a premium that never closed, a few price moves. */
function measured(tokenOf: (chain: ChainKey, symbol: string) => string): FailureSeen[] {
  const seen = (n: number, hoursApart: number, text: string, strategyId: string, chain: ChainKey, token: string, usd: number): FailureSeen[] =>
    Array.from({ length: n }, (_, i) => ({
      code: errorCodeOf(text)!,
      at: new Date(Date.now() - (i + 1) * hoursApart * HOUR_MS).toISOString(),
      text,
      strategyId,
      chain,
      token,
      subject: `${strategyId}|${token}`,
      usd,
    }));
  const tsla = tokenOf("ethereum", "TSLAx");
  return [
    ...seen(37, 6, "Balance is within the gas reserve (SOL)", "s_sol", "solana", tokenOf("solana", "BONK"), 5),
    ...seen(12, 5, "Deferred: TSLA: DEX price is 4.05% above the share price ($341.20), limit 2%; returned to the pot", "s_mix", "ethereum", tsla, 12),
    ...seen(
      3,
      30,
      'Deferred: the price kept moving past the quote: Simulation failed (swap): {"InstructionError":[3,{"Custom":6001}]}; returned to the pot',
      "s_sol",
      "solana",
      tokenOf("solana", "WIF"),
      10,
    ),
    ...seen(2, 50, 'On-chain failure (swap): {"InstructionError":[3,{"Custom":6020}]}', "s_sol", "solana", tokenOf("solana", "JUP"), 10),
  ];
}

/** GET /api/errors over the mock's own executions; `errors` (?mock=errors) adds a month of repeated ones. */
export function mockErrorReport(
  db: { executions: readonly Execution[]; strategies: readonly Strategy[]; baskets: readonly Basket[]; tokens: readonly Token[] },
  q: { days: number; strategyId?: string | undefined },
  errors: boolean,
): ErrorReport {
  const find = (chain: ChainKey, address: string) => db.tokens.find((t) => t.chain === chain && t.address === address);
  const since = new Date(Date.now() - q.days * 24 * HOUR_MS).toISOString();
  const subject = (e: Execution) => `${e.strategyId ?? e.walletId}|${e.assetOut ?? e.assetIn}`;
  const succeededAt = new Map<string, string>();
  for (const e of db.executions) if (e.status === "confirmed" && e.updatedAt > (succeededAt.get(subject(e)) ?? "")) succeededAt.set(subject(e), e.updatedAt);
  const own = db.executions.flatMap((e): FailureSeen[] => {
    const code = e.status === "confirmed" || e.status === "cancelled" ? null : errorCodeOf(e.error, e.errorCode);
    if (!code) return [];
    return [
      {
        code,
        at: e.updatedAt,
        text: e.error ?? "",
        strategyId: e.strategyId,
        chain: e.chain,
        token: e.assetOut ?? e.assetIn,
        subject: subject(e),
        usd: e.usdValue,
      },
    ];
  });
  const extra =
    errors && db.strategies.length ? measured((chain, symbol) => db.tokens.find((t) => t.chain === chain && t.symbol === symbol)?.address ?? symbol) : [];
  return buildErrorReport({
    since,
    days: q.days,
    failures: [...own, ...extra].filter((f) => f.at >= since && (!q.strategyId || f.strategyId === q.strategyId)),
    succeededAt,
    strategy: (id) => {
      const s = db.strategies.find((x) => x.id === id);
      if (!s) return null;
      const ids = s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds;
      return {
        name: s.name,
        gone: s.lifecycle === "closing" || s.lifecycle === "archived",
        basketOf: (_, token) => (db.baskets.find((b) => ids.includes(b.id) && b.items.some((i) => i.token === token))?.id ?? ids[0]) || null,
        settings: {
          slippageBps: s.slippageBps,
          maxPriceImpactBps: s.maxPriceImpactBps,
          maxFeePct: s.maxFeePct,
          maxTradeUsd: s.maxTradeUsd,
          minTradeUsd: s.minTradeUsd,
          dailyCapUsd: s.dailyCapUsd,
          minLiquidityUsd: s.minLiquidityUsd,
          "stockRules.maxPremiumPct": s.stockRules.maxPremiumPct,
          "stockRules.maxLastClosePremiumPct": s.stockRules.maxLastClosePremiumPct,
        },
      };
    },
    token: (chain, address) => {
      const t = find(chain, address);
      return {
        symbol: t?.symbol ?? null,
        stock: t?.assetClass === "stock",
        otherIssuers: Boolean(t?.stock && db.tokens.some((o) => o !== t && o.stock?.ticker === t.stock?.ticker)),
      };
    },
  });
}
