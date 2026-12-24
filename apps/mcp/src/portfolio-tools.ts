import { z } from "zod";
import {
  Analytics,
  BY_HAND,
  CASH,
  Execution,
  FundingSource,
  Portfolio,
  Strategy,
  StrategyFundResult,
  StrategyPerformance,
  Wallet,
  WalletResiduals,
  formatUnits,
  rollup,
  rollupBy,
  CHAINS,
  groupKeyOf,
  periodResult,
  PortfolioGroupBy,
  thinSeries,
  yearlyReturn,
  YearlyReturn,
} from "@diversify/shared";
import { failureText, modeNote, pct, shortAddress, units, untrusted, usd } from "./format.ts";
import { ADDS, READ_ONLY, SPENDS, assetField, defineTool, idField, payAmount, payAmountFields, type Tool } from "./toolkit.ts";

/** What is owned, what it cost, and the money that can still be put to work. */

/** Wallets read per call: each one is a round of balance reads on its chain. */
const MAX_WALLETS = 25;

const TRADES = { live: "real trades", paper: "TEST trades, simulated" } as const;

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

const PERIODS = { "7d": 7, "30d": 30, "90d": 90, "365d": 365, all: null } as const;
const MAX_GROUPS = 50;
/** Groups named in the text; the data has up to MAX_GROUPS. */
const TEXT_GROUPS = 12;

const signed = (n: number) => (n > 0 ? `+${usd(n)}` : usd(n));

export function portfolioTools(): Tool[] {
  return [
    defineTool({
      name: "get_portfolio_history",
      title: "Portfolio over time, and what made the result",
      description:
        "How the portfolio did over a period and because of what, by the panel's Portfolio page: worth now, put in, profit; for the period what prices did (gainUsd) apart from money added (addedUsd); the same per asset, strategy, kind or chain, the largest effect first, adding up to the whole; and value against money put in by day. A deposit is never a gain. Real and test trades are never added up (mode). Name what quality lists with the figures: they are less certain. The past says nothing certain about the future. Read-only.",
      inputSchema: {
        mode: Portfolio.shape.mode.optional().describe("live: real trades, paper: test trades. Left out: live once there are any."),
        period: z.enum(["7d", "30d", "90d", "365d", "all"]).default("30d").describe("Longer than the history: counted from the first buy."),
        strategyId: idField("Strategy").optional().describe('One strategy only (list_strategies); "none": what was bought by hand.'),
        groupBy: PortfolioGroupBy.default("asset"),
        points: z.number().int().min(0).max(60).default(30).describe("Days in series: the first, the last, the highest and the lowest stay."),
      },
      outputSchema: {
        mode: Portfolio.shape.mode,
        period: z.enum(["7d", "30d", "90d", "365d", "all"]),
        asOf: z.string(),
        from: z.string().nullable().describe("First day of the period with something bought; null: nothing was bought."),
        now: z.object({
          valueUsd: z.number(),
          investedUsd: z.number().describe("Put in, less what conversions brought back."),
          pnlUsd: z.number(),
          pnlPct: z.number().nullable(),
          feesUsd: z.number().describe("Network fees, not taken off the profit."),
          yearly: YearlyReturn.describe("Money-weighted yearly return since the first buy."),
        }),
        change: z.object({
          gainUsd: z.number().describe("What prices did in the period."),
          addedUsd: z.number(),
          gainPct: z.number().nullable().describe("Of the value at the start plus what was added."),
        }),
        groups: z.array(
          z.object({
            key: z.string(),
            label: z.string().describe("Untrusted text."),
            valueUsd: z.number(),
            sharePct: z.number(),
            pnlUsd: z.number().describe("Since the first buy."),
            gainUsd: z.number().nullable().describe("In the period. Null: this server doesn't give it."),
          }),
        ),
        otherGroups: z
          .object({ count: z.number().int(), valueUsd: z.number(), gainUsd: z.number().nullable() })
          .nullable()
          .describe(`Groups beyond the first ${MAX_GROUPS}, summed.`),
        series: z.array(z.object({ day: z.string(), valueUsd: z.number(), investedUsd: z.number() })),
        quality: z.object({
          skippedBuys: z.number().int().describe("Not counted: neither their cost nor a price of that day is known."),
          staleAssets: z.array(z.string()).describe("No price now: counted at the last one known."),
          indirectAssets: z.array(z.string()).describe("Valued by what an independent source says they are worth, not by their own market."),
          estimatedAssets: z.array(z.string()).describe("Fewer than half of their days have a price of their own: gains by period are rough."),
          otherModeBuys: z.number().int().nullable().describe("Buys of the other mode, not counted. Null with strategyId: not known for one strategy."),
        }),
      },
      annotations: READ_ONLY,
      async run({ mode, period, strategyId, groupBy, points }, { api }) {
        const days = PERIODS[period];
        const book = await api.get("/api/portfolio", Portfolio, {
          query: { ...(mode ? { mode } : {}), ...(strategyId ? { strategyId } : {}), groupBy, ...(days ? { days } : {}) },
          timeoutMs: 60_000,
        });
        const total = rollup(book.positions);
        const change = periodResult(book.series, days);
        const inPeriod = days === null ? book.series : book.series.slice(-days - 1);
        const kinds = new Map(book.assets.map((a) => [a.id, a.kind]));
        const labels: Record<PortfolioGroupBy, (key: string) => string> = {
          asset: (key) => book.assets.find((a) => a.id === key)?.symbol ?? key,
          strategy: (key) => (key === BY_HAND ? "Bought by hand" : (book.strategies.find((s) => s.id === key)?.name ?? key)),
          kind: (key) => key,
          chain: (key) => (key in CHAINS ? CHAINS[key as keyof typeof CHAINS].name : key),
        };
        const gains = book.groups && new Map(book.groups.map((g) => [g.key, g.gainUsd]));
        const all = rollupBy(book.positions, (p) => groupKeyOf(groupBy, p, kinds.get(p.assetId))).map((g) => ({
          key: g.key,
          label: labels[groupBy](g.key),
          valueUsd: g.valueUsd,
          sharePct: g.share,
          pnlUsd: g.pnlUsd,
          gainUsd: gains ? (gains.get(g.key) ?? 0) : null,
        }));
        // What made the result comes first, gain or loss, also when it is sold and worth nothing now.
        if (gains) all.sort((a, b) => Math.abs(b.gainUsd ?? 0) - Math.abs(a.gainUsd ?? 0) || b.valueUsd - a.valueUsd);
        const rest = all.slice(MAX_GROUPS);
        const symbols = (flag: "stale" | "indirect" | "estimated") => book.assets.filter((a) => a[flag]).map((a) => a.symbol);
        const data = {
          mode: book.mode,
          period,
          asOf: book.generatedAt,
          from: inPeriod[0]?.day ?? null,
          now: {
            valueUsd: total.valueUsd,
            investedUsd: total.investedUsd,
            pnlUsd: total.pnlUsd,
            pnlPct: total.pnlPct,
            feesUsd: total.feesUsd,
            yearly: yearlyReturn(book.series),
          },
          change,
          groups: all.slice(0, MAX_GROUPS),
          otherGroups: rest.length
            ? { count: rest.length, valueUsd: rest.reduce((n, g) => n + g.valueUsd, 0), gainUsd: gains ? rest.reduce((n, g) => n + (g.gainUsd ?? 0), 0) : null }
            : null,
          series: thinSeries(inPeriod, points).map(({ day, valueUsd, investedUsd }) => ({ day, valueUsd, investedUsd })),
          quality: {
            skippedBuys: book.skipped,
            staleAssets: symbols("stale"),
            indirectAssets: symbols("indirect"),
            estimatedAssets: symbols("estimated"),
            otherModeBuys: strategyId ? null : book.mode === "live" ? book.buys.paper : book.buys.live,
          },
        };
        const { quality: q, now } = data;
        const hidden = q.otherModeBuys ? [`Not counted: ${q.otherModeBuys} ${book.mode === "live" ? "test" : "real"} buy(s).`] : [];
        const named = (list: string[]) => list.map((s) => untrusted(s, 24)).join(", ");
        const text =
          data.from === null
            ? [
                q.skippedBuys
                  ? `Nothing that can be valued (${TRADES[book.mode]}).`
                  : strategyId
                    ? `This strategy has bought nothing (${TRADES[book.mode]}), or there is no such strategy: list_strategies.`
                    : `Nothing bought yet (${TRADES[book.mode]}).`,
                ...hidden,
                ...modeNote({ skippedBuys: q.skippedBuys }),
              ].join("\n")
            : [
                `As of ${data.asOf} (${TRADES[book.mode]}): worth ${usd(now.valueUsd)}, put in ${usd(now.investedUsd)}, profit ${signed(now.pnlUsd)} (${pct(now.pnlPct)} of everything paid), network fees ${usd(now.feesUsd)}.`,
                `Period ${period}, from ${data.from}: prices ${signed(change.gainUsd)} (${pct(change.gainPct)} of the value at the start plus what was added), money added ${usd(change.addedUsd)}.`,
                `Yearly return: ${now.yearly.pct !== null ? pct(now.yearly.pct) : now.yearly.missing === "short_history" ? "not given, under 180 days of history" : "no single rate"}.`,
                `By ${groupBy} (worth, share, in the period, since the first buy):`,
                ...data.groups
                  .slice(0, TEXT_GROUPS)
                  .map(
                    (g) =>
                      `- ${untrusted(g.label, 40)}: ${usd(g.valueUsd)}, ${g.sharePct.toFixed(1)}%, ${g.gainUsd === null ? "n/a" : signed(g.gainUsd)}, ${signed(g.pnlUsd)}`,
                  ),
                ...(all.length > TEXT_GROUPS
                  ? [`- ${all.length - TEXT_GROUPS} more${rest.length ? `, ${rest.length} of them only summed (otherGroups)` : " in structuredContent"}`]
                  : []),
                ...hidden,
                ...modeNote({ stale: q.staleAssets, skippedBuys: q.skippedBuys }),
                ...(q.indirectAssets.length ? [`Valued by an independent source, not their own market: ${named(q.indirectAssets)}.`] : []),
                ...(q.estimatedAssets.length ? [`Few daily prices, so the period is rough: ${named(q.estimatedAssets)}.`] : []),
              ].join("\n");
        return { text, data };
      },
    }),
    defineTool({
      name: "get_portfolio",
      title: "Portfolio: holdings, cost and performance",
      description:
        "Everything the owner holds in one answer: per wallet each asset's balance, USD value and the part no strategy owns (free), and per strategy each token bought with what it cost, what it is worth now, actual against target weight, PnL and fees. Cost, value and PnL are the panel's Portfolio page: everything bought, over all time; wallet balances also include money that was never invested. Real and test trades are never added up: mode says which are counted (real ones once there are any). Quote stale with the value: those assets have no price now and count at the last one known. Use get_portfolio_history for a period, or by asset, kind or chain. Read-only.",
      inputSchema: {
        chain: z
          .string()
          .max(20)
          .optional()
          .describe("Only this chain (list_chains): its wallets, and what was bought on it. Weights stay those of the whole strategy."),
        includePaper: z.boolean().default(true).describe("True (default): test trades are shown while there are no real ones. False: real trades only."),
      },
      outputSchema: {
        walletsUsd: z.number().describe("Value of the wallets read, assets with a known price only."),
        unpricedAssets: z.number().int(),
        wallets: z.array(WalletView),
        walletsNotRead: z.number().int().describe(`Wallets beyond the first ${MAX_WALLETS}.`),
        includePaper: z.boolean(),
        mode: Portfolio.shape.mode.describe("What totals count: live (real trades) or paper (test trades)."),
        totals: Analytics.shape.totals
          .nullable()
          .describe(
            "Everything bought, by hand too, as the Portfolio page shows it; feesUsd: confirmed buys only. Null when filtered by chain (add up strategies and byHand).",
          ),
        byHand: z
          .object({ investedUsd: z.number(), currentValueUsd: z.number(), pnlUsd: z.number(), feesUsd: z.number() })
          .nullable()
          .describe("The part of totals bought by hand, outside strategies."),
        stale: z.array(z.string()).describe("Assets with no price now, counted at the last one known. Untrusted text."),
        skippedBuys: z.number().int().describe("Buys not counted: neither their cost nor a price of that day is known. On every chain."),
        otherModeBuys: z.number().int().describe("Buys of the other mode, not in totals. On every chain."),
        strategies: z.array(StrategyPerformance),
      },
      annotations: READ_ONLY,
      async run({ chain, includePaper }, { api }) {
        const [all, answered, book] = await Promise.all([
          api.get("/api/wallets", z.array(Wallet)),
          api.get("/api/analytics", Analytics, { query: { range: "all", includePaper }, timeoutMs: 60_000 }),
          api.get("/api/portfolio", Portfolio, { query: includePaper ? {} : { mode: "live" }, timeoutMs: 60_000 }),
        ]);
        // A server that doesn't say the mode adds real and test trades up: once there are real ones, only those are asked for.
        const analytics =
          answered.totals.mode === undefined && includePaper && book.mode === "live"
            ? await api.get("/api/analytics", Analytics, { query: { range: "all", includePaper: false }, timeoutMs: 60_000 })
            : answered;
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
        const positions = book.positions.filter((p) => !chain || p.chain === chain);
        const own = new Map(rollupBy(positions, (p) => p.strategyId ?? BY_HAND).map((r) => [r.key, r]));
        const nothing = rollup([]);
        // Targets and tokens come from the analytics, every amount of the counted mode from the portfolio. A strategy that has only
        // traded in the other mode keeps its own row, marked with its mode and left out of the totals.
        const strategies = analytics.strategies
          .filter((s) => !chain || s.chain === chain || own.has(s.strategyId))
          .map((s) => {
            if (s.mode && s.mode !== book.mode) return s;
            const r = own.get(s.strategyId) ?? nothing;
            const onChain = (h: (typeof s.holdings)[number]) => !chain || h.token === CASH || (h.chain ?? s.chain) === chain;
            const holdings = chain
              ? s.holdings.filter(onChain).flatMap((h) => {
                  if (h.token !== CASH) return [h];
                  const cash = positions.filter((p) => p.strategyId === s.strategyId && p.address === CASH);
                  return cash.length ? [{ ...h, investedUsd: rollup(cash).costUsd, valueUsd: rollup(cash).valueUsd }] : [];
                })
              : s.holdings;
            // The engine doesn't know what the strategy is worth: neither does this answer, unless what it doesn't know is on another chain.
            const known = s.currentValueUsd !== null || (chain !== undefined && holdings.every((h) => h.valueUsd !== null || h.acquired === "0"));
            return {
              ...s,
              mode: book.mode,
              investedUsd: r.investedUsd,
              currentValueUsd: known ? r.valueUsd : null,
              pnlUsd: known && r.buys > 0 ? r.pnlUsd : null,
              pnlPct: known ? r.pnlPct : null,
              feesUsd: r.feesUsd,
              holdings,
            };
          });
        const manual = own.get(BY_HAND);
        const stale = book.assets.filter((a) => a.stale && (!chain || a.tokens.some((t) => t.chain === chain))).map((a) => a.symbol);
        const otherModeBuys = book.mode === "live" ? book.buys.paper : book.buys.live;
        const walletsUsd = wallets.reduce((n, w) => n + (w.valueUsd ?? 0), 0);
        const unpricedAssets = wallets.reduce((n, w) => n + w.assets.filter((a) => a.usdValue === null).length, 0);
        const walletsNotRead = Math.max(0, chosen.length - MAX_WALLETS);
        const total = rollup(book.positions);
        const t: Analytics["totals"] = {
          mode: book.mode,
          investedUsd: total.investedUsd,
          currentValueUsd: total.buys > 0 ? total.valueUsd : null,
          pnlUsd: total.buys > 0 ? total.pnlUsd : null,
          stale,
          skippedBuys: book.skipped,
          feesUsd: total.feesUsd,
          successRate: analytics.totals.successRate,
        };
        const notes = [
          ...(otherModeBuys > 0 ? [`Not counted: ${otherModeBuys} ${book.mode === "live" ? "test" : "real"} buy(s).`] : []),
          ...modeNote({ stale, skippedBuys: book.skipped }),
        ];
        const text = [
          `Wallets: ${usd(walletsUsd)} in ${wallets.length} wallet(s)${unpricedAssets ? `, ${unpricedAssets} asset(s) without a price not counted` : ""}${walletsNotRead ? `; ${walletsNotRead} more not read, filter by chain` : ""}.`,
          ...wallets.map(
            (w) =>
              `- ${untrusted(w.label, 40)} on ${w.chain} [${w.walletId}]: ${w.error ? `could not be read: ${untrusted(w.error, 160)}` : `${usd(w.valueUsd)}; ${w.assets.map((a) => `${formatUnits(a.balance, a.decimals)} ${untrusted(a.symbol, 16)} (${usd(a.usdValue)}, free ${a.free.startsWith("-") ? "NEGATIVE" : formatUnits(a.free, a.decimals)})`).join(", ") || "empty"}`}`,
          ),
          chain
            ? `Strategies on ${chain} (${TRADES[book.mode]}):`
            : `Everything bought (${TRADES[book.mode]}): invested ${usd(t.investedUsd)}, worth ${usd(t.currentValueUsd)}, PnL ${usd(t.pnlUsd)}, fees ${usd(t.feesUsd)}.`,
          ...notes,
          ...(manual
            ? [`- bought by hand: invested ${usd(manual.investedUsd)}, worth ${usd(manual.valueUsd)}, PnL ${usd(manual.pnlUsd)}, fees ${usd(manual.feesUsd)}`]
            : []),
          ...strategies.map(
            (s) =>
              `- ${untrusted(s.name, 40)} on ${s.chain}${s.mode && s.mode !== book.mode ? ` (${TRADES[s.mode]}, not in the totals)` : ""}: invested ${usd(s.investedUsd)}, worth ${usd(s.currentValueUsd)}, PnL ${usd(s.pnlUsd)} (${pct(s.pnlPct)}), fees ${usd(s.feesUsd)}${s.holdings.map((h) => `\n  - ${h.symbol ? untrusted(h.symbol, 16) : shortAddress(h.token)}: cost ${usd(h.investedUsd)}, worth ${usd(h.valueUsd)}, weight ${h.weightBps === null ? "n/a" : pct(h.weightBps / 100).replace("+", "")} of target ${h.targetWeightBps === null ? "n/a" : pct(h.targetWeightBps / 100).replace("+", "")}${h.inBasket ? "" : ", no longer in the basket"}`).join("")}`,
          ),
        ];
        return {
          text: text.join("\n"),
          data: {
            walletsUsd,
            unpricedAssets,
            wallets,
            walletsNotRead,
            includePaper,
            mode: book.mode,
            totals: chain ? null : t,
            byHand: manual ? { investedUsd: manual.investedUsd, currentValueUsd: manual.valueUsd, pnlUsd: manual.pnlUsd, feesUsd: manual.feesUsd } : null,
            stale,
            skippedBuys: book.skipped,
            otherModeBuys,
            strategies,
          },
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
        ...payAmountFields,
        runNow: z.boolean().default(false).describe("true: spend the pot right away. false (default): the strategy's schedule decides."),
      },
      outputSchema: { strategyId: z.string(), ...StrategyFundResult.shape },
      annotations: SPENDS,
      async run({ strategyId, amount, unit, ...rest }, { api, resolveAssets }) {
        const chainOf = async () => (await api.get(`/api/strategies/${encodeURIComponent(strategyId)}`, Strategy)).chain;
        const body = { ...rest, amount: await payAmount({ amount, unit }, rest.asset, chainOf, resolveAssets) };
        const r = await api.post(`/api/strategies/${encodeURIComponent(strategyId)}/fund`, body, StrategyFundResult, { timeoutMs: 90_000 });
        // The money is in the pot already: its name is only a courtesy.
        const added = await chainOf()
          .then(async (chain) => `${units(r.added, (await resolveAssets([{ chain, asset: rest.asset }]))(chain, rest.asset))} = `)
          .catch(() => "");
        return {
          text: `Added ${added}${r.added} base units to the pot; ${r.executions} buy(s) queued.${r.waitingReason ? ` Waiting: ${untrusted(r.waitingReason, 400)}` : ""}`,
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
