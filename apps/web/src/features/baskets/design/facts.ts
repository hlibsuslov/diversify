// Prototype: what one basket's view needs, gathered from data the panel already has.
import { useQueries } from "@tanstack/react-query";
import { CASH, itemChain, laneShares, type Basket, type ChainKey, type LiquidityAnswer, type Strategy, type Token } from "@diversify/shared";
import { liquidityKey, liquidityTokens } from "@/hooks/use-liquidity";
import { useStrategies } from "@/hooks/use-strategies";
import { useTokensOnChains } from "@/hooks/use-tokens";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import { isStock } from "@/lib/stocks";
import { typicalBatchUsd, usesBasket } from "../basket-liquidity";

export interface AssetFact {
  chain: ChainKey;
  address: string;
  symbol: string;
  bps: number;
  buyUsd: number;
  stock: boolean;
  issue: "halted" | "no_market" | "costly" | null;
  costPct: number | null;
}

export interface BasketFacts {
  basket: Basket;
  assets: AssetFact[];
  shares: { chain: ChainKey; bps: number }[];
  users: Strategy[];
  batchUsd: number;
  kind: "Stocks" | "Crypto" | "Stocks and crypto" | "";
  problems: AssetFact[];
}

export function useBasketFacts(basket: Basket): BasketFacts {
  const strategies = useStrategies().data ?? [];
  const batchUsd = typicalBatchUsd(strategies, basket.id, []);
  const items = basket.items.filter((i) => i.token !== CASH);
  const refs = items.map((i) => ({ chain: itemChain(i, basket), address: i.token, buyUsd: (batchUsd * i.weightBps) / 10_000 }));
  const tokens = useTokensOnChains(refs);
  const asked = liquidityTokens(refs);
  const [answer] = useQueries({
    queries: [
      {
        queryKey: [...qk.liquidity(asked), "lookup"],
        queryFn: () => api.post<LiquidityAnswer>("/liquidity", { tokens: asked, check: false }),
        staleTime: 60_000,
        retry: false,
      },
    ],
  });
  const profiles = new Map((answer?.data?.profiles ?? []).map((p) => [liquidityKey(p.chain, p.token), p]));
  const meta = new Map<string, Token>(tokens.map((t) => [liquidityKey(t.chain, t.address), t]));
  const assets: AssetFact[] = basket.items
    .map((i) => {
      const chain = itemChain(i, basket);
      const key = liquidityKey(chain, i.token);
      const token = meta.get(key);
      const profile = profiles.get(key);
      const issue = token?.stock?.halted ? "halted" : profile?.grade === "none" ? "no_market" : profile?.grade === "thin" ? "costly" : null;
      return {
        chain,
        address: i.token,
        symbol: i.token === CASH ? "Cash" : (token?.symbol ?? "…"),
        bps: i.weightBps,
        buyUsd: (batchUsd * i.weightBps) / 10_000,
        stock: token ? isStock(token) : false,
        issue: issue as AssetFact["issue"],
        costPct: profile?.buyCostPct ?? null,
      };
    })
    .sort((a, b) => b.bps - a.bps);
  const real = assets.filter((a) => a.address !== CASH);
  const stocks = real.filter((a) => a.stock).length;
  return {
    basket,
    assets,
    shares: laneShares(basket),
    users: strategies.filter((s) => usesBasket(s, basket.id)),
    batchUsd,
    kind: tokens.length === 0 ? "" : stocks === 0 ? "Crypto" : stocks === real.length ? "Stocks" : "Stocks and crypto",
    problems: real.filter((a) => a.issue),
  };
}
