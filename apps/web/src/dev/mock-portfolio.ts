/** The mock's bought assets: made-up buys and daily prices, counted by the same model the server uses. */
import {
  assetHistory,
  type AssetIdentity,
  type Basket,
  buildPortfolio,
  CASH,
  type ChainKey,
  identifyAssets,
  type Portfolio,
  type PortfolioAssetHistory,
  type PortfolioInput,
  type PortfolioGroupBy,
  type PortfolioMode,
  type PortfolioTrade,
  type Strategy,
  type Token,
  type TokenPrices,
  tokenKey,
  utcDayOf,
} from "@diversify/shared";
import { NOW, T } from "./mock-data";
import { SHOWCASE_PLANS } from "./mock-showcase";

const DAY = 86_400_000;
const HISTORY_DAYS = 130;

interface Plan {
  strategyId: string;
  mode: PortfolioMode;
  from: number;
  until?: number;
  everyDays: number;
  usd: number;
  basketIds: string[];
}
const PLANS: Plan[] = [
  { strategyId: "s_old", mode: "live", from: 124, until: 70, everyDays: 9, usd: 18, basketIds: ["b_blue"] },
  { strategyId: "s_week", mode: "live", from: 96, everyDays: 7, usd: 25, basketIds: ["b_blue", "b_memes", "b_defi"] },
  { strategyId: "s_daily", mode: "live", from: 58, everyDays: 1, usd: 5, basketIds: ["b_bsc"] },
  { strategyId: "s_sol", mode: "live", from: 41, everyDays: 4, usd: 20, basketIds: ["b_sol"] },
  { strategyId: "s_lanes", mode: "live", from: 26, everyDays: 5, usd: 25, basketIds: ["b_lanes"] },
  { strategyId: "s_mix", mode: "paper", from: 33, everyDays: 1, usd: 10, basketIds: ["b_mix"] },
  ...SHOWCASE_PLANS,
];

/** The same walk for a token on every load: seeded by its address. */
function walk(address: string, end: number): number[] {
  let h = [...address].reduce((n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) | 0, 7);
  const next = () => {
    h = (Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) | 0;
    return ((h >>> 0) % 10_000) / 10_000;
  };
  const drift = (next() - 0.4) * 0.006;
  const closes = [end];
  for (let i = 1; i <= HISTORY_DAYS; i++) closes.unshift(closes[0]! / (1 + drift + (next() - 0.5) * 0.05)); // never empty: starts with `end`
  return closes;
}

function input(strategies: readonly Strategy[], baskets: readonly Basket[], tokens: readonly Token[], mode: PortfolioMode): PortfolioInput {
  const trades: PortfolioTrade[] = [];
  const used = new Map<string, Token>();
  const closes = new Map<string, number[]>();
  const priceAgo = (token: Token, daysAgo: number) => {
    const key = tokenKey(token.chain, token.address);
    used.set(key, token);
    const all = closes.get(key) ?? walk(token.address, token.market?.priceUsd ?? 1);
    closes.set(key, all);
    return all[all.length - 1 - daysAgo] ?? 1;
  };
  const find = (chain: ChainKey, address: string) => tokens.find((t) => tokenKey(t.chain, t.address) === tokenKey(chain, address));
  const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY - 3_600_000).toISOString();

  for (const plan of PLANS) {
    const strategy = strategies.find((s) => s.id === plan.strategyId);
    if (!strategy || plan.mode !== mode) continue;
    let round = 0;
    for (let ago = plan.from; ago >= (plan.until ?? 0); ago -= plan.everyDays) {
      const basket = baskets.find((b) => b.id === plan.basketIds[round++ % plan.basketIds.length]);
      for (const item of basket?.items ?? []) {
        const usd = (plan.usd * item.weightBps) / 10_000;
        const chain = item.chain ?? strategy.chain;
        const common = { at: at(ago), strategyId: strategy.id, walletId: `${strategy.walletId}:${chain}`, chain, usd, sold: null };
        if (item.token === CASH) {
          trades.push({ ...common, address: CASH, quantity: usd, feeUsd: 0 });
          continue;
        }
        const token = find(chain, item.token);
        if (!token) continue;
        const paid = priceAgo(token, ago) * 1.003;
        trades.push({ ...common, address: token.address, quantity: usd / paid, feeUsd: chain === "ethereum" ? 0.11 : 0.012 });
      }
    }
  }
  // A coin bought by hand, half of it turned back into dollars later.
  const link = find("ethereum", T.link);
  if (mode === "live" && link && trades.length > 0) {
    const common = { strategyId: null, walletId: "w_eth2", chain: "ethereum" as const, feeUsd: 0.14 };
    const quantity = 60 / priceAgo(link, 75);
    trades.push({ ...common, at: at(75), address: link.address, quantity, usd: 60, sold: null });
    const back = (quantity / 2) * priceAgo(link, 12);
    trades.push({ ...common, at: at(12), address: null, quantity: back, usd: back, sold: { address: link.address, quantity: quantity / 2 } });
  }

  const prices = new Map<string, TokenPrices>();
  for (const [key, all] of closes)
    prices.set(key, {
      now: used.get(key)?.market?.priceUsd ?? null,
      days: new Map(all.slice(0, -1).map((price, i) => [utcDayOf(NOW - (all.length - 1 - i) * DAY), price])),
      stable: false,
    });
  const assets: Map<string, AssetIdentity> = identifyAssets([...used.values()]);
  return { now: NOW, trades, assets, symbols: new Map([...used].map(([key, t]) => [key, t.symbol])), prices };
}

type Source = [strategies: readonly Strategy[], baskets: readonly Basket[], tokens: readonly Token[]];
interface Scope {
  mode?: PortfolioMode | undefined;
  strategyId?: string | undefined;
  groupBy?: PortfolioGroupBy | undefined;
  days?: number | undefined;
}

export function buildMockPortfolio(...[strategies, baskets, tokens, scope]: [...Source, Scope]): Portfolio {
  const inputs = { live: input(strategies, baskets, tokens, "live"), paper: input(strategies, baskets, tokens, "paper") };
  const count = (mode: PortfolioMode) => inputs[mode].trades.filter((t) => t.address !== null).length;
  const buys = { live: count("live"), paper: count("paper") };
  const mode = scope.mode ?? (buys.live > 0 ? "live" : "paper");
  const used = new Set(inputs[mode].trades.map((t) => t.strategyId));
  return {
    generatedAt: new Date(NOW).toISOString(),
    mode,
    buys,
    strategies: strategies.filter((s) => used.has(s.id)).map((s) => ({ id: s.id, name: s.name, archived: s.lifecycle === "archived" })),
    ...buildPortfolio(inputs[mode], { strategyId: scope.strategyId }, scope.groupBy ? { groupBy: scope.groupBy, days: scope.days ?? null } : null),
  };
}

export function buildMockAssetHistory(...[strategies, baskets, tokens, id, scope]: [...Source, string, Scope]): PortfolioAssetHistory {
  return assetHistory(input(strategies, baskets, tokens, scope.mode ?? "live"), id, scope.strategyId);
}
