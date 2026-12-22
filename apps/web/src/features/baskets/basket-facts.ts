import { CASH, itemChain, laneShares, type Basket, type ChainKey, type LiquidityAnswer, type Strategy, type Token } from "@diversify/shared";
import { usesBasket } from "./basket-liquidity";

export type ProfileView = Pick<LiquidityAnswer["profiles"][number], "chain" | "token" | "grade" | "buyCostPct" | "stale">;

/** halted and no_market: it can't be bought. unlisted (gone from its issuer's list) and costly: it can, and it is worth knowing. */
export type AssetIssue = "halted" | "no_market" | "unlisted" | "costly";
export const isWarning = (issue: AssetIssue) => issue === "costly" || issue === "unlisted";

export interface AssetFact {
  chain: ChainKey;
  /** CASH for the stablecoin share. */
  address: string;
  /** Empty for the stablecoin share and while the token loads. */
  symbol: string;
  bps: number;
  /** One buy of this asset out of the batch, USD. */
  buyUsd: number;
  costPct: number | null;
  /** The cost is of an earlier day: shown as such, never as today's. */
  stale: boolean;
  issue: AssetIssue | null;
}

const WORST_FIRST: Record<AssetIssue, number> = { halted: 0, no_market: 1, unlisted: 2, costly: 3 };
const rank = (a: AssetFact) => (a.issue ? WORST_FIRST[a.issue] : 4);
const key = (chain: ChainKey, address: string) => `${chain}:${address.toLowerCase()}`;

/** What the table says about a basket: its assets (what is wrong first, then by share) and the chains they are on. */
export function basketFacts(basket: Basket, tokens: readonly Token[], profiles: readonly ProfileView[], strategies: readonly Strategy[], batchUsd: number) {
  const meta = new Map(tokens.map((t) => [key(t.chain, t.address), t]));
  const measured = new Map(profiles.map((p) => [key(p.chain, p.token), p]));
  const assets: AssetFact[] = basket.items
    .map((item) => {
      const chain = itemChain(item, basket);
      const token = meta.get(key(chain, item.token));
      const profile = measured.get(key(chain, item.token));
      const issue: AssetIssue | null = token?.stock?.halted
        ? "halted"
        : profile?.grade === "none"
          ? "no_market"
          : token?.stock?.unlistedSince
            ? "unlisted"
            : profile?.grade === "thin"
              ? "costly"
              : null;
      return {
        chain,
        address: item.token,
        symbol: item.token === CASH ? "" : (token?.symbol ?? ""),
        bps: item.weightBps,
        buyUsd: (batchUsd * item.weightBps) / 10_000,
        costPct: profile?.buyCostPct ?? null,
        stale: profile?.stale ?? false,
        issue,
      };
    })
    .sort((a, b) => rank(a) - rank(b) || b.bps - a.bps);
  return { assets, shares: laneShares(basket), users: strategies.filter((s) => usesBasket(s, basket.id)) };
}

/** A typical buy is only known from the strategies that buy a basket: the column is worth its place when most baskets have one. */
export const buyColumnShown = (baskets: readonly Basket[], strategies: readonly Strategy[]): boolean =>
  baskets.filter((b) => strategies.some((s) => usesBasket(s, b.id))).length * 2 > baskets.length;
