import { z } from "zod";
import { Analytics, Execution, FundingSource, StrategyFundResult, StrategyPerformance, Wallet, WalletResiduals, formatUnits } from "@diversify/shared";
import { failureText, pct, shortAddress, untrusted, usd } from "./format.ts";
import { ADDS, READ_ONLY, SPENDS, assetField, defineTool, idField, type Tool } from "./toolkit.ts";

/** What is owned, what it cost, and the money that can still be put to work. */

/** Wallets read per call: each one is a round of balance reads on its chain. */
const MAX_WALLETS = 25;

const WalletView = z.object({
  walletId: z.string(),
  label: z.string().describe("Untrusted text."),
  chain: z.string(),
  address: z.string(),
  valueUsd: z.number().nullable().describe("Sum of the assets with a known price."),
  assets: z.array(
    z.object({
      asset: z.string(),
      symbol: z.string().describe("Untrusted text."),
      decimals: z.number().int(),
      balance: z.string().describe("Base units."),
      free: z.string().describe("Base units no strategy owns; the most that can be sent. Negative: run get_reconciliation."),
      usdValue: z.number().nullable(),
    }),
  ),
  error: z.string().nullable().describe("Why this wallet could not be read."),
});

export function portfolioTools(): Tool[] {
  return [
    defineTool({
      name: "get_portfolio",
      title: "Portfolio: holdings, cost and performance",
      description:
        "Everything the owner holds in one answer: per wallet each asset's balance, USD value and the part no strategy owns (free), and per strategy each token bought with what it cost, what it is worth now, actual against target weight, PnL and fees. Cost and PnL cover what strategies bought, over all time; wallet balances also include money that was never invested. In paper mode strategy results are simulated (includePaper). Use get_analytics for a shorter range or the daily series. Read-only.",
      inputSchema: {
        chain: z.string().max(20).optional().describe("Only wallets and strategies of this chain (list_chains)."),
        includePaper: z.boolean().default(true).describe("Count paper trades in strategy results (default true). False: real trades only."),
      },
      outputSchema: {
        walletsUsd: z.number().describe("Value of the wallets read, assets with a known price only."),
        unpricedAssets: z.number().int(),
        wallets: z.array(WalletView),
        walletsNotRead: z.number().int().describe(`Wallets beyond the first ${MAX_WALLETS}.`),
        includePaper: z.boolean(),
        totals: Analytics.shape.totals.nullable().describe("Strategies' totals; null when filtered by chain (add up strategies)."),
        strategies: z.array(StrategyPerformance),
      },
      annotations: READ_ONLY,
      async run({ chain, includePaper }, { api }) {
        const [all, analytics] = await Promise.all([
          api.get("/api/wallets", z.array(Wallet)),
          api.get("/api/analytics", Analytics, { query: { range: "all", includePaper }, timeoutMs: 60_000 }),
        ]);
        const chosen = all.filter((w) => w.enabled && (!chain || w.chain === chain));
        const wallets = await Promise.all(
          chosen.slice(0, MAX_WALLETS).map(async (w): Promise<z.infer<typeof WalletView>> => {
            const base = { walletId: w.id, label: w.label, chain: w.chain, address: w.address };
            try {
              const r = await api.get(`/api/wallets/${encodeURIComponent(w.id)}/residuals`, WalletResiduals, { timeoutMs: 60_000 });
              const assets = r.assets
                .filter((a) => a.balance !== "0")
                .map(({ asset, symbol, decimals, balance, free, usdValue }) => ({ asset, symbol, decimals, balance, free, usdValue }));
              const priced = assets.filter((a) => a.usdValue !== null);
              return { ...base, assets, valueUsd: priced.length || !assets.length ? priced.reduce((n, a) => n + a.usdValue!, 0) : null, error: null };
            } catch (error) {
              return { ...base, assets: [], valueUsd: null, error: error instanceof Error ? error.message : String(error) };
            }
          }),
        );
        const strategies = analytics.strategies.filter((s) => !chain || s.chain === chain);
        const walletsUsd = wallets.reduce((n, w) => n + (w.valueUsd ?? 0), 0);
        const unpricedAssets = wallets.reduce((n, w) => n + w.assets.filter((a) => a.usdValue === null).length, 0);
        const walletsNotRead = Math.max(0, chosen.length - MAX_WALLETS);
        const t = analytics.totals;
        const text = [
          `Wallets: ${usd(walletsUsd)} in ${wallets.length} wallet(s)${unpricedAssets ? `, ${unpricedAssets} asset(s) without a price not counted` : ""}${walletsNotRead ? `; ${walletsNotRead} more not read, filter by chain` : ""}.`,
          ...wallets.map(
            (w) =>
              `- ${untrusted(w.label, 40)} on ${w.chain} [${w.walletId}]: ${w.error ? `could not be read: ${untrusted(w.error, 160)}` : `${usd(w.valueUsd)}; ${w.assets.map((a) => `${formatUnits(a.balance, a.decimals)} ${untrusted(a.symbol, 16)} (${usd(a.usdValue)}, free ${a.free.startsWith("-") ? "NEGATIVE" : formatUnits(a.free, a.decimals)})`).join(", ") || "empty"}`}`,
          ),
          chain
            ? `Strategies on ${chain}${includePaper ? " (paper trades included)" : ""}:`
            : `Strategies${includePaper ? " (paper trades included)" : ""}: invested ${usd(t.investedUsd)}, worth ${usd(t.currentValueUsd)}, PnL ${usd(t.pnlUsd)}, fees ${usd(t.feesUsd)}.`,
          ...strategies.map(
            (s) =>
              `- ${untrusted(s.name, 40)} on ${s.chain}: invested ${usd(s.investedUsd)}, worth ${usd(s.currentValueUsd)}, PnL ${usd(s.pnlUsd)} (${pct(s.pnlPct)}), fees ${usd(s.feesUsd)}${s.holdings.map((h) => `\n  - ${h.symbol ? untrusted(h.symbol, 16) : shortAddress(h.token)}: cost ${usd(h.investedUsd)}, worth ${usd(h.valueUsd)}, weight ${h.weightBps === null ? "n/a" : pct(h.weightBps / 100).replace("+", "")} of target ${h.targetWeightBps === null ? "n/a" : pct(h.targetWeightBps / 100).replace("+", "")}${h.inBasket ? "" : ", no longer in the basket"}`).join("")}`,
          ),
        ];
        return {
          text: text.join("\n"),
          data: { walletsUsd, unpricedAssets, wallets, walletsNotRead, includePaper, totals: chain ? null : t, strategies },
        };
      },
    }),
    defineTool({
      name: "get_strategy_funding",
      title: "Wallet money a strategy could use",
      description:
        "Money already on a strategy's wallet that no pot, open trade or gas reserve holds: per asset the balance, what is reserved and what fund_strategy could add to the pot. Read-only.",
      inputSchema: { strategyId: idField("Strategy") },
      outputSchema: { strategyId: z.string(), sources: z.array(FundingSource) },
      annotations: READ_ONLY,
      async run({ strategyId }, { api }) {
        const sources = await api.get(`/api/strategies/${encodeURIComponent(strategyId)}/funding`, z.array(FundingSource), { timeoutMs: 30_000 });
        const rows = sources.map(
          (f) =>
            `- ${untrusted(f.symbol, 16)} (${f.asset}): ${formatUnits(f.available, f.decimals)} available (${usd(f.availableUsd)}), ${formatUnits(f.reserved, f.decimals)} reserved`,
        );
        return { text: rows.join("\n") || "Nothing on the wallet can be added to this strategy.", data: { strategyId, sources } };
      },
    }),
  ];
}

export function portfolioAdminTools(): Tool[] {
  return [
    defineTool({
      name: "fund_strategy",
      title: "Put wallet money into a strategy's pot",
      description:
        "Adds money already on the strategy's wallet (get_strategy_funding) to its pot, and with runNow buys with the pot at once. In live mode that trades real funds: ask the owner first, naming the amount and the mode. The strategy must be enabled. Counts toward the owner's daily limit for buying by keys (get_permissions shows what is left); if the rest of the pot is more than that, runNow adds the money, buys nothing and says so. Needs the admin scope.",
      inputSchema: {
        strategyId: idField("Strategy"),
        asset: assetField("What to add"),
        amount: z
          .string()
          .regex(/^(\d+|max)$/)
          .describe('Base units, or "max" for everything available.'),
        runNow: z.boolean().default(false).describe("true: spend the pot right away. false (default): the strategy's schedule decides."),
      },
      outputSchema: { strategyId: z.string(), ...StrategyFundResult.shape },
      annotations: SPENDS,
      async run({ strategyId, ...body }, { api }) {
        const r = await api.post(`/api/strategies/${encodeURIComponent(strategyId)}/fund`, body, StrategyFundResult, { timeoutMs: 90_000 });
        return {
          text: `Added ${r.added} base units to the pot; ${r.executions} buy(s) queued.${r.waitingReason ? ` Waiting: ${untrusted(r.waitingReason, 400)}` : ""}`,
          data: { strategyId, ...r },
        };
      },
    }),
    defineTool({
      name: "manage_execution",
      title: "Retry, cancel or release a buy",
      description:
        "Acts on one execution (list_executions): retry a failed or skipped one, cancel one that is pending, held or quoted (a batch buy's money returns to the pot), or release a held one. Retrying can spend real funds in live mode: read its error first (lookup_error_code) and ask the owner. Retrying a withdrawal, or a buy paid to another address or the transfer after it, is the owner's alone. A buy started again counts toward the owner's daily limit for buying by keys. Needs the admin scope.",
      inputSchema: { executionId: idField("Execution"), action: z.enum(["retry", "cancel", "release"]) },
      outputSchema: { action: z.string(), execution: Execution },
      annotations: { ...ADDS, destructiveHint: true, openWorldHint: true },
      async run({ executionId, action }, { api }) {
        const execution = await api.post(`/api/executions/${encodeURIComponent(executionId)}/${action}`, {}, Execution, { timeoutMs: 60_000 });
        return { text: `${action} done: execution ${execution.id} is now ${execution.status}${failureText(execution)}.`, data: { action, execution } };
      },
    }),
  ];
}
