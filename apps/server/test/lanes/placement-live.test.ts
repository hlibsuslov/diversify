import { readFileSync } from "node:fs";
import {
  comparePlacements,
  DEFAULT_PLACEMENT_RULES,
  isBridgedCopy,
  commodityToken,
  placementQuote,
  rankPlacements,
  type ChainKey,
  type PlacementContext,
  type Tradability,
} from "@diversify/shared";
import { describe, expect, it } from "vitest";

/**
 * The recommendation against what a buy really got: 86 tokens of 15 assets quoted live on 2026-12-21 at $25, $100 and $1,000
 * (docs/research/2026-12-21-placement-check.md). "Really got" is the coins, ounces or shares bought, less the network fee.
 */
interface Fixture {
  measuredAt: [string, string];
  networkFeeUsd: Partial<Record<ChainKey, number>>;
  sharesPerToken: { ondo: Record<string, number> };
  assets: {
    query: string;
    kind: "crypto" | "stock" | "etf" | "commodity";
    tokens: {
      chain: ChainKey;
      address: string;
      symbol: string;
      name: string;
      issuer: string | null;
      decimals: number;
      multiplier: number | null;
      poolsUsd: number | null;
      checkedAt: string;
      sizes: (Pick<Tradability["sizes"][number], "usd" | "status" | "buy" | "alternatives" | "roundTripCostPct"> & { referenceDeviationPct: number | null })[];
    }[];
  }[];
}
const live = JSON.parse(readFileSync(new URL("../fixtures/placement/quotes-2026-12-21.json", import.meta.url), "utf8")) as Fixture;
type LiveToken = Fixture["assets"][number]["tokens"][number];

function place(asset: Fixture["assets"][number], buyUsd: number) {
  const ctx: PlacementContext = {
    buyUsd,
    maxFeePct: 2,
    now: live.measuredAt[1],
    rules: DEFAULT_PLACEMENT_RULES,
    networkFeeUsd: live.networkFeeUsd,
    fundingPct: { ethereum: 0, bsc: 0, solana: 0 },
  };
  const tradability = (t: LiveToken) => ({ ...t, checkedAt: t.checkedAt }) as unknown as Tradability;
  const nativeOf = (t: LiveToken) =>
    t.issuer && asset.kind !== "commodity" ? true : isBridgedCopy(t) ? false : (commodityToken(t.chain, t.address)?.native ?? null);
  const ranked = rankPlacements(
    asset.tokens.map((t) => ({
      chain: t.chain,
      address: t.address,
      symbol: t.symbol,
      issuer: t.issuer,
      kind: asset.kind,
      verified: true,
      native: nativeOf(t),
      halted: false,
      chainEnabled: true,
      liquidityUsd: t.poolsUsd,
      quote: placementQuote(tradability(t), buyUsd),
    })),
    ctx,
  );
  const token = (o: { chain: ChainKey; address: string }) => asset.tokens.find((t) => t.chain === o.chain && t.address === o.address)!;
  const options = comparePlacements(ranked, ctx, (o) => {
    const t = token(o);
    const stock = asset.kind === "stock" || asset.kind === "etf" ? { provider: t.issuer ?? "", multiplier: t.multiplier } : null;
    return { tradability: tradability(t), native: nativeOf(t), stock, poolsUsd: t.poolsUsd, queued: false, position: null };
  });
  return { options, token };
}

/** What $1 of the buy got after the network fee: coins or ounces, or the share's value for a stock (each quoted seconds from its reference). */
function got(asset: Fixture["assets"][number], t: LiveToken, buyUsd: number): number {
  const s = t.sizes.find((x) => x.usd === buyUsd)!;
  const kept = 1 - (live.networkFeeUsd[t.chain] ?? 0) / buyUsd;
  if (s.referenceDeviationPct === null) return ((Number(s.buy?.amountOut) / 10 ** t.decimals) * kept) / buyUsd;
  // The premium the engine reads counts an Ondo token as one share and a bStock as at most one; both hold a little more.
  const counted = t.issuer === "bstocks" ? Math.min(1, t.multiplier ?? 1) : 1;
  const shares = t.issuer === "ondo" ? (live.sharesPerToken.ondo[asset.query] ?? 1) : t.issuer === "bstocks" ? (t.multiplier ?? 1) : 1;
  return (shares / counted / (1 + s.referenceDeviationPct / 100)) * kept;
}

describe("recommendations against live quotes of 2026-12-21", () => {
  for (const buyUsd of [25, 100, 1000]) {
    it(`at $${buyUsd}: a pick for every asset, within 0.25% of the most any passing option gave`, () => {
      for (const asset of live.assets) {
        const { options, token } = place(asset, buyUsd);
        const best = options.find((o) => o.state === "best");
        expect(best, asset.query).toBeDefined();
        const most = Math.max(...options.filter((o) => o.eligible).map((o) => got(asset, token(o), buyUsd)));
        const loss = (1 - got(asset, token(best!), buyUsd) / most) * 100;
        expect(loss, `${asset.query} ${best!.symbol} on ${best!.chain}`).toBeLessThan(0.25);
      }
    });
  }

  it("of 45 picks 37 were the most, 4 within 0.04% of it, 4 further off", () => {
    const losses = live.assets.flatMap((asset) =>
      [25, 100, 1000].map((buyUsd) => {
        const { options, token } = place(asset, buyUsd);
        const all = options.filter((o) => o.eligible).map((o) => got(asset, token(o), buyUsd));
        const pick = got(asset, token(options.find((o) => o.state === "best")!), buyUsd);
        return { at: `${asset.query} $${buyUsd}`, loss: (1 - pick / Math.max(...all)) * 100 };
      }),
    );
    expect(losses).toHaveLength(45);
    expect(losses.filter((l) => l.loss < 0.001)).toHaveLength(37);
    expect(
      losses
        .filter((l) => l.loss >= 0.001 && l.loss < 0.04)
        .map((l) => l.at)
        .sort(),
    ).toEqual(["AAVE $100", "GOOGL $25", "SPY $100", "SPY $25"]);
    expect(
      losses
        .filter((l) => l.loss >= 0.04)
        .map((l) => l.at)
        .sort(),
    ).toEqual(["AAPL $100", "AAPL $1000", "AAPL $25", "CAKE $25"]);
  });

  it("LINK and AAVE: Binance's copies on BNB Chain were cheaper at $25 and are never the pick", () => {
    for (const query of ["LINK", "AAVE"]) {
      const { options } = place(live.assets.find((a) => a.query === query)!, 25);
      expect(options.find((o) => o.chain === "bsc")).toMatchObject({ state: "fails", why: { code: "bridged" } });
      expect(options[0]).toMatchObject({ state: "best" });
    }
  });

  it("Ondo on Solana doesn't fill from pools, and the comparison names the venue that does", () => {
    const { options } = place(live.assets.find((a) => a.query === "NVDA")!, 100);
    expect(options.find((o) => o.issuer === "ondo" && o.chain === "solana")).toMatchObject({ state: "fails", betterVenue: { venue: "jupiter-order" } });
  });
});
