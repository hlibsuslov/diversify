/**
 * `?mock=baskets`: the owner's kind of baskets (two stocks across chains, twenty on Solana, ten on BNB, three blue chips), with a
 * halted token, one without a market and a costly one. `baskets-0`, `baskets-1` and `baskets-12` change how many there are. With
 * `wide` beside it there is one more: a full basket (MAX_BASKET_ITEMS tokens) over Solana, BNB Smart Chain and Ethereum, half, three
 * tenths and a fifth of them, and a strategy that buys it. Every address is made up.
 */
import {
  CHAIN_STABLES,
  distribute,
  LIQUIDITY_LADDER_USD,
  MAX_BASKET_ITEMS,
  type Basket,
  type ChainKey,
  type Strategy,
  type Token,
  type Tradability,
} from "@diversify/shared";

const at = (chain: ChainKey, n: number) => (chain === "solana" ? `Demo${"x".repeat(36)}${String(n).padStart(4, "q")}` : `0xba${String(n).padStart(38, "0")}`);

const SOLANA = [
  "AAPLx",
  "TSLAx",
  "NVDAx",
  "MSFTx",
  "GOOGLx",
  "AMZNx",
  "METAx",
  "SPYx",
  "QQQx",
  "COINx",
  "MSTRx",
  "AMDx",
  "NFLXx",
  "CRCLx",
  "PLTRx",
  "AVGOx",
  "ORCLx",
  "HOODx",
  "MCDx",
  "KOx",
];
const BSC = ["SPCXB", "NVDAB", "TSLAB", "AAPLB", "CAKE", "XVS", "ASTER", "LISTA", "TWT", "ALPACA"];

export function applyBasketScenario(
  flags: ReadonlySet<string>,
  db: { tokens: Token[]; baskets: Basket[]; strategies: Strategy[]; assessments: Record<string, Tradability> },
): void {
  const flag = [...flags].find((f) => /^baskets(-\d+)?$/.test(f));
  if (!flag) return;
  const count = flag === "baskets" ? 4 : Number(flag.split("-")[1]);
  const stamp = db.baskets[0]!.createdAt;
  const stockToken = db.tokens.find((t) => t.stock)!;
  const add = (chain: ChainKey, symbol: string, n: number): string => {
    const address = at(chain, n);
    const crypto = chain === "bsc" && n >= 4;
    db.tokens.push({
      ...stockToken,
      chain,
      address,
      symbol,
      name: symbol,
      logoUrl: null,
      assetClass: crypto ? "crypto" : "stock",
      tags: symbol === "SPCXB" || symbol === "KOx" ? ["no-logo"] : [],
      stock: crypto
        ? null
        : {
            provider: chain === "solana" ? "xstocks" : "bstocks",
            ticker: symbol.slice(0, -1),
            isin: null,
            halted: symbol === "PLTRx",
            multiplier: null,
            referenceAt: null,
            referencePriceUsd: 100,
          },
    });
    // One-way cost at $1, $10, $100 (%): most are cheap, one costs too much, one is just costly.
    const cost = symbol === "SPCXB" ? [null, null, null] : symbol === "ALPACA" ? [1.2, 1.2, 1.3] : [0.1, 0.12, 0.3];
    const sizes = [1, ...LIQUIDITY_LADDER_USD.slice(0, 2)].map((usd, i) => {
      const c = cost[i] ?? null;
      return {
        usd,
        amountIn: "1",
        reason: null,
        referenceDeviationPct: null,
        status: c === null ? ("EXCESSIVE_PRICE_IMPACT" as const) : ("TRADABLE" as const),
        buy: { source: "jupiter", router: null, executable: true, amountOut: "1000", priceImpactBps: c === null ? 900 : Math.round(c * 100), error: null },
        sell: null,
        roundTripCostPct: c === null ? null : c * 2,
        alternatives: [],
        error: null,
      };
    });
    db.assessments[`${chain}:${address}`] = {
      chain,
      token: address,
      symbol,
      quoteAsset: CHAIN_STABLES[chain][0]?.address ?? "",
      checkedAt: new Date().toISOString(),
      sizes,
      maxTradableUsd: 100,
      status: sizes[0]!.status,
    };
    return address;
  };
  const sol = SOLANA.map((s, i) => add("solana", s, i + 1));
  const bsc = BSC.map((s, i) => add("bsc", s, i));
  const basket = (id: string, name: string, chain: ChainKey, sector: string, items: Basket["items"]): Basket => ({
    id,
    name,
    chain,
    sector,
    description: "",
    items,
    createdAt: stamp,
    updatedAt: stamp,
  });
  const even = (list: string[]) => list.map((token) => ({ token, weightBps: 10_000 / list.length }));
  const blue = db.baskets.find((b) => b.id === "b_blue")!;
  const all = [
    basket("r_pair", "Парність", "solana", "Stocks", [
      { token: sol[0]!, weightBps: 5000 },
      { token: bsc[0]!, weightBps: 5000, chain: "bsc" },
    ]),
    basket("r_sol", "Solana · 20 × 5%", "solana", "Stocks", even(sol)),
    basket("r_bsc", "bStocks and tokens", "bsc", "Mixed", even(bsc)),
    blue,
  ];
  const extra = db.baskets.filter((b) => b.id !== "b_blue");
  db.baskets = [...all, ...extra].slice(0, count);
  const template = db.strategies[0]!;
  const wide = flags.has("wide") ? wideBasket(add, basket) : null;
  if (wide) db.baskets.push(wide);
  db.strategies = [
    ["Weekly pair", "r_pair"],
    ["Daily Solana", "r_sol"],
    ["Solana DCA, slow", "r_sol"],
  ].map(([name, basketId], i) => ({
    ...template,
    id: `s_r${i}`,
    name: name!,
    chain: "solana" as const,
    lanes: [],
    allocation: { mode: "basket" as const, basketId: basketId! },
  }));
  if (wide) db.strategies.push({ ...template, id: "s_wide", name: "Wide DCA", chain: "solana", lanes: [], allocation: { mode: "basket", basketId: wide.id } });
}

/** A full basket: the lists above and made-up tickers after them, an equal split that adds up to 100%. */
function wideBasket(
  add: (chain: ChainKey, symbol: string, n: number) => string,
  basket: (id: string, name: string, chain: ChainKey, sector: string, items: Basket["items"]) => Basket,
): Basket {
  const per: [ChainKey, number, string[]][] = [
    ["solana", MAX_BASKET_ITEMS / 2, SOLANA],
    ["bsc", (MAX_BASKET_ITEMS * 3) / 10, BSC],
    ["ethereum", MAX_BASKET_ITEMS / 5, []],
  ];
  const tokens = per.flatMap(([chain, count, known]) =>
    Array.from({ length: count }, (_, i) => ({
      chain,
      token: add(chain, known[i] ?? `${chain.slice(0, 1).toUpperCase()}${i + 1}x`, (chain === "ethereum" ? 200 : 100) + i),
    })),
  );
  const weights = distribute(new Array<number>(tokens.length).fill(1), 10_000);
  const items = tokens.map(({ chain, token }, i) => ({ token, weightBps: weights[i]!, ...(chain === "solana" ? {} : { chain }) }));
  return basket("r_wide", `Wide · ${tokens.length}`, "solana", "Mixed", items);
}
