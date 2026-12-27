/**
 * `?mock=showcase`: one coherent account for the README's pictures (scripts/capture-screens.mjs). It shows only states the panel
 * really has: an install in paper mode, six strategies on Ethereum, BNB Smart Chain and Solana, buys that worked, one still running.
 * It replaces the default seed, whose failures, halted issuers and made-up tokens the tests need, and shares no ids with it, so the
 * scenes written for those ids stay out. Dates count from the page's clock, which the capture fixes to a trading day.
 */
import {
  type AddressBookEntry,
  type Analytics,
  type Basket,
  CHAIN_STABLES,
  type ChainKey,
  defaultTriggerAssets,
  type DepositSplit,
  type GasStatus,
  LIQUIDITY_LADDER_USD,
  NATIVE,
  nextRunAfter,
  type Schedule,
  type Strategy,
  type Token,
  type Tradability,
  type Wallet,
} from "@diversify/shared";
import type { BatchSpec } from "./mock-activity";
import { emptyState, iso, NOW } from "./mock-data";
import { SHOWCASE_TOKENS, type ShowcaseToken } from "./showcase-tokens";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const EVM = "0x7E4b2C91aF3d58E06c1D9b7a42F8e35C60dA1B94";
const LEDGER = "0x5ad3b8e1c72f94a06db3e5c1f8a790d24b6c3e1f";
const at = (chain: ChainKey, symbol: string): string => SHOWCASE_TOKENS.find((t) => t.chain === chain && t.symbol === symbol)!.address;
const usdcOn = (chain: ChainKey) => CHAIN_STABLES[chain].find((s) => s.symbol === (chain === "bsc" ? "USDT" : "USDC"))!;

function toToken(s: ShowcaseToken): Token {
  const marketCapUsd = s.capB === undefined ? null : s.capB * 1e9;
  return {
    chain: s.chain,
    address: s.address,
    symbol: s.symbol,
    name: s.name,
    decimals: s.decimals,
    logoUrl: null,
    assetClass: s.stock ? "stock" : "crypto",
    stock: s.stock ? { ...s.stock, halted: false, referencePriceUsd: Math.round(s.price * 99.8) / 100, multiplier: 1, referenceAt: iso(2 * MIN) } : null,
    sources: s.stock ? [s.stock.provider, "dexscreener"] : ["coingecko", "dexscreener"],
    verified: true,
    favorite: s.favorite ?? false,
    tags: s.tags,
    market: {
      priceUsd: s.price,
      liquidityUsd: s.liqM * 1e6,
      volume24hUsd: s.volM * 1e6,
      fdvUsd: s.stock ? null : marketCapUsd,
      marketCapUsd: s.stock ? null : marketCapUsd,
      priceChange24hPct: s.change,
      pairCreatedAt: iso(s.ageDays * DAY),
      topPairUrl: null,
      updatedAt: iso(3 * MIN),
    },
    quote: s.stock
      ? {
          priceUsd: s.price,
          marketCapUsd,
          volume24hUsd: null,
          change24hPct: null,
          scope: "asset",
          source: "xstocks",
          asOf: iso(2 * MIN),
          ...(marketCapUsd !== null && { marketCapSource: "sec-edgar" as const, sharesAsOf: iso(60 * DAY) }),
        }
      : null,
    risk: { level: "low", flags: [], checkedAt: iso(20 * MIN) },
    rank: s.rank ?? null,
    updatedAt: iso(3 * MIN),
  };
}

/** The last check of a token: every size on the liquidity ladder, as the server keeps it. */
function assessmentOf(s: ShowcaseToken, index: number): Tradability {
  const source = s.chain === "solana" ? "jupiter" : s.chain === "bsc" ? "pancake-v3" : "uniswap-v3";
  const sizes = LIQUIDITY_LADDER_USD.map((usd, i): Tradability["sizes"][number] => {
    const cost = s.cost[i] ?? null;
    const way =
      cost === null ? null : { source, router: null, executable: true, amountOut: "1000000", priceImpactBps: Math.max(1, Math.round(cost * 100)), error: null };
    return {
      usd,
      amountIn: String(usd * 1_000_000),
      status: way ? "TRADABLE" : "INSUFFICIENT_LIQUIDITY",
      reason: null,
      buy: way,
      sell: way,
      alternatives: [],
      roundTripCostPct: cost === null ? null : cost * 2,
      referenceDeviationPct: s.stock ? 0.1 : null,
    };
  });
  return {
    chain: s.chain,
    token: s.address,
    symbol: s.symbol,
    quoteAsset: CHAIN_STABLES[s.chain][0]?.address ?? "",
    checkedAt: iso((4 + ((index * 7) % 40)) * MIN),
    sizes,
    maxTradableUsd: Math.max(...sizes.filter((x) => x.buy).map((x) => x.usd)),
    status: "TRADABLE",
  };
}

const wallet = (id: string, chain: ChainKey, label: string, address: string, path: string | null, daysOld: number): Wallet => ({
  id,
  chain,
  address,
  label,
  role: path ? "deposit" : "vault",
  hasKey: path !== null,
  keySource: path ? "seed" : "watch",
  derivationPath: path,
  vault: null,
  enabled: true,
  createdAt: iso(daysOld * DAY),
});

const evmPath = (n: number) => `m/44'/60'/0'/0/${n}`;
const solPath = (n: number) => `m/44'/501'/${n}'/0'`;
const WALLETS: Wallet[] = [
  wallet("w_mix_sol", "solana", "Everyday mix", "7mXv3RkQz9TbWn5LpYc2HsEfJd8GuA4oNiKt6VxBqMrC", solPath(1), 96),
  wallet("w_mix_bsc", "bsc", "Everyday mix", EVM, evmPath(1), 96),
  wallet("w_mix_eth", "ethereum", "Everyday mix", EVM, evmPath(1), 96),
  wallet("w_tech_sol", "solana", "Tech stocks", "4QpZs8NfWx6JyKc3VtMa9RbEhLd7GuTo2iXn5CvBkYwH", solPath(2), 64),
  wallet("w_blue_eth", "ethereum", "Blue chips", "0x2dA97b16C8e4F053aB9e1D7c6F40b83E5a92C7f1", evmPath(2), 118),
  wallet("w_bnb_bsc", "bsc", "BNB Chain", "0xB18f4E6a93c7D25e0A8b6F1d94C3e7520aDb6E38", evmPath(3), 52),
  wallet("w_gold_eth", "ethereum", "Gold", "0x93Ce0b7F2a8D41e6C5f9B3d70E1a64C8b2F5d90A", evmPath(4), 87),
  wallet("w_eco_sol", "solana", "Solana ecosystem", "9TkWb2XrHq5NcZv8PsYd3LfMa7JeGuR6oKiU4CxBnVtE", solPath(3), 33),
  wallet("w_ledger", "ethereum", "Ledger", LEDGER, null, 118),
];

const basket = (id: string, name: string, chain: ChainKey, sector: string, description: string, items: [string, number, ChainKey?][]): Basket => ({
  id,
  name,
  chain,
  sector,
  description,
  items: items.map(([symbol, weightBps, on]) => ({ token: at(on ?? chain, symbol), weightBps, ...(on && { chain: on }) })),
  createdAt: iso(60 * DAY),
  updatedAt: iso(6 * DAY),
});
const BASKETS: Basket[] = [
  basket("b_mix_all", "Everyday mix", "solana", "Mixed", "An index fund, Bitcoin, a stock and gold, on three chains.", [
    ["SPYx", 3500],
    ["cbBTC", 2500],
    ["TSLAon", 2000, "bsc"],
    ["XAUt", 2000, "ethereum"],
  ]),
  basket("b_tech", "Tech stocks", "solana", "Stocks", "Four large US companies.", [
    ["NVDAx", 3000],
    ["AAPLx", 2500],
    ["MSFTx", 2500],
    ["GOOGLx", 2000],
  ]),
  basket("b_blue_chips", "Blue chips", "ethereum", "Crypto", "Large, liquid coins.", [
    ["WBTC", 5000],
    ["LINK", 2000],
    ["AAVE", 1500],
    ["UNI", 1500],
  ]),
  basket("b_bnb", "BNB Chain mix", "bsc", "Mixed", "An index fund, NVIDIA and PancakeSwap.", [
    ["SPYon", 4000],
    ["NVDAon", 3000],
    ["CAKE", 3000],
  ]),
  basket("b_gold", "Gold", "ethereum", "Commodities", "Two issuers of gold tokens.", [
    ["XAUt", 6000],
    ["PAXG", 4000],
  ]),
  basket("b_index", "Index funds", "solana", "Stocks", "The S&P 500 and the Nasdaq 100.", [
    ["SPYx", 6000],
    ["QQQx", 4000],
  ]),
  basket("b_eco", "Solana ecosystem", "solana", "Crypto", "Jupiter, Raydium and Pyth.", [
    ["JUP", 4000],
    ["RAY", 3500],
    ["PYTH", 2500],
  ]),
];

const usdPot = (chain: ChainKey, usd: number) => {
  const coin = usdcOn(chain);
  const decimals = chain === "bsc" ? 18 : 6;
  return {
    asset: coin.address,
    symbol: coin.symbol,
    decimals,
    amount: (BigInt(Math.round(usd * 100)) * 10n ** BigInt(decimals - 2)).toString(),
    usdValue: usd,
  };
};

function strategies(template: Strategy): Strategy[] {
  const daily = (atUtc: string): Schedule => ({ mode: "interval", every: "day", atUtc, weekday: 1 });
  const weekly = (weekday: number, atUtc: string): Schedule => ({ mode: "interval", every: "week", atUtc, weekday });
  /** The last time a schedule ran, one period back. */
  const ran = (schedule: Schedule, days: number) => nextRunAfter(schedule, new Date(NOW - days * DAY))!.toISOString();
  const one = (id: string, name: string, walletId: string, basketId: string, daysOld: number, over: Partial<Strategy>): Strategy => {
    const chain = WALLETS.find((w) => w.id === walletId)!.chain;
    return {
      ...template,
      id,
      name,
      enabled: true,
      lifecycle: "active",
      closedAt: null,
      walletId,
      chain,
      triggerAssets: defaultTriggerAssets(chain),
      percentBps: 10_000,
      allocation: { mode: "basket", basketId },
      maxAssetsPerBuy: 4,
      minBatchUsd: null,
      minLiquidityUsd: null,
      dailyCapUsd: null,
      dex: "auto",
      stockRules: { tradingHours: "any", maxPremiumPct: 2, closedMarket: "wait", maxLastClosePremiumPct: null },
      pricingPolicy: "ANY_TIME_DEX",
      lanes: [],
      destination: { mode: "hold" },
      createdAt: iso(daysOld * DAY),
      updatedAt: iso(4 * DAY),
      ...over,
    };
  };
  const tech = daily("15:45");
  const blue = weekly(1, "12:00");
  const gold = weekly(5, "14:00");
  return [
    one("s_everyday", "Everyday mix", "w_mix_sol", "b_mix_all", 96, {
      schedule: { mode: "threshold", minBatchUsd: 50 },
      lanes: [
        { chain: "solana", walletId: "w_mix_sol", address: WALLETS[0]!.address },
        { chain: "bsc", walletId: "w_mix_bsc", address: EVM },
        { chain: "ethereum", walletId: "w_mix_eth", address: EVM },
      ],
      state: emptyState({
        pot: [
          { ...usdPot("solana", 33.6), chain: "solana" },
          { ...usdPot("bsc", 11.2), chain: "bsc" },
        ],
        potUsd: 44.8,
        lastBatchAt: iso(3.4 * HOUR),
        waitingReason: "pot $44.80 is under the $50 batch",
        lanes: [
          { chain: "solana", potUsd: 33.6, cashUsd: 0, inTransitUsd: 0, owed: [] },
          { chain: "bsc", potUsd: 11.2, cashUsd: 0, inTransitUsd: 0, owed: [] },
          { chain: "ethereum", potUsd: 0, cashUsd: 0, inTransitUsd: 0, owed: [] },
        ],
      }),
    }),
    one("s_tech", "Tech stocks, daily", "w_tech_sol", "b_tech", 64, {
      schedule: tech,
      percentBps: 10_000,
      minBatchUsd: 8,
      maxAssetsPerBuy: 1,
      state: emptyState({ pot: [usdPot("solana", 8)], potUsd: 8, lastBatchAt: ran(tech, 1) }),
    }),
    one("s_blue", "Blue chips to the Ledger", "w_blue_eth", "b_blue_chips", 118, {
      schedule: blue,
      percentBps: 5000,
      minBatchUsd: 50,
      destination: { mode: "forward", address: LEDGER, delivery: "direct_or_forward" },
      state: emptyState({ pot: [usdPot("ethereum", 37.5)], potUsd: 37.5, lastBatchAt: ran(blue, 7) }),
    }),
    one("s_bnb", "BNB Chain at $15", "w_bnb_bsc", "b_bnb", 52, {
      schedule: { mode: "threshold", minBatchUsd: 15 },
      state: emptyState({ pot: [usdPot("bsc", 9.3)], potUsd: 9.3, lastBatchAt: iso(2 * MIN) }),
    }),
    one("s_gold", "Gold on Fridays", "w_gold_eth", "b_gold", 87, {
      schedule: gold,
      percentBps: 2500,
      minBatchUsd: 25,
      state: emptyState({ pot: [usdPot("ethereum", 31.2)], potUsd: 31.2, lastBatchAt: ran(gold, 7) }),
    }),
    one("s_eco", "Solana ecosystem", "w_eco_sol", "b_eco", 33, {
      enabled: false,
      lifecycle: "paused",
      schedule: { mode: "per_deposit" },
      percentBps: 2000,
      state: emptyState({ lastBatchAt: iso(9 * DAY) }),
    }),
  ];
}

/** What each strategy has been buying, for the Portfolio page (mock-portfolio.ts): paper buys, like the install. */
export const SHOWCASE_PLANS = [
  { strategyId: "s_blue", mode: "paper" as const, from: 115, everyDays: 7, usd: 50, basketIds: ["b_blue_chips"] },
  { strategyId: "s_everyday", mode: "paper" as const, from: 94, everyDays: 6, usd: 50, basketIds: ["b_mix_all"] },
  { strategyId: "s_gold", mode: "paper" as const, from: 85, everyDays: 7, usd: 30, basketIds: ["b_gold"] },
  { strategyId: "s_tech", mode: "paper" as const, from: 62, everyDays: 1, usd: 8, basketIds: ["b_tech"] },
  { strategyId: "s_bnb", mode: "paper" as const, from: 50, everyDays: 2, usd: 15, basketIds: ["b_bnb"] },
  { strategyId: "s_eco", mode: "paper" as const, from: 31, until: 9, everyDays: 4, usd: 10, basketIds: ["b_eco"] },
];

/** The same buys day by day, for Home's figures, so that Home and Portfolio tell one story. Two buys of the last month failed. */
export function showcaseAnalytics(analytics: Analytics): Analytics {
  const daily = analytics.daily.map(({ day }, i, all) => {
    const ago = all.length - 1 - i;
    const row = { day, buys: 0, volumeUsd: 0, feesUsd: 0, failed: ago === 8 || ago === 19 ? 1 : 0 };
    for (const plan of SHOWCASE_PLANS) {
      if (ago > plan.from || ago < (plan.until ?? 0) || (plan.from - ago) % plan.everyDays !== 0) continue;
      const b = BASKETS.find((x) => x.id === plan.basketIds[0])!;
      row.volumeUsd += plan.usd;
      row.buys += b.items.length;
      row.feesUsd += b.items.reduce((fee, item) => fee + ((item.chain ?? b.chain) === "ethereum" ? 0.11 : 0.012), 0);
    }
    return row;
  });
  const sum = (of: (d: (typeof daily)[number]) => number) => daily.reduce((n, d) => n + of(d), 0);
  const buys = sum((d) => d.buys);
  const feesUsd = Math.round(sum((d) => d.feesUsd) * 100) / 100;
  return { ...analytics, daily, totals: { ...analytics.totals, feesUsd, successRate: buys / (buys + sum((d) => d.failed)) } };
}

/** The buys Activity shows, oldest first. The newest is still running. */
export function showcaseBatches(): BatchSpec[] {
  const legs = (basketId: string, usd: number, chain?: ChainKey, direct = false) => {
    const b = BASKETS.find((x) => x.id === basketId)!;
    const items = b.items.filter((i) => chain === undefined || (i.chain ?? b.chain) === chain);
    const weight = items.reduce((n, i) => n + i.weightBps, 0);
    return items.map((i) => ({ out: i.token, usd: Math.round((usd * i.weightBps * 100) / weight) / 100, ...(direct && { direct }) }));
  };
  const from = (chain: ChainKey, usd: number, share = 1) => [{ kind: "deposit" as const, asset: usdcOn(chain).address, usd, share }];
  const hours = (h: number) => h * 60;
  /** The daily strategy buys one stock a day, the next one each time. */
  const stock = (id: string, symbol: string, h: number): BatchSpec => ({
    id,
    strategyId: "s_tech",
    minsAgo: hours(h),
    sources: from("solana", 8),
    legs: [{ out: at("solana", symbol), usd: 8 }],
  });
  const lane = (chain: ChainKey, usd: number, h: number): BatchSpec => ({
    id: `show_mix_${chain}`,
    strategyId: "s_everyday",
    lane: chain,
    minsAgo: hours(h),
    sources: from(chain, usd),
    legs: legs("b_mix_all", usd, chain),
  });
  return [
    { id: "show_blue_1", strategyId: "s_blue", minsAgo: hours(243.5), sources: from("ethereum", 100, 0.5), legs: legs("b_blue_chips", 50, undefined, true) },
    { id: "show_gold_1", strategyId: "s_gold", minsAgo: hours(145.5), sources: from("ethereum", 120, 0.25), legs: legs("b_gold", 30) },
    stock("show_tech_4", "GOOGLx", 95.7),
    { id: "show_blue_2", strategyId: "s_blue", minsAgo: hours(75.5), sources: from("ethereum", 150, 0.5), legs: legs("b_blue_chips", 75, undefined, true) },
    stock("show_tech_3", "MSFTx", 71.7),
    stock("show_tech_2", "AAPLx", 47.7),
    { id: "show_bnb_1", strategyId: "s_bnb", minsAgo: hours(27), sources: from("bsc", 15), legs: legs("b_bnb", 15) },
    stock("show_tech_1", "NVDAx", 23.7),
    lane("solana", 50, 6.2),
    lane("ethereum", 50, 4.1),
    lane("bsc", 50, 3.4),
    {
      id: "show_bnb_2",
      strategyId: "s_bnb",
      minsAgo: 2,
      sources: from("bsc", 20),
      legs: legs("b_bnb", 20).map((l, i) => (i === 0 ? l : { ...l, status: i === 1 ? ("submitted" as const) : ("pending" as const) })),
    },
  ];
}

const ADDRESS_BOOK: AddressBookEntry[] = [
  { id: "a_ledger", chain: "ethereum", address: LEDGER, label: "Ledger", createdAt: iso(118 * DAY), icon: { kind: "glyph", glyph: "shield", tone: "teal" } },
  {
    id: "a_bnb",
    chain: "bsc",
    address: "0x71c0e5b8d3a24f9617c8a0e2b5d4f3917a6c8e20",
    label: "BNB savings",
    createdAt: iso(52 * DAY),
    icon: { kind: "glyph", glyph: "piggy-bank", tone: "amber" },
  },
  {
    id: "a_sol_vault",
    chain: "solana",
    address: "4Nd1mYQq7qkL3vTn8WcJ6pXeA2sRzHuB9fKtGoDyVa5E",
    label: "Solana vault",
    createdAt: iso(33 * DAY),
    icon: { kind: "glyph", glyph: "vault", tone: "violet" },
  },
];

/** What each wallet holds: its chain's coin for fees, then what was bought. */
function balances() {
  const NATIVES: Partial<Record<ChainKey, { symbol: string; decimals: number; price: number }>> = {
    ethereum: { symbol: "ETH", decimals: 18, price: 3412.5 },
    bsc: { symbol: "BNB", decimals: 18, price: 618.2 },
    solana: { symbol: "SOL", decimals: 9, price: 187.4 },
  };
  const units = (human: number, decimals: number) => (BigInt(Math.round(human * 1e6)) * 10n ** BigInt(Math.max(0, decimals - 6))).toString();
  const row = (chain: ChainKey, symbol: string, usd: number) => {
    const known = symbol === NATIVE ? undefined : SHOWCASE_TOKENS.find((t) => t.chain === chain && t.symbol === symbol)!;
    const coin = known ?? NATIVES[chain]!;
    return { asset: known?.address ?? NATIVE, symbol: coin.symbol, decimals: coin.decimals, amount: units(usd / coin.price, coin.decimals), usdValue: usd };
  };
  const of = (chain: ChainKey, gas: number, held: [string, number][]) => [row(chain, NATIVE, gas), ...held.map(([symbol, usd]) => row(chain, symbol, usd))];
  return {
    w_mix_sol: of("solana", 18.74, [
      ["SPYx", 291.6],
      ["cbBTC", 214.3],
      ["USDC", 33.6],
    ]),
    w_mix_bsc: of("bsc", 12.36, [
      ["TSLAon", 171.2],
      ["USDT", 11.2],
    ]),
    w_mix_eth: of("ethereum", 41.9, [["XAUt", 168.4]]),
    w_tech_sol: of("solana", 14.1, [
      ["NVDAx", 158.2],
      ["AAPLx", 127.4],
      ["MSFTx", 124.9],
      ["GOOGLx", 109.6],
      ["USDC", 8],
    ]),
    w_blue_eth: of("ethereum", 58.6, [["USDC", 37.5]]),
    w_bnb_bsc: of("bsc", 21.8, [
      ["SPYon", 152.1],
      ["NVDAon", 118.7],
      ["CAKE", 109.2],
      ["USDT", 9.3],
    ]),
    w_gold_eth: of("ethereum", 36.2, [
      ["XAUt", 231.5],
      ["PAXG", 154.8],
      ["USDC", 31.2],
    ]),
    w_eco_sol: of("solana", 11.3, [
      ["JUP", 26.4],
      ["RAY", 22.9],
      ["PYTH", 15.8],
    ]),
    w_ledger: of("ethereum", 204.75, [
      ["WBTC", 438.6],
      ["LINK", 171.8],
      ["AAVE", 131.2],
      ["UNI", 118.4],
    ]),
  };
}

type Db = {
  tokens: Token[];
  assessments: Record<string, Tradability>;
  wallets: Wallet[];
  balances: Record<string, { asset: string; symbol: string; decimals: number; amount: string; usdValue: number | null }[]>;
  baskets: Basket[];
  basketChanges: unknown[];
  strategies: Strategy[];
  deposits: unknown[];
  executions: unknown[];
  bridges: unknown[];
  addressBook: AddressBookEntry[];
  splits: Record<string, DepositSplit>;
  vault: { derivedWallets: number; importedWallets: number };
};

export function applyShowcase(db: Db): void {
  db.tokens = SHOWCASE_TOKENS.map(toToken);
  db.assessments = Object.fromEntries(SHOWCASE_TOKENS.map((t, i) => [`${t.chain}:${t.address}`, assessmentOf(t, i)]));
  db.strategies = strategies(db.strategies[0]!);
  db.wallets = WALLETS;
  db.balances = balances();
  db.baskets = BASKETS;
  db.addressBook = ADDRESS_BOOK;
  Object.assign(db.vault, { derivedWallets: WALLETS.filter((w) => w.keySource === "seed").length, importedWallets: 0 });
  for (const list of [db.basketChanges, db.deposits, db.executions, db.bridges]) list.length = 0;
  db.splits = {};
}

/** A wallet's fee money: the coin it holds, and for how many swaps that is enough at the chain's usual fee. */
export function showcaseGas({ id, chain }: Pick<Wallet, "id" | "chain">): GasStatus {
  const held = balances()[id as keyof ReturnType<typeof balances>][0]!;
  const [swapUsd, reserve] = chain === "ethereum" ? [0.31, "5000000000000000"] : chain === "bsc" ? [0.03, "5000000000000000"] : [0.002, "20000000"];
  const swap = Math.round((Number(held.amount) * swapUsd) / held.usdValue);
  return {
    native: held.amount,
    reserve,
    swapFee: { economy: String(swap), standard: String(Math.round(swap * 1.7)), fast: String(swap * 3) },
    swapFeeUsd: { economy: swapUsd, standard: swapUsd * 1.7, fast: swapUsd * 3 },
    runway: Math.floor(held.usdValue / swapUsd),
    low: false,
  };
}

/** The primary wallet of each chain, chosen already: Wallets then has nothing to suggest. */
export const SHOWCASE_PRIMARY = ["w_gold_eth", "w_bnb_bsc", "w_tech_sol"].map((id) => {
  const w = WALLETS.find((x) => x.id === id)!;
  return { chain: w.chain, kind: "wallet" as const, walletId: w.id, address: w.address, label: w.label, setAt: iso(30 * DAY) };
});
