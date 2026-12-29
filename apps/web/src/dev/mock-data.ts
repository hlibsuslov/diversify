/** Seed data for the dev-only mock API. Never imported by production code. */
import {
  assetKindOf,
  CHAIN_STABLES,
  CHAINS,
  defaultSources,
  defaultTriggerAssets,
  eventCategory,
  LIQUIDITY_LADDER_USD,
  NATIVE,
  nextRunAfter,
  readableTokenName,
  type AddressBookEntry,
  type Analytics,
  type Basket,
  type BasketChange,
  type BooksReport,
  type BridgeOp,
  type ChainKey,
  type ChainStatus,
  type CrossChainPreview,
  type CrossChainPreviewRequest,
  type Deposit,
  type DepositSplit,
  type EventEntry,
  type Execution,
  type GasStatus,
  type RouteOption,
  type Schedule,
  type Settings,
  type StockProvider,
  type Strategy,
  type StrategyState,
  type TelegramStatus,
  type Token,
  type Tradability,
  type TradabilityStatus,
  type Wallet,
  waitRecord,
  NO_KEY_BOUNDS,
} from "@diversify/shared";
import type { ApiKey } from "@/lib/types";

export const NOW = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261209);
const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)] as T;
export const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join("");
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const b58 = (n: number) => Array.from({ length: n }, () => B58[Math.floor(rand() * B58.length)]).join("");
export const newId = (prefix: string) => `${prefix}_${hex(8)}`;

export const NATIVE_PRICE: Partial<Record<ChainKey, number>> = {
  ethereum: 3412.5,
  sepolia: 3412.5,
  bsc: 618.2,
  "bsc-testnet": 618.2,
  solana: 187.4,
  "solana-devnet": 187.4,
  mock: 1,
};

// ---------- Tokens ----------

type Level = "low" | "medium" | "high" | "unknown";
interface Seed {
  chain: ChainKey;
  symbol: string;
  name: string;
  address: string;
  decimals: number;
  price: number;
  change: number;
  liq: number;
  vol: number;
  mcap: number | null;
  fdv: number | null;
  ageDays: number;
  level: Level;
  verified: boolean;
  tags: string[];
  flags?: [string, "info" | "warn" | "danger", string][];
  favorite?: boolean;
  /** Market-cap rank of the canonical contract; omitted = not ranked. */
  rank?: number;
  stock?: { provider: StockProvider; ticker: string; isin: string | null; halted: boolean; referencePriceUsd: number | null };
}

const CURATED: Seed[] = [
  {
    chain: "ethereum",
    symbol: "WETH",
    name: "Wrapped Ether",
    address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
    decimals: 18,
    rank: 30,
    price: 3412.5,
    change: 1.8,
    liq: 412_000_000,
    vol: 890_000_000,
    mcap: null,
    fdv: null,
    ageDays: 2400,
    level: "low",
    verified: true,
    tags: ["blue-chip", "wrapped"],
    favorite: true,
  },
  {
    chain: "ethereum",
    symbol: "USDC",
    name: "USD Coin",
    address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
    decimals: 6,
    rank: 4,
    price: 1.0,
    change: 0.01,
    liq: 520_000_000,
    vol: 1_200_000_000,
    mcap: 41_000_000_000,
    fdv: 41_000_000_000,
    ageDays: 2500,
    level: "low",
    verified: true,
    tags: ["stablecoin"],
  },
  {
    chain: "ethereum",
    symbol: "USDT",
    name: "Tether USD",
    address: "0xdac17f958d2ee523a2206206994597c13d831ec7",
    decimals: 6,
    rank: 3,
    price: 1.0,
    change: -0.02,
    liq: 380_000_000,
    vol: 2_100_000_000,
    mcap: 98_000_000_000,
    fdv: 98_000_000_000,
    ageDays: 2800,
    level: "low",
    verified: true,
    tags: ["stablecoin"],
  },
  {
    chain: "ethereum",
    symbol: "LINK",
    name: "Chainlink",
    address: "0x514910771af9ca656af840dff83e8264ecf986ca",
    decimals: 18,
    rank: 15,
    price: 18.74,
    change: 3.42,
    liq: 62_000_000,
    vol: 148_000_000,
    mcap: 11_700_000_000,
    fdv: 18_700_000_000,
    ageDays: 2300,
    level: "low",
    verified: true,
    tags: ["oracle", "blue-chip"],
    favorite: true,
  },
  {
    chain: "ethereum",
    symbol: "UNI",
    name: "Uniswap",
    address: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
    decimals: 18,
    rank: 38,
    price: 9.12,
    change: -2.15,
    liq: 38_000_000,
    vol: 71_000_000,
    mcap: 5_500_000_000,
    fdv: 9_100_000_000,
    ageDays: 2200,
    level: "low",
    verified: true,
    tags: ["dex", "governance"],
  },
  {
    chain: "ethereum",
    symbol: "AAVE",
    name: "Aave",
    address: "0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9",
    decimals: 18,
    rank: 47,
    price: 286.4,
    change: 0.9,
    liq: 24_000_000,
    vol: 52_000_000,
    mcap: 4_300_000_000,
    fdv: 4_580_000_000,
    ageDays: 2100,
    level: "low",
    verified: true,
    tags: ["lending", "governance"],
  },
  {
    chain: "ethereum",
    symbol: "PEPE",
    name: "Pepe",
    address: "0x6982508145454ce325ddbe47a25d4ec3d2311933",
    decimals: 18,
    rank: 40,
    price: 0.00001184,
    change: 11.6,
    liq: 21_500_000,
    vol: 410_000_000,
    mcap: 4_980_000_000,
    fdv: 4_980_000_000,
    ageDays: 1330,
    level: "medium",
    verified: true,
    tags: ["meme"],
    flags: [
      ["owner_renounced", "info", "Contract ownership is renounced."],
      ["holder_concentration", "warn", "Top 10 holders own 31% of the supply."],
    ],
  },
  {
    chain: "ethereum",
    symbol: "SHIB",
    name: "Shiba Inu",
    address: "0x95ad61b0a150d79219dcf64e1e6cc01f0b64c4ce",
    decimals: 18,
    rank: 20,
    price: 0.00002631,
    change: -4.4,
    liq: 18_300_000,
    vol: 205_000_000,
    mcap: 15_500_000_000,
    fdv: 15_500_000_000,
    ageDays: 1900,
    level: "low",
    verified: true,
    tags: ["meme"],
  },
  {
    chain: "ethereum",
    symbol: "ZKAI",
    name: "ZeroKnowledge AI",
    address: "0x3b7e1d5a9c2f4086be71d0a6f95c2e48a1d7b3c9",
    decimals: 18,
    price: 0.0482,
    change: 62.4,
    liq: 148_000,
    vol: 912_000,
    mcap: 1_900_000,
    fdv: 48_200_000,
    ageDays: 3,
    level: "high",
    verified: false,
    tags: ["ai", "new"],
    flags: [
      ["new_pair", "warn", "Trading pair was created 3 days ago."],
      ["owner_can_mint", "danger", "The owner can mint new tokens without limit."],
      ["liquidity_unlocked", "danger", "92% of pool liquidity is not locked."],
      ["sell_tax", "warn", "Sell tax of 6% detected in simulation."],
    ],
  },
  {
    chain: "bsc",
    symbol: "WBNB",
    name: "Wrapped BNB",
    address: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
    decimals: 18,
    rank: 25,
    price: 618.2,
    change: 0.7,
    liq: 240_000_000,
    vol: 410_000_000,
    mcap: null,
    fdv: null,
    ageDays: 1900,
    level: "low",
    verified: true,
    tags: ["blue-chip", "wrapped"],
  },
  {
    chain: "bsc",
    symbol: "USDT",
    name: "Tether USD (BSC)",
    address: "0x55d398326f99059ff775485246999027b3197955",
    decimals: 18,
    rank: 3,
    price: 1.0,
    change: 0.0,
    liq: 190_000_000,
    vol: 640_000_000,
    mcap: null,
    fdv: null,
    ageDays: 1800,
    level: "low",
    verified: true,
    tags: ["stablecoin"],
  },
  {
    chain: "bsc",
    symbol: "CAKE",
    name: "PancakeSwap Token",
    address: "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82",
    decimals: 18,
    rank: 120,
    price: 2.64,
    change: -1.2,
    liq: 31_000_000,
    vol: 44_000_000,
    mcap: 760_000_000,
    fdv: 1_050_000_000,
    ageDays: 1900,
    level: "low",
    verified: true,
    tags: ["dex"],
    favorite: true,
  },
  {
    chain: "bsc",
    symbol: "XVS",
    name: "Venus",
    address: "0xcf6bb5389c92bdda8a3747ddb454cb7a64626c63",
    decimals: 18,
    rank: 640,
    price: 8.31,
    change: 2.2,
    liq: 4_100_000,
    vol: 6_300_000,
    mcap: 140_000_000,
    fdv: 240_000_000,
    ageDays: 1800,
    level: "low",
    verified: true,
    tags: ["lending"],
  },
  {
    chain: "bsc",
    symbol: "MOONPUP",
    name: "Moon Pup",
    address: "0x91a4c0d3e7b5f2186a9d4c03e8b7f15a62d90e4b",
    decimals: 9,
    price: 0.00000042,
    change: -38.7,
    liq: 31_000,
    vol: 188_000,
    mcap: 420_000,
    fdv: 420_000,
    ageDays: 9,
    level: "high",
    verified: false,
    tags: ["meme", "new"],
    flags: [
      ["honeypot_suspect", "danger", "Simulated sells reverted. This may be a honeypot."],
      ["sell_tax", "danger", "Sell tax of 24% detected."],
      ["low_liquidity", "warn", "Pool liquidity is below $50K."],
    ],
  },
  {
    chain: "solana",
    symbol: "SOL",
    name: "Wrapped SOL",
    address: "So11111111111111111111111111111111111111112",
    decimals: 9,
    rank: 7,
    price: 187.4,
    change: 2.6,
    liq: 310_000_000,
    vol: 1_400_000_000,
    mcap: null,
    fdv: null,
    ageDays: 1500,
    level: "low",
    verified: true,
    tags: ["blue-chip", "wrapped"],
  },
  {
    chain: "solana",
    symbol: "USDC",
    name: "USD Coin",
    address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    decimals: 6,
    rank: 4,
    price: 1.0,
    change: 0.0,
    liq: 280_000_000,
    vol: 1_050_000_000,
    mcap: null,
    fdv: null,
    ageDays: 1500,
    level: "low",
    verified: true,
    tags: ["stablecoin"],
  },
  {
    chain: "solana",
    symbol: "JUP",
    name: "Jupiter",
    address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    decimals: 6,
    rank: 80,
    price: 0.84,
    change: 5.3,
    liq: 22_000_000,
    vol: 61_000_000,
    mcap: 1_130_000_000,
    fdv: 8_400_000_000,
    ageDays: 690,
    level: "low",
    verified: true,
    tags: ["dex", "governance"],
    favorite: true,
  },
  {
    chain: "solana",
    symbol: "BONK",
    name: "Bonk",
    address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    decimals: 5,
    rank: 70,
    price: 0.00003411,
    change: 8.9,
    liq: 14_800_000,
    vol: 98_000_000,
    mcap: 2_660_000_000,
    fdv: 3_100_000_000,
    ageDays: 1080,
    level: "low",
    verified: true,
    tags: ["meme"],
  },
  {
    chain: "solana",
    symbol: "WIF",
    name: "dogwifhat",
    address: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
    decimals: 6,
    rank: 90,
    price: 2.18,
    change: -6.1,
    liq: 19_400_000,
    vol: 142_000_000,
    mcap: 2_180_000_000,
    fdv: 2_180_000_000,
    ageDays: 750,
    level: "medium",
    verified: true,
    tags: ["meme"],
    flags: [["holder_concentration", "warn", "Top 10 holders own 27% of the supply."]],
  },
  {
    chain: "solana",
    symbol: "RAYD",
    name: "Raydium Dust",
    address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    decimals: 6,
    price: 0.0061,
    change: 140.2,
    liq: 62_000,
    vol: 1_840_000,
    mcap: 610_000,
    fdv: 6_100_000,
    ageDays: 1,
    level: "high",
    verified: false,
    tags: ["new"],
    flags: [
      ["new_pair", "warn", "Trading pair was created 1 day ago."],
      ["mint_authority", "danger", "Mint authority is not renounced."],
      ["freeze_authority", "danger", "A freeze authority can lock holders' tokens."],
    ],
  },
  {
    chain: "ethereum",
    symbol: "XAUt",
    name: "Tether Gold",
    address: "0x68749665ff8d2d112fa859aa293f07a622782f38",
    decimals: 6,
    price: 4310,
    change: 0.4,
    liq: 15_172_161,
    vol: 3_941_747,
    mcap: 3_025_000_000,
    fdv: null,
    ageDays: 2_100,
    level: "low",
    verified: true,
    tags: ["gold"],
  },
  {
    chain: "ethereum",
    symbol: "PAXG",
    name: "PAX Gold",
    address: "0x45804880de22913dafe09f4980848ece6ecbaf78",
    decimals: 18,
    price: 4305,
    change: 0.4,
    liq: 14_830_095,
    vol: 1_976_190,
    mcap: 1_200_000_000,
    fdv: null,
    ageDays: 2_300,
    level: "low",
    verified: true,
    tags: ["gold"],
  },
  {
    chain: "ethereum",
    symbol: "TSLAx",
    name: "Tesla xStock",
    address: "0x8ad3c73f833d3f9a523ab01476625f269aeb7cf0",
    decimals: 18,
    price: 342.8,
    change: 1.2,
    liq: 3_200_000,
    vol: 1_100_000,
    mcap: null,
    fdv: null,
    ageDays: 330,
    level: "low",
    verified: true,
    tags: ["stock", "xstocks"],
    stock: { provider: "xstocks", ticker: "TSLA", isin: "US88160R1014", halted: false, referencePriceUsd: 341.2 },
  },
  {
    chain: "ethereum",
    symbol: "AAPLon",
    name: "Apple (Ondo Global Markets)",
    address: "0x14c3abf95cb9c93a8b82c1cdcb76d72cb87b2d4c",
    decimals: 18,
    price: 231.4,
    change: -0.4,
    liq: 4_800_000,
    vol: 1_700_000,
    mcap: null,
    fdv: null,
    ageDays: 280,
    level: "low",
    verified: true,
    tags: ["stock", "ondo"],
    stock: { provider: "ondo", ticker: "AAPL", isin: "US0378331005", halted: false, referencePriceUsd: 230.0 },
  },
  {
    chain: "ethereum",
    symbol: "NVDAon",
    name: "NVIDIA (Ondo Global Markets)",
    address: "0xa9ee28c80f960b889dfbd1902055218cba016f75",
    decimals: 18,
    price: 141.9,
    change: 3.1,
    liq: 2_100_000,
    vol: 2_400_000,
    mcap: null,
    fdv: null,
    ageDays: 280,
    level: "medium",
    verified: true,
    tags: ["stock", "ondo"],
    stock: { provider: "ondo", ticker: "NVDA", isin: "US67066G1040", halted: true, referencePriceUsd: 138.4 },
    flags: [["issuer_halt", "danger", "The issuer has halted minting and redemptions."]],
  },
  {
    chain: "solana",
    symbol: "TSLAx",
    name: "Tesla xStock",
    address: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
    decimals: 8,
    price: 342.5,
    change: 1.1,
    liq: 2_600_000,
    vol: 900_000,
    mcap: null,
    fdv: null,
    ageDays: 330,
    level: "low",
    verified: true,
    tags: ["stock", "xstocks"],
    stock: { provider: "xstocks", ticker: "TSLA", isin: "US88160R1014", halted: false, referencePriceUsd: 341.2 },
  },
  {
    // Issue #48: a $721 pool, but a market maker (JupiterZ) fills it from USDC at about the share price.
    chain: "solana",
    symbol: "Vx",
    name: "Visa xStock",
    address: "XsqgsbXwWogGJsNcVZ3TyVouy2MbTkfCFhCGGGcQZ2p",
    decimals: 8,
    price: 420.1,
    change: 0.4,
    liq: 721,
    vol: 1_200,
    mcap: null,
    fdv: null,
    ageDays: 330,
    level: "low",
    verified: true,
    tags: ["stock", "xstocks"],
    stock: { provider: "xstocks", ticker: "V", isin: "US92826C8394", halted: false, referencePriceUsd: 419.55 },
  },
  {
    // The KYIVx case (2026-12-18, production): the xStock exists on Solana but nothing trades it there. Jupiter answers
    // "No routes found" to every buy, so the token is set aside and checked again (docs/LIQUIDITY.md). Placeholder mint.
    chain: "solana",
    symbol: "KYIVx",
    name: "Kyivstar xStock",
    address: "XsKyivstarMockMint1111111111111111111111111",
    decimals: 8,
    price: 12.4,
    change: 0,
    liq: 0,
    vol: 0,
    mcap: null,
    fdv: null,
    ageDays: 60,
    level: "low",
    verified: true,
    // No stock metadata on purpose: the mock's session and pricing-policy scenarios stay as they are; the case is about the route.
    tags: ["stock", "xstocks"],
  },
  {
    chain: "sepolia",
    symbol: "WETH",
    name: "Wrapped Ether (Sepolia)",
    address: "0xfff9976782d46cc05630d1f6ebab18b2324d6b14",
    decimals: 18,
    price: 3412.5,
    change: 0,
    liq: 900_000,
    vol: 12_000,
    mcap: null,
    fdv: null,
    ageDays: 400,
    level: "unknown",
    verified: true,
    tags: ["testnet"],
  },
];

const MEME_WORDS = [
  "Orbit",
  "Pixel",
  "Nova",
  "Quark",
  "Drift",
  "Ember",
  "Lumen",
  "Cipher",
  "Atlas",
  "Ripple",
  "Vector",
  "Helio",
  "Mosaic",
  "Tundra",
  "Zenith",
  "Saga",
  "Pulse",
  "Fable",
  "Glyph",
  "Harbor",
];

function generated(): Seed[] {
  const out: Seed[] = [];
  const chains: ChainKey[] = ["ethereum", "bsc", "solana"];
  for (let i = 0; i < 360; i++) {
    const chain = chains[i % 3] as ChainKey;
    const word = MEME_WORDS[i % MEME_WORDS.length] as string;
    const liq = Math.round(10 ** (4.2 + rand() * 3.6));
    const level: Level = liq > 2_000_000 ? "low" : liq > 150_000 ? pick(["low", "medium", "medium"] as const) : pick(["medium", "high", "high"] as const);
    out.push({
      chain,
      symbol: `${word.slice(0, 4).toUpperCase()}${i % 7 === 0 ? "X" : ""}`,
      name: `${word} ${pick(["Protocol", "Finance", "Network", "Token", "DAO"])}`,
      address: chain === "solana" ? b58(44) : `0x${hex(40)}`,
      decimals: chain === "solana" ? 6 : 18,
      price: 10 ** (-6 + rand() * 7),
      change: Math.round((rand() * 40 - 16) * 100) / 100,
      liq,
      vol: Math.round(liq * (0.2 + rand() * 3)),
      mcap: rand() > 0.2 ? Math.round(liq * (8 + rand() * 60)) : null,
      fdv: rand() > 0.1 ? Math.round(liq * (12 + rand() * 120)) : null,
      ageDays: Math.round(2 + rand() * 900),
      level,
      verified: level === "low" && rand() > 0.35,
      tags: rand() > 0.5 ? [pick(["defi", "gaming", "ai", "meme", "infra"] as const)] : [],
      flags:
        level === "high"
          ? [["low_liquidity", "warn", "Pool liquidity is below $150K."]]
          : level === "medium"
            ? [["holder_concentration", "warn", "Top 10 holders own 35% of the supply."]]
            : [],
    });
    // Established generated tokens count as ranked; the rest stand in for look-alikes and fresh launches.
    const added = out[out.length - 1] as Seed;
    if (added.verified && added.mcap) added.rank = 150 + i;
  }
  return out;
}

/** A made-up address for the demo tokens below: "de" for demo, then the number. Never a real contract. */
const demo = (n: number) => `0xde${String(n).padStart(38, "0")}`;

/**
 * NVIDIA on BNB Chain from all three issuers, and a Binance-Peg token, for the token picker's grouped search. The addresses
 * are made up (see `demo`): real bStocks addresses come only from Binance's list, through the server.
 */
const DEMO_BSC: Seed[] = [
  {
    chain: "bsc",
    symbol: "NVDAB",
    name: "NVIDIA (bStocks)",
    address: demo(1),
    decimals: 18,
    price: 179.6,
    change: 2.4,
    liq: 2_400_000,
    vol: 3_100_000,
    mcap: null,
    fdv: null,
    ageDays: 170,
    level: "unknown",
    verified: true,
    tags: ["stock", "bstocks"],
    stock: { provider: "bstocks", ticker: "NVDA", isin: null, halted: false, referencePriceUsd: 179.1 },
  },
  {
    chain: "bsc",
    symbol: "NVDAon",
    name: "NVIDIA (Ondo Tokenized)",
    address: demo(2),
    decimals: 18,
    price: 179.9,
    change: 2.5,
    liq: 1_200_000,
    vol: 800_000,
    mcap: null,
    fdv: null,
    ageDays: 280,
    level: "low",
    verified: true,
    tags: ["stock", "ondo"],
    stock: { provider: "ondo", ticker: "NVDA", isin: null, halted: false, referencePriceUsd: 179.1 },
  },
  {
    chain: "bsc",
    symbol: "NVDAx",
    name: "NVIDIA xStock",
    address: demo(3),
    decimals: 18,
    price: 180.4,
    change: 2.6,
    liq: 650_000,
    vol: 420_000,
    mcap: null,
    fdv: null,
    ageDays: 330,
    level: "low",
    verified: true,
    tags: ["stock", "xstocks"],
    stock: { provider: "xstocks", ticker: "NVDA", isin: "US67066G1040", halted: false, referencePriceUsd: 179.1 },
  },
  {
    chain: "bsc",
    symbol: "ETH",
    name: "Binance-Peg Ethereum Token",
    address: demo(4),
    decimals: 18,
    rank: 31,
    price: 3410.8,
    change: 1.7,
    liq: 96_000_000,
    vol: 210_000_000,
    mcap: null,
    fdv: null,
    ageDays: 1900,
    level: "low",
    verified: true,
    tags: ["bridged"],
  },
];

function toToken(s: Seed, r: () => number): Token {
  return {
    chain: s.chain,
    address: s.address,
    symbol: s.symbol,
    name: readableTokenName(s.symbol, s.name),
    decimals: s.decimals,
    logoUrl: null,
    assetClass: s.stock ? ("stock" as const) : ("crypto" as const),
    stock: s.stock ? { ...s.stock, multiplier: 1, referenceAt: iso(8 * MIN) } : null,
    sources: s.verified ? ["coingecko", "dexscreener"] : ["dexscreener"],
    verified: s.verified,
    favorite: s.favorite ?? false,
    tags: s.tags,
    market: {
      priceUsd: s.price,
      liquidityUsd: s.liq,
      volume24hUsd: s.vol,
      fdvUsd: s.fdv,
      marketCapUsd: s.mcap,
      priceChange24hPct: s.change,
      pairCreatedAt: iso(s.ageDays * DAY),
      topPairUrl: null,
      updatedAt: iso(Math.round(r() * 20) * MIN),
    },
    risk: {
      level: s.level,
      flags: (s.flags ?? []).map(([code, severity, message]) => ({ code, severity, message })),
      checkedAt: iso(Math.round(1 + r() * 40) * MIN),
    },
    rank: s.rank ?? null,
    updatedAt: iso(5 * MIN),
  };
}

export function buildTokens(): Token[] {
  // The demo tokens take no numbers from the shared generator, so every other seed value stays as it was.
  const tokens = [...[...CURATED, ...generated()].map((s) => toToken(s, rand)), ...DEMO_BSC.map((s) => toToken(s, () => 0.5))];
  return tokens.map((t, i) => withMarketGaps(t, i - CURATED.length));
}

/**
 * The gaps a real catalog has, so the panel's empty states are seen here too: ranked coins carry CoinGecko's figures for the asset;
 * among the generated tokens some were never fetched, some were asked and no source has them, and some are hours old. Derived from
 * the index only, so the shared generator's numbers stay as they were.
 */
function withMarketGaps(t: Token, generatedIndex: number): Token {
  if (t.stock && t.market) return { ...t, quote: shareQuote(t) };
  const out: Token = t.rank !== null && t.market ? { ...t, quote: coinGeckoQuote(t.market.priceUsd ?? 1, t.rank, t.market.priceChange24hPct) } : t;
  if (generatedIndex < 0 || generatedIndex >= 360) return out;
  // A ranked coin without a DEX pair still has CoinGecko's figures (volume: every venue's).
  if (generatedIndex % 11 === 3) return { ...out, market: null, marketCheckedAt: iso(12 * MIN) };
  if (generatedIndex % 11 === 5) return out.quote ? { ...out, market: null } : { ...out, market: null, marketCheckedAt: null };
  if (generatedIndex % 11 === 7 && out.market) return { ...out, market: { ...out.market, updatedAt: iso(3 * 60 * MIN) } };
  return out;
}

/** A share's price and its company's market cap (SEC EDGAR's share count), which an ETF has none of and some companies don't report. */
function shareQuote(t: Token): NonNullable<Token["quote"]> {
  const priceUsd = t.stock?.referencePriceUsd ?? t.market?.priceUsd ?? null;
  const base = { priceUsd, volume24hUsd: null, change24hPct: null, scope: "asset", source: "xstocks", asOf: iso(9 * MIN) } as const;
  if (assetKindOf(t) === "etf") return { ...base, marketCapUsd: null };
  // Visa counts its share classes apart, so EDGAR's one number is missing.
  if (t.stock?.ticker === "V") return { ...base, marketCapUsd: null, marketCapMissing: "unreported" };
  return { ...base, marketCapUsd: Math.round((priceUsd ?? 1) * 2.4e9), marketCapSource: "sec-edgar", sharesAsOf: iso(60 * DAY) };
}

/** CoinGecko's figures for a ranked asset, a little older than the DEX pair so the pair's price is the one shown. */
function coinGeckoQuote(priceUsd: number, rank: number, change: number | null): NonNullable<Token["quote"]> {
  return {
    priceUsd: priceUsd * 1.001,
    marketCapUsd: Math.round(4e11 / rank),
    volume24hUsd: Math.round(2e10 / rank),
    change24hPct: change,
    scope: "asset",
    source: "coingecko",
    asOf: iso(25 * MIN),
  };
}

/**
 * A catalog the size of a real synced one, for ?mock=bulk: thousands of listed tokens (most of them
 * tokenized stocks on three chains), about a thousand with a market-cap rank, and almost none with
 * market data yet, because that is only fetched for tokens in use. Own generator, so the other seed
 * data stays the same with or without it.
 */
type Size = Tradability["sizes"][number];
const WAY = { source: "uniswap-v3", router: null, executable: true, amountOut: "1", priceImpactBps: 5, error: null };
const size = (usd: number, status: TradabilityStatus, over: Partial<Size> = {}): Size => {
  const works = status === "TRADABLE" || status === "TRADABLE_WITH_LIMITS";
  return {
    usd,
    amountIn: String(usd * 1_000_000),
    status,
    reason: null,
    paths: [],
    buy: works ? WAY : null,
    sell: works ? WAY : null,
    alternatives: [],
    roundTripCostPct: null,
    referenceDeviationPct: null,
    ...over,
  };
};

/**
 * A ladder at the sizes a liquidity profile is measured at ($10 to $10k): what a buy costs one way at each, in %, or null where that
 * size doesn't fill.
 */
const ladder = (costs: readonly (number | null)[]): Size[] =>
  LIQUIDITY_LADDER_USD.map((usd, i) => {
    const cost = costs[i] ?? null;
    return cost === null
      ? size(usd, "INSUFFICIENT_LIQUIDITY")
      : size(usd, "TRADABLE", { roundTripCostPct: cost * 2, buy: { ...WAY, priceImpactBps: Math.round(cost * 100) } });
  });

/**
 * The last tradability assessments the mock keeps (as the server keeps them, by `chain:address`): a few NVIDIA tokens, each in a
 * different state, a Tesla and an Apple token, gold and some crypto on the liquidity ladder (every grade of it, one of them old).
 * Every other token was never assessed ("not checked yet").
 */
export function buildAssessments(tokens: readonly Token[]): Record<string, Tradability> {
  // ageMs: how long ago it was checked (7 minutes when left out).
  const spec: { chain: ChainKey; symbol: string; sizes: Size[]; ageMs?: number }[] = [
    { chain: "bsc", symbol: "NVDAx", sizes: [size(1, "TRADABLE"), size(10, "TRADABLE"), size(100, "TRADABLE")] },
    {
      chain: "bsc",
      symbol: "NVDAon",
      sizes: [
        size(1, "INSUFFICIENT_LIQUIDITY", { buy: WAY }),
        // A venue that is off here pays more: the comparison names it.
        ...[10, 100].map((usd) =>
          size(usd, "TRADABLE_WITH_LIMITS", {
            buy: { ...WAY, amountOut: "1000" },
            alternatives: [{ ...WAY, source: "kyberswap", executable: false, amountOut: "1014" }],
          }),
        ),
      ],
    },
    { chain: "bsc", symbol: "NVDAB", sizes: [size(1, "MARKET_CLOSED"), size(10, "MARKET_CLOSED")] },
    { chain: "ethereum", symbol: "NVDAon", sizes: [size(1, "HALTED")] },
    { chain: "solana", symbol: "TSLAx", sizes: [size(1, "NO_SELL_ROUTE", { buy: WAY }), size(10, "EXCESSIVE_PRICE_IMPACT", { buy: WAY })] },
    {
      chain: "solana",
      symbol: "Vx",
      sizes: [1, 10, 100].map((usd) => size(usd, "TRADABLE", { buy: { ...WAY, source: "jupiter-order", router: "jupiterz" } })),
    },
    { chain: "solana", symbol: "KYIVx", sizes: LIQUIDITY_LADDER_USD.map((usd) => size(usd, "NO_BUY_ROUTE")) },
    {
      chain: "ethereum",
      symbol: "AAPLon",
      sizes: [
        size(1, "NO_BUY_ROUTE", {
          alternatives: [{ source: "jupiter-order", router: null, executable: false, amountOut: "5", priceImpactBps: 1, error: null }],
        }),
      ],
    },
    { chain: "ethereum", symbol: "XAUt", sizes: ladder([0.06, 0.09, 0.18, 0.4]) },
    { chain: "ethereum", symbol: "PAXG", sizes: ladder([0.35, 0.45, 1.2, null]) },
    { chain: "ethereum", symbol: "LINK", sizes: ladder([0.05, 0.07, 0.15, 0.45]) },
    { chain: "ethereum", symbol: "UNI", sizes: ladder([0.12, 0.2, 0.4, 1.3]) },
    { chain: "ethereum", symbol: "AAVE", sizes: ladder([0.1, 0.14, 0.3, 0.8]), ageMs: 3 * DAY },
    { chain: "ethereum", symbol: "PEPE", sizes: ladder([0.7, 0.95, 2.2, null]) },
    { chain: "ethereum", symbol: "ZKAI", sizes: ladder([null, null, null, null]) },
  ];
  const out: Record<string, Tradability> = {};
  for (const { chain, symbol, sizes, ageMs } of spec) {
    const token = tokens.find((t) => t.chain === chain && t.symbol === symbol);
    if (!token) continue;
    const working = sizes.filter((x) => x.status === "TRADABLE" || x.status === "TRADABLE_WITH_LIMITS");
    out[`${chain}:${token.address}`] = {
      chain,
      token: token.address,
      symbol: token.symbol,
      quoteAsset: CHAIN_STABLES[chain][0]?.address ?? "",
      checkedAt: iso(ageMs ?? 7 * MIN),
      sizes,
      maxTradableUsd: working.length ? Math.max(...working.map((x) => x.usd)) : null,
      status: sizes[0]!.status,
    };
  }
  return out;
}

export function buildBulkTokens(count: number): Token[] {
  const next = rng(77);
  const at = <T>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)] as T;
  const text = (n: number) => Array.from({ length: n }, () => String.fromCharCode(65 + Math.floor(next() * 26))).join("");
  const chains: ChainKey[] = ["ethereum", "bsc", "solana"];
  const out: Token[] = [];
  let ranked = 0;
  for (let i = 0; i < count; i++) {
    const chain = at(chains);
    const stock = next() < 0.62;
    const ticker = text(2 + Math.floor(next() * 3));
    const provider = at(["xstocks", "ondo"] as const);
    const rank = !stock && ranked < 1079 && next() < 0.3 ? 20 + ++ranked : null;
    out.push({
      chain,
      address: chain === "solana" ? b58(44) : `0x${hex(40)}`,
      symbol: stock ? `${ticker}${provider === "xstocks" ? "x" : "on"}` : `${ticker}${i % 11 === 0 ? "2" : ""}`,
      name: stock
        ? `${ticker} ${provider === "xstocks" ? "xStock" : "(Ondo Global Markets)"}`
        : `${at(MEME_WORDS)} ${at(["Coin", "Protocol", "Finance", "Swap"])}`,
      decimals: chain === "solana" ? 8 : 18,
      logoUrl: null,
      assetClass: stock ? "stock" : "crypto",
      stock: stock ? { provider, ticker, isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null } : null,
      sources: ["tokenlist"],
      verified: true,
      favorite: false,
      tags: stock
        ? ["stock", provider === "xstocks" ? "xstocks" : "ondo"]
        : rank
          ? ["top1000"]
          : [at(["community", "meme", "token-2022", "launchpad"] as const)],
      market: null,
      // The daily ranking brings CoinGecko's figures for ranked coins; nothing else has been fetched yet.
      quote: rank ? coinGeckoQuote(10 ** (3 - Math.log10(rank)), rank, null) : null,
      risk: null,
      rank,
      updatedAt: iso((Math.round(next() * 40) * DAY) / 4),
    });
  }
  return out;
}

// ---------- Wallets, balances, strategies ----------

export const OWNER_ADDRESS = "0x71C7656EC7ab88b098defB751B7401B5f6d8976F";

/** The addresses of the strategy with lanes: one EVM address on Ethereum and BNB Smart Chain, and one on Solana. */
export const LANE_EVM_ADDRESS = "0x6F2c8A41d09B7e35C1a8E4b7D3f9026A5c1B8e47";
export const LANE_SOL_ADDRESS = "Hq3Tn7WvXk2RbYd9LpFz5sMcAe8UjGo4NiVt6KxBrZwD";

export function buildWallets(): Wallet[] {
  return [
    {
      id: "w_eth1",
      chain: "ethereum",
      address: "0x8c3F2a6B9D41e07a5E2cF0b17d9A4E63b5f1A2d7",
      label: "Main deposits",
      role: "deposit",
      hasKey: true,
      keySource: "seed",
      derivationPath: "m/44'/60'/0'/0/0",
      vault: null,
      enabled: true,
      createdAt: iso(40 * DAY),
    },
    {
      id: "w_bsc1",
      chain: "bsc",
      address: "0x2B9e04C7a1D5F83e6b0A9c47D2e18F5a3C6b7E90",
      label: "BSC deposits",
      role: "deposit",
      hasKey: true,
      keySource: "standalone",
      derivationPath: null,
      vault: null,
      enabled: true,
      createdAt: iso(31 * DAY),
    },
    {
      id: "w_sol1",
      chain: "solana",
      address: "9wB4kQz7Hn2VfLd8X3sTpYc6RaMeU1gJoNvK5iDhZtEq",
      label: "Solana deposits",
      role: "deposit",
      hasKey: true,
      keySource: "seed",
      derivationPath: "m/44'/501'/0'/0'",
      vault: null,
      enabled: true,
      createdAt: iso(22 * DAY),
    },
    {
      id: "w_eth2",
      chain: "ethereum",
      address: "0x5aD3b8E1c72F94a06dB3e5C1f8A790d24B6c3E1f",
      label: "Cold storage (watch)",
      role: "vault",
      hasKey: false,
      keySource: "watch",
      derivationPath: null,
      vault: null,
      enabled: true,
      createdAt: iso(60 * DAY),
    },
    // A strategy's own derived address, and a spare derived address that no strategy feeds.
    {
      id: "w_eth_mix",
      chain: "ethereum",
      address: "0xA41c9e07B3d5F6812e0c7a94D5b3E8f2C1a6D0b3",
      label: "Daily stocks and blue chips",
      role: "deposit",
      hasKey: true,
      keySource: "seed",
      derivationPath: "m/44'/60'/0'/0/1",
      vault: null,
      enabled: true,
      createdAt: iso(9 * DAY),
    },
    {
      id: "w_eth_spare",
      chain: "ethereum",
      address: "0x3e7B52a9C1f40d86E5b2a7C93D0f18e6A4b9c5D2",
      label: "Spare address",
      role: "deposit",
      hasKey: true,
      keySource: "seed",
      derivationPath: "m/44'/60'/0'/0/2",
      vault: null,
      enabled: true,
      createdAt: iso(4 * DAY),
    },
    // The strategy with lanes: its wallet on each chain its basket touches. Ethereum and BNB Smart Chain share one address.
    {
      id: "w_lane_eth",
      chain: "ethereum",
      address: LANE_EVM_ADDRESS,
      label: "Gold and Visa across chains",
      role: "deposit",
      hasKey: true,
      keySource: "seed",
      derivationPath: "m/44'/60'/0'/0/3",
      vault: null,
      enabled: true,
      createdAt: iso(6 * DAY),
    },
    {
      id: "w_lane_bsc",
      chain: "bsc",
      address: LANE_EVM_ADDRESS,
      label: "Gold and Visa across chains",
      role: "deposit",
      hasKey: true,
      keySource: "seed",
      derivationPath: "m/44'/60'/0'/0/3",
      vault: null,
      enabled: true,
      createdAt: iso(6 * DAY),
    },
    {
      id: "w_lane_sol",
      chain: "solana",
      address: LANE_SOL_ADDRESS,
      label: "Gold and Visa across chains",
      role: "deposit",
      hasKey: true,
      keySource: "seed",
      derivationPath: "m/44'/501'/1'/0'",
      vault: null,
      enabled: true,
      createdAt: iso(6 * DAY),
    },
    // What setup made in older versions: an index-0 address per chain. This one never received anything.
    {
      id: "w_bsc0",
      chain: "bsc",
      address: "0x4D1b6E0a92C37f58B1e3d0A7c95F2b84E6a13C07",
      label: "BNB Smart Chain deposits",
      role: "deposit",
      hasKey: true,
      keySource: "seed",
      derivationPath: "m/44'/60'/0'/0/0",
      vault: null,
      enabled: true,
      createdAt: iso(45 * DAY),
    },
  ];
}

export function buildGas(walletId: string): GasStatus {
  const empty = walletId === "w_eth_spare" || walletId === "w_bsc0";
  const low = walletId === "w_bsc1" || empty;
  const solana = walletId === "w_sol1" || walletId === "w_lane_sol";
  const native = walletId === "w_bsc1" ? "4000000000000000" : empty ? "0" : solana ? "38600000000" : "1284000000000000000";
  return {
    native,
    reserve: solana ? "20000000" : "5000000000000000",
    swapFee: { economy: "310000000000000", standard: "520000000000000", fast: "900000000000000" },
    swapFeeUsd: { economy: 0.31, standard: 0.52, fast: 0.9 },
    runway: empty ? 0 : low ? 12 : solana ? 7700 : 4140,
    low,
  };
}

export const T = {
  link: "0x514910771af9ca656af840dff83e8264ecf986ca",
  uni: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
  aave: "0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9",
  pepe: "0x6982508145454ce325ddbe47a25d4ec3d2311933",
  shib: "0x95ad61b0a150d79219dcf64e1e6cc01f0b64c4ce",
  tsla: "0x8ad3c73f833d3f9a523ab01476625f269aeb7cf0",
  aapl: "0x14c3abf95cb9c93a8b82c1cdcb76d72cb87b2d4c",
  nvda: "0xa9ee28c80f960b889dfbd1902055218cba016f75",
  zkai: "0x3b7e1d5a9c2f4086be71d0a6f95c2e48a1d7b3c9",
  cake: "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82",
  xvs: "0xcf6bb5389c92bdda8a3747ddb454cb7a64626c63",
  jup: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  bonk: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  kyiv: "XsKyivstarMockMint1111111111111111111111111",
  wif: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
  usdc: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  xaut: "0x68749665ff8d2d112fa859aa293f07a622782f38",
  vx: "XsqgsbXwWogGJsNcVZ3TyVouy2MbTkfCFhCGGGcQZ2p",
  solUsdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
} as const;

export function buildBaskets(): Basket[] {
  const mk = (id: string, name: string, chain: ChainKey, sector: string, description: string, items: [string, number, ChainKey?][]): Basket => ({
    id,
    name,
    chain,
    sector,
    description,
    items: items.map(([token, weightBps, on]) => ({ token, weightBps, ...(on && { chain: on }) })),
    createdAt: iso(30 * DAY),
    updatedAt: iso(3 * DAY),
  });
  return [
    mk("b_blue", "Blue chips", "ethereum", "Blue chips", "Large, liquid tokens with deep pools.", [
      [T.link, 4000],
      [T.uni, 3000],
      [T.aave, 3000],
    ]),
    mk("b_defi", "DeFi core", "ethereum", "DeFi", "Lending and exchange governance tokens.", [
      [T.uni, 5000],
      [T.aave, 5000],
    ]),
    mk("b_memes", "Memes", "ethereum", "Memes", "High volatility. Small weights only.", [
      [T.pepe, 6000],
      [T.shib, 4000],
    ]),
    mk("b_ai", "AI starter", "ethereum", "AI", "Early AI-themed tokens. Check risk flags first.", [
      [T.link, 5000],
      [T.zkai, 5000],
    ]),
    mk("b_stocks", "Tokenized stocks", "ethereum", "Stocks", "Tesla, Apple and NVIDIA as on-chain tokens.", [
      [T.tsla, 5000],
      [T.aapl, 3000],
      [T.nvda, 2000],
    ]),
    mk("b_mix", "Stocks and blue chips", "ethereum", "Stocks", "One stock, one big tech token and LINK.", [
      [T.tsla, 3000],
      [T.aapl, 2000],
      [T.link, 5000],
    ]),
    // Home chain Ethereum; Visa is bought on Solana and CAKE on BNB Smart Chain: three lanes.
    mk("b_lanes", "Gold and Visa", "ethereum", "Stocks", "Gold on Ethereum, Visa on Solana, CAKE on BNB Smart Chain, 5% kept as cash.", [
      [T.xaut, 3500],
      [T.link, 2000],
      [T.vx, 3000, "solana"],
      [T.cake, 1000, "bsc"],
      ["cash", 500],
    ]),
    mk("b_bsc", "BNB DeFi", "bsc", "DeFi", "PancakeSwap and Venus.", [
      [T.cake, 6000],
      [T.xvs, 4000],
    ]),
    mk("b_sol", "Solana majors", "solana", "Memes", "Jupiter plus the two biggest memes.", [
      [T.jup, 5000],
      [T.bonk, 3000],
      [T.wif, 1500],
      [T.kyiv, 500],
    ]),
  ];
}

export function buildBalances(): Record<string, { asset: string; symbol: string; decimals: number; amount: string; usdValue: number | null }[]> {
  const mk = (asset: string, symbol: string, decimals: number, human: number, price: number) => ({
    asset,
    symbol,
    decimals,
    amount: (BigInt(Math.round(human * 1e6)) * 10n ** BigInt(Math.max(0, decimals - 6))).toString(),
    usdValue: Math.round(human * price * 100) / 100,
  });
  return {
    w_eth1: [
      mk(NATIVE, "ETH", 18, 1.284, 3412.5),
      mk("0x514910771af9ca656af840dff83e8264ecf986ca", "LINK", 18, 412.6, 18.74),
      mk("0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", "USDC", 6, 1850.4, 1),
    ],
    w_bsc1: [mk(NATIVE, "BNB", 18, 4.12, 618.2), mk("0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82", "CAKE", 18, 260.3, 2.64)],
    w_sol1: [
      mk(NATIVE, "SOL", 9, 38.6, 187.4),
      mk("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "JUP", 6, 3120.75, 0.84),
      // A token sent to the wallet that no source prices: the total leaves it out and says so.
      { ...mk("Unpr1cedMint1111111111111111111111111111111", "AIRDROP", 6, 50_000, 0), usdValue: null },
    ],
    w_eth2: [mk(NATIVE, "ETH", 18, 12.5, 3412.5)],
    w_eth_mix: [mk(NATIVE, "ETH", 18, 1.284, 3412.5), mk("0x514910771af9ca656af840dff83e8264ecf986ca", "LINK", 18, 18.5, 18.74)],
    // No strategy uses it, so these dollars are not invested: the Wallets page offers to sweep or attach them.
    w_eth_spare: [mk(NATIVE, "ETH", 18, 0, 3412.5), mk("0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", "USDC", 6, 240.5, 1)],
    w_bsc0: [mk(NATIVE, "BNB", 18, 0, 618.2)],
  };
}

/** The schedule's last time before now: strategies in the mock bought then, so none of them starts overdue. */
const lastRun = (schedule: Schedule, periodMs: number): string => nextRunAfter(schedule, new Date(NOW - periodMs))!.toISOString();

export const emptyState = (over: Partial<StrategyState> = {}): StrategyState => ({
  pot: [],
  potUsd: 0,
  activeBasketId: null,
  nextBasketAt: null,
  nextRunAt: null,
  nextRuns: [],
  lastBatchAt: null,
  waitingReason: null,
  stockWaits: [],
  lanes: [],
  ...over,
});

export function buildStrategies(): Strategy[] {
  const base = {
    stockRules: { tradingHours: "market_hours" as const, maxPremiumPct: 2, closedMarket: "wait" as const, maxLastClosePremiumPct: null },
    pricingPolicy: "STRICT_MARKET_HOURS" as const,
    unavailableFunds: "keep" as const,
    onClose: "ask" as const,
    rebalance: "drift" as const,
    catchUpBps: 10_000,
    maxAssetsPerBuy: 1,
    executionMode: "instant" as const,
    lanes: [],
    minBatchUsd: null,
    maxFeePct: 2,
    feePolicy: "individual" as const,
    maxLegFeePct: null,
    feeLevel: "economy" as const,
    minDepositUsd: null,
    minTradeUsd: null,
    maxTradeUsd: null,
    dailyCapUsd: null,
    slippageBps: 100,
    maxPriceImpactBps: 300,
    retryMinutes: 30,
    gasWaitHours: 0,
    depositChains: [] as ChainKey[],
    minLiquidityUsd: null,
    dex: "auto" as const,
    destination: { mode: "hold" as const },
  };
  return [
    {
      ...base,
      id: "s_week",
      name: "Weekly rotation from ETH and USDC",
      enabled: true,
      walletId: "w_eth1",
      chain: "ethereum",
      triggerAssets: ["native", T.usdc],
      percentBps: 2500,
      allocation: {
        mode: "rotation",
        period: "week",
        basketIds: ["b_blue", "b_memes", "b_defi"],
        anchor: new Date(NOW - 17 * DAY).toISOString().slice(0, 10) + "T00:00:00.000Z",
      },
      schedule: { mode: "interval", every: "week", atUtc: "12:00", weekday: 1 },
      minBatchUsd: 10,
      minLiquidityUsd: 1_000_000,
      dailyCapUsd: 200,
      dex: "uniswap-v3",
      createdAt: iso(30 * DAY),
      updatedAt: iso(2 * DAY),
      state: emptyState({
        pot: [{ asset: NATIVE, symbol: "ETH", decimals: 18, amount: "2168000000000000", usdValue: 7.4 }],
        potUsd: 7.4,
        lastBatchAt: lastRun({ mode: "interval", every: "week", atUtc: "12:00", weekday: 1 }, 7 * DAY),
        waitingReason: "fee $0.31 is 4.2% of the $7.40 pot (limit 2%)",
      }),
    },
    {
      ...base,
      id: "s_mix",
      name: "Daily stocks and blue chips",
      enabled: true,
      walletId: "w_eth_mix",
      chain: "ethereum",
      triggerAssets: defaultTriggerAssets("ethereum"),
      percentBps: 1500,
      allocation: { mode: "basket", basketId: "b_mix" },
      schedule: { mode: "interval", every: "day", atUtc: "14:35", weekday: 1 },
      maxAssetsPerBuy: 2,
      // Catches up gently after NVDA left its basket.
      catchUpBps: 3_000,
      // Buys stocks the moment money arrives, at any hour (the default policy of a new strategy).
      stockRules: { tradingHours: "any" as const, maxPremiumPct: 2, closedMarket: "wait" as const, maxLastClosePremiumPct: null },
      pricingPolicy: "ANY_TIME_DEX" as const,
      unavailableFunds: "keep" as const,
      createdAt: iso(9 * DAY),
      updatedAt: iso(1 * DAY),
      state: emptyState({
        pot: [{ asset: NATIVE, symbol: "ETH", decimals: 18, amount: "1400000000000000", usdValue: 4.8 }],
        potUsd: 4.8,
        lastBatchAt: lastRun({ mode: "interval", every: "day", atUtc: "14:35", weekday: 1 }, DAY),
      }),
    },
    {
      ...base,
      id: "s_daily",
      name: "Daily BNB DeFi",
      enabled: true,
      walletId: "w_bsc1",
      chain: "bsc",
      triggerAssets: ["native"],
      percentBps: 3000,
      allocation: { mode: "basket", basketId: "b_bsc" },
      schedule: { mode: "interval", every: "day", atUtc: "12:00", weekday: 1 },
      maxAssetsPerBuy: 2,
      rebalance: "weights",
      catchUpBps: 0,
      slippageBps: 150,
      createdAt: iso(20 * DAY),
      updatedAt: iso(5 * DAY),
      state: emptyState({
        pot: [{ asset: NATIVE, symbol: "BNB", decimals: 18, amount: "3400000000000000", usdValue: 2.1 }],
        potUsd: 2.1,
        lastBatchAt: lastRun({ mode: "interval", every: "day", atUtc: "12:00", weekday: 1 }, DAY),
      }),
    },
    {
      ...base,
      id: "s_sol",
      name: "Solana majors at $20",
      enabled: true,
      walletId: "w_sol1",
      chain: "solana",
      triggerAssets: ["*", NATIVE],
      percentBps: 5000,
      allocation: { mode: "basket", basketId: "b_sol" },
      schedule: { mode: "threshold", minBatchUsd: 20 },
      maxAssetsPerBuy: 3,
      dex: "jupiter",
      createdAt: iso(12 * DAY),
      updatedAt: iso(1 * DAY),
      state: emptyState({ pot: [{ asset: NATIVE, symbol: "SOL", decimals: 9, amount: "75800000", usdValue: 14.2 }], potUsd: 14.2, lastBatchAt: iso(3 * DAY) }),
    },
    {
      ...base,
      id: "s_lanes",
      name: "Gold and Visa across chains",
      enabled: true,
      walletId: "w_lane_eth",
      chain: "ethereum",
      triggerAssets: defaultTriggerAssets("ethereum"),
      percentBps: 1000,
      allocation: { mode: "basket", basketId: "b_lanes" },
      schedule: { mode: "threshold", minBatchUsd: 25 },
      minDepositUsd: 5,
      maxAssetsPerBuy: 4,
      // Primary first; Ethereum and BNB Smart Chain are one address.
      lanes: [
        { chain: "ethereum", walletId: "w_lane_eth", address: LANE_EVM_ADDRESS },
        { chain: "solana", walletId: "w_lane_sol", address: LANE_SOL_ADDRESS },
        { chain: "bsc", walletId: "w_lane_bsc", address: LANE_EVM_ADDRESS },
      ],
      createdAt: iso(6 * DAY),
      updatedAt: iso(1 * DAY),
      state: emptyState({
        pot: [
          { asset: T.usdc, symbol: "USDC", decimals: 6, amount: "18400000", usdValue: 18.4, chain: "ethereum" },
          { asset: T.solUsdc, symbol: "USDC", decimals: 6, amount: "6200000", usdValue: 6.2, chain: "solana" },
        ],
        potUsd: 24.6,
        lastBatchAt: iso(2 * DAY),
        waitingReason: "pot $24.60 is under the $25 batch",
        lanes: [
          // The 5% cash share of deposits that landed on Ethereum stays there.
          { chain: "ethereum", potUsd: 18.4, cashUsd: 1.2, inTransitUsd: 0, owed: [] },
          {
            chain: "solana",
            potUsd: 6.2,
            cashUsd: 0,
            // The transfer in flight ($120); the one stopped for the owner ($60) is not moving, so it is not in transit.
            inTransitUsd: 120,
            owed: [
              {
                from: { chain: "ethereum", coin: "USDC" },
                toChain: "solana",
                usd: 40,
                minTransferUsd: 50,
                reason: "Waits until $50.00: moving $40.00 costs 0.62%, the limit is 0.5%",
              },
            ],
          },
          {
            chain: "bsc",
            potUsd: 0,
            cashUsd: 0,
            inTransitUsd: 0,
            owed: [
              {
                from: { chain: "ethereum", coin: "USDC" },
                toChain: "bsc",
                usd: 13.3,
                minTransferUsd: 13.06,
                reason: "Moves when the lane's pot reaches $25.00",
              },
              {
                from: { chain: "solana", coin: "USDT" },
                toChain: "bsc",
                usd: 4.1,
                minTransferUsd: null,
                reason: "Moving it costs more than 0.5% at any size",
              },
            ],
          },
        ],
      }),
    },
    {
      ...base,
      id: "s_fwd",
      name: "Forward blue chips to cold storage",
      enabled: false,
      walletId: "w_eth1",
      chain: "ethereum",
      triggerAssets: ["*"],
      percentBps: 1000,
      allocation: { mode: "basket", basketId: "b_blue" },
      schedule: { mode: "per_deposit" },
      destination: { mode: "forward", address: "0x5aD3b8E1c72F94a06dB3e5C1f8A790d24B6c3E1f", delivery: "forward" },
      createdAt: iso(28 * DAY),
      updatedAt: iso(9 * DAY),
      state: emptyState(),
    },
    {
      ...base,
      id: "s_old",
      name: "Old ETH accumulation",
      enabled: false,
      lifecycle: "archived",
      closedAt: iso(12 * DAY),
      walletId: "w_eth1",
      chain: "ethereum",
      triggerAssets: ["*"],
      percentBps: 1000,
      allocation: { mode: "basket", basketId: "b_blue" },
      schedule: { mode: "per_deposit" },
      destination: { mode: "hold" },
      createdAt: iso(90 * DAY),
      updatedAt: iso(12 * DAY),
      state: emptyState(),
    },
  ].map((s) => ({ lifecycle: s.enabled ? "active" : "paused", closedAt: null, ...s })) as Strategy[];
}

// ---------- Activity ----------

export function buildDepositsAndExecutions(): { deposits: Deposit[]; executions: Execution[] } {
  const deposits: Deposit[] = [];
  const executions: Execution[] = [];
  const specs: { wallet: Wallet; asset: string; decimals: number; symbol: string; price: number }[] = [
    { wallet: buildWallets()[0] as Wallet, asset: NATIVE, decimals: 18, symbol: "ETH", price: 3412.5 },
    { wallet: buildWallets()[0] as Wallet, asset: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", decimals: 6, symbol: "USDC", price: 1 },
    { wallet: buildWallets()[1] as Wallet, asset: NATIVE, decimals: 18, symbol: "BNB", price: 618.2 },
    { wallet: buildWallets()[2] as Wallet, asset: NATIVE, decimals: 9, symbol: "SOL", price: 187.4 },
  ];
  const stratFor: Record<string, { id: string; target: string; bps: number; dex: string }> = {
    w_eth1: { id: "s_week", target: T.link, bps: 2500, dex: "uniswap-v3" },
    w_bsc1: { id: "s_daily", target: T.cake, bps: 3000, dex: "pancake-v3" },
    w_sol1: { id: "s_sol", target: T.jup, bps: 5000, dex: "jupiter" },
  };
  for (let i = 0; i < 34; i++) {
    const spec = specs[i % specs.length] as (typeof specs)[number];
    const usd = Math.round((40 + rand() * 1800) * 100) / 100;
    const human = usd / spec.price;
    const amount = (BigInt(Math.round(human * 1e6)) * 10n ** BigInt(spec.decimals - 6 < 0 ? 0 : spec.decimals - 6)).toString();
    const ago = Math.round((i * 7 + rand() * 6) * HOUR * 0.6);
    const dep: Deposit = {
      id: `d_${i.toString().padStart(3, "0")}`,
      chain: spec.wallet.chain,
      walletId: spec.wallet.id,
      txHash: spec.wallet.chain === "solana" ? b58(88) : `0x${hex(64)}`,
      logIndex: 0,
      asset: spec.asset,
      symbol: spec.symbol,
      decimals: spec.decimals,
      amount,
      fromAddress: spec.wallet.chain === "solana" ? b58(44) : `0x${hex(40)}`,
      blockNumber: String(21_400_000 + i * 31),
      status: i === 0 ? "pending" : "confirmed",
      usdValue: usd,
      simulated: i % 11 === 5,
      detectedAt: iso(ago),
    };
    deposits.push(dep);
    const strat = stratFor[spec.wallet.id];
    if (!strat || i === 0) continue;
    const spend = (usd * strat.bps) / 10_000;
    const status = i % 9 === 4 ? "failed" : i === 2 || i === 3 ? "held" : "confirmed";
    const kind: Execution["kind"] = i === 13 ? "gas_topup" : "auto_buy";
    const spendBase = (BigInt(Math.round((spend / spec.price) * 1e6)) * 10n ** BigInt(spec.decimals - 6 < 0 ? 0 : spec.decimals - 6)).toString();
    executions.push({
      id: `x_${i.toString().padStart(3, "0")}`,
      kind,
      mode: i % 5 === 0 ? "live" : "paper",
      status,
      chain: spec.wallet.chain,
      walletId: spec.wallet.id,
      depositId: dep.id,
      strategyId: strat.id,
      batchId: status === "confirmed" ? `batch_${(i % 12).toString().padStart(4, "0")}` : null,
      parentId: null,
      assetIn: spec.asset,
      assetOut: strat.target,
      amountIn: spendBase,
      expectedOut: "1250000000000000000",
      minOut: "1237500000000000000",
      actualOut: status === "confirmed" ? "1249120000000000000" : null,
      toAddress: null,
      dex: strat.dex,
      route: `${spec.symbol} > TOKEN`,
      priceImpactBps: Math.round(8 + rand() * 60),
      usdValue: Math.round(spend * 100) / 100,
      txHash: status === "confirmed" ? (spec.wallet.chain === "solana" ? b58(88) : `0x${hex(64)}`) : null,
      feeNative: status === "confirmed" ? "2100000000000000" : null,
      feeUsd: status === "confirmed" ? Math.round((0.8 + rand() * 5) * 100) / 100 : null,
      error:
        status === "failed"
          ? pick([
              "Price impact 4.8% exceeds the strategy limit of 3.0%.",
              "Quote expired before the transaction was mined (slippage).",
              "RPC returned: nonce too low",
            ])
          : null,
      attempts: status === "failed" ? 2 : 1,
      createdAt: dep.detectedAt,
      updatedAt: dep.detectedAt,
    });
  }
  // A few coherent, recent buys so Home reads like a live account (newest first, ahead of the generated history).
  executions.unshift(...recentBuys());
  deposits.push(...heldLaneDeposits());
  deposits.unshift(...newDeposits());
  return { deposits, executions };
}

/** Fresh deposits, one per case of what a deposit becomes (issue #60); their splits are in buildDepositSplits. Fixed: no seeded draws. */
export const NEW_DEPOSITS = {
  plain: "d_new_plain",
  lanes: "d_new_lanes",
  otherChain: "d_new_lane_sol",
  dust: "d_new_dust",
  transit: "d_lane_transit",
} as const;
const usdcOn = (chain: ChainKey) => CHAIN_STABLES[chain].find((s) => s.symbol === "USDC")?.address ?? "";
const usdtOn = (chain: ChainKey) => CHAIN_STABLES[chain].find((s) => s.symbol === "USDT")?.address ?? "";
function newDeposits(): Deposit[] {
  const dep = (id: string, walletId: string, chain: ChainKey, symbol: "USDC" | "USDT", usd: number, minAgo: number, n: number): Deposit => {
    const decimals = chain === "bsc" ? 18 : 6;
    return {
      id,
      chain,
      walletId,
      txHash:
        chain === "solana" ? `5Kd${n}vQm8sXp2RtYb7LcWnF4hJ9gZ3eA6uD1oK8iM5qT2wE7rN4yB9cV3xP6sL1fH8jG2dS5aQ7zU4${n}` : `0x${String(n).repeat(64).slice(0, 64)}`,
      logIndex: 0,
      asset: symbol === "USDC" ? usdcOn(chain) : usdtOn(chain),
      symbol,
      decimals,
      amount: (BigInt(Math.round(usd * 100)) * 10n ** BigInt(decimals - 2)).toString(),
      fromAddress: chain === "solana" ? "7vYc4Jm2QpX8sR3tWb6nLd9fK1hZ5eA2uG4oN8iM3qT" : "0x4e1b8c7a3d92f06e5b1a8c47d3e90f26a5b7c418",
      blockNumber: "21430200",
      status: "confirmed",
      usdValue: usd,
      simulated: false,
      detectedAt: iso(minAgo * MIN),
    };
  };
  return [
    dep(NEW_DEPOSITS.plain, "w_eth1", "ethereum", "USDC", 40, 2, 1),
    dep(NEW_DEPOSITS.lanes, "w_lane_eth", "ethereum", "USDC", 100, 3, 2),
    dep(NEW_DEPOSITS.otherChain, "w_lane_sol", "solana", "USDC", 50, 26 * 60, 3),
    dep(NEW_DEPOSITS.dust, "w_lane_bsc", "bsc", "USDT", 3, 27 * 60, 4),
    dep(NEW_DEPOSITS.transit, "w_lane_eth", "ethereum", "USDC", 1200, 30 * 60, 5),
  ];
}

/**
 * What the server answers for each new deposit (GET /deposits/:id/split), worked out the way it splits (planDeposit): the strategy's
 * percent of the deposit, then the basket's chains (Ethereum 55%, Solana 30%, BNB Smart Chain 10%) and its 5% cash, which stays where
 * the money landed.
 */
export function buildDepositSplits(): Record<string, DepositSplit> {
  const LANES = "Gold and Visa across chains";
  const potReason = "pot $24.60 is under the $25 batch";
  const part = (
    chain: ChainKey,
    usd: number,
    status: DepositSplit["strategies"][number]["parts"][number]["status"],
    reason: string | null = null,
    nextAt: string | null = null,
  ) => ({
    chain,
    amount: String(Math.round(usd * 1e6)),
    usd,
    status,
    reason,
    nextAt,
  });
  const lanes = (usd: number, parts: ReturnType<typeof part>[]) => ({
    strategyId: "s_lanes",
    name: LANES,
    state: "credited" as const,
    usd,
    parts,
    pickup: false,
    minDepositUsd: 5,
  });
  const toSolana = "Waits until $50.00: moving $40.00 costs 0.62%, the limit is 0.5%";
  const toBsc = "Moves when the lane's pot reaches $25.00";
  return {
    [NEW_DEPOSITS.plain]: {
      depositId: NEW_DEPOSITS.plain,
      strategies: [
        {
          strategyId: "s_week",
          name: "Weekly rotation from ETH and USDC",
          state: "credited",
          usd: 10,
          parts: [part("ethereum", 10, "scheduled", null, iso(-3 * DAY))],
          pickup: false,
          minDepositUsd: null,
        },
        { strategyId: "s_fwd", name: "Forward blue chips to cold storage", state: "paused", usd: 4, parts: [], pickup: true, minDepositUsd: null },
      ],
    },
    [NEW_DEPOSITS.lanes]: {
      depositId: NEW_DEPOSITS.lanes,
      strategies: [
        lanes(10, [
          part("ethereum", 5.5, "scheduled", potReason),
          part("ethereum", 0.5, "cash"),
          part("solana", 3, "held", toSolana),
          part("bsc", 1, "held", toBsc),
        ]),
      ],
    },
    [NEW_DEPOSITS.otherChain]: {
      depositId: NEW_DEPOSITS.otherChain,
      strategies: [
        lanes(5, [
          part("solana", 1.5, "scheduled", "Solana: pot $6.20 is under the $25 batch"),
          part("solana", 0.25, "cash"),
          part("ethereum", 2.75, "held", "Waits until $13.06: moving $2.75 costs 0.9%, the limit is 0.5%"),
          part("bsc", 0.5, "held", toBsc),
        ]),
      ],
    },
    [NEW_DEPOSITS.dust]: {
      depositId: NEW_DEPOSITS.dust,
      strategies: [lanes(0.3, [part("bsc", 0.04, "ignored"), part("ethereum", 0.17, "ignored"), part("solana", 0.09, "ignored")])],
    },
    [NEW_DEPOSITS.transit]: {
      depositId: NEW_DEPOSITS.transit,
      strategies: [
        lanes(120, [
          part("ethereum", 60, "bought"),
          part("ethereum", 6, "returned"),
          part("ethereum", 6, "cash"),
          part("solana", 36, "in_transit"),
          part("bsc", 12, "arrived"),
        ]),
      ],
    },
  };
}

/** What the strategy with lanes' own wallets have seen of the stopped transfer's money: pending deposits, no hash is generated. */
export const LANE_STUCK_PAID_TX = "0x7a1f3c9e5d2b84a60c9e1f73b5d8a24c6e0f19b37d5a8c42e1b60f93a7d4c825";
export const LANE_STUCK_REFUND_TX = "0x2d9b6e4a1c7f830e5b2a96d4c1f78e03a5b9d27c6e48f1a03b7d5c92e6a4180f";
function heldLaneDeposits(): Deposit[] {
  const held = (id: string, walletId: string, chain: ChainKey, asset: string, amount: string, txHash: string, minAgo: number): Deposit => ({
    id,
    chain,
    walletId,
    txHash,
    logIndex: 0,
    asset,
    symbol: "USDC",
    decimals: 6,
    amount,
    fromAddress: "0x4e1b8c7a3d92f06e5b1a8c47d3e90f26a5b7c418",
    blockNumber: "21430110",
    status: "pending",
    usdValue: Number(amount) / 1e6,
    simulated: false,
    detectedAt: iso(minAgo * MIN),
  });
  return [
    // The fill Relay paid after all, to the destination wallet; and a refund of the same transfer, to the source wallet.
    held("d_held_fill", "w_lane_sol", "solana", T.solUsdc, "59840000", LANE_STUCK_PAID_TX, 18),
    held("d_held_refund", "w_lane_eth", "ethereum", T.usdc, "60000000", LANE_STUCK_REFUND_TX, 9),
  ];
}

/**
 * Lane transfers of the strategy with lanes, and one manual bridge: one in flight, one delivered on paper, one that stopped for the owner,
 * and a finished live one. Fixed hashes: nothing here draws from the seeded generator, so the other seed data does not move.
 */
export function buildBridgeOps(opts: { proposal?: boolean } = {}): BridgeOp[] {
  const op = (
    id: string,
    p: Pick<BridgeOp, "state" | "sourceChain" | "destChain" | "sourceWalletId" | "destWalletId" | "sourceAsset" | "destAsset" | "amount" | "createdAt"> &
      Partial<BridgeOp>,
  ): BridgeOp => {
    const lane = p.kind !== "manual";
    return {
      id,
      adapter: lane ? "relay" : "cctp-v2",
      kind: "lane",
      strategyId: lane ? "s_lanes" : null,
      mode: "live",
      recipient: p.destChain === "solana" ? LANE_SOL_ADDRESS : LANE_EVM_ADDRESS,
      plan: {
        adapter: lane ? "relay" : "cctp-v2",
        speed: "standard",
        minFinalityThreshold: 2000,
        maxFee: "0",
        minReceive: p.amount,
        buy: null,
        maxWaitSec: 21_600,
        ...(lane && {
          lane: {
            provider: "relay",
            strategyId: "s_lanes",
            policyHash: "9f2c41e87ab3d05c",
            quote: { requestId: `req_${id}`, outAmount: p.amount, minOut: p.amount, expiresAt: Math.floor(NOW / 1000) + 600, quotedAt: NOW, raw: null },
          },
        }),
      },
      planHash: `plan_${id}_0f3a9c71d2e84b65`,
      receivedAmount: null,
      sourceTxs: [],
      destTxs: [],
      sourceTxHash: p.sourceTxs?.[0]?.hash ?? null,
      messageHash: null,
      nonce: null,
      destTxHash: null,
      buyExecutionId: null,
      deadlineAt: null,
      note: null,
      error: null,
      resumeState: null,
      createdBy: lane ? "policy" : OWNER_ADDRESS,
      approvedBy: lane ? "policy" : OWNER_ADDRESS,
      updatedAt: p.createdAt,
      ...p,
    };
  };
  const proposal = (): BridgeOp =>
    op("br_proposal", {
      state: "PLANNED",
      sourceChain: "ethereum",
      destChain: "bsc",
      sourceWalletId: "w_lane_eth",
      destWalletId: "w_lane_bsc",
      sourceAsset: "0xdac17f958d2ee523a2206206994597c13d831ec7",
      destAsset: "0x55d398326f99059ff775485246999027b3197955",
      amount: "40000000",
      createdAt: iso(2 * MIN),
      approvedBy: null,
      usualSec: 95,
      note: "Waits for the owner's approval",
      plan: {
        adapter: "relay",
        speed: "standard",
        minFinalityThreshold: 0,
        maxFee: "180000",
        minReceive: "39820000000000000000",
        buy: null,
        maxWaitSec: 3_600,
        lane: {
          provider: "relay",
          strategyId: "s_lanes",
          policyHash: "9f2c41e87ab3d05c",
          lanesHash: "4be0c2a1d97f3e58",
          quote: {
            requestId: "req_br_proposal",
            outAmount: "39940000000000000000",
            minOut: "39820000000000000000",
            expiresAt: Math.floor(NOW / 1000) + 1_800,
            quotedAt: NOW - 2 * MIN,
            raw: null,
          },
        },
      },
    });
  const tx = (n: number, chain: ChainKey, label: string): BridgeOp["sourceTxs"][number] => ({
    label,
    hash: fakeHash(n, chain === "solana"),
    state: "confirmed",
  });
  return [
    op("br_flight", {
      state: "BRIDGE_PENDING",
      sourceChain: "ethereum",
      destChain: "solana",
      sourceWalletId: "w_lane_eth",
      destWalletId: "w_lane_sol",
      sourceAsset: T.usdc,
      destAsset: T.solUsdc,
      amount: "120000000",
      createdAt: iso(12 * MIN),
      sourceTxs: [tx(41, "ethereum", "deposit")],
      usualSec: 600,
      note: "Waiting for Relay to fill the order",
    }),
    // Paper: nothing was signed or sent; the arrival was credited at once.
    op("br_paper", {
      state: "DELIVERED",
      mode: "paper",
      sourceChain: "ethereum",
      destChain: "bsc",
      sourceWalletId: "w_lane_eth",
      destWalletId: "w_lane_bsc",
      sourceAsset: "0xdac17f958d2ee523a2206206994597c13d831ec7",
      destAsset: "0x55d398326f99059ff775485246999027b3197955",
      amount: "13300000",
      receivedAmount: "13300000000000000000",
      createdAt: iso(26 * HOUR),
    }),
    op("br_stuck", {
      state: "RECOVERY_REQUIRED",
      sourceChain: "ethereum",
      destChain: "solana",
      sourceWalletId: "w_lane_eth",
      destWalletId: "w_lane_sol",
      sourceAsset: T.usdc,
      destAsset: T.solUsdc,
      amount: "60000000",
      createdAt: iso(3 * HOUR),
      sourceTxs: [tx(42, "ethereum", "deposit")],
      resumeState: "BRIDGE_PENDING",
      error: "Relay reported the order failed and no refund was found by the deadline",
      dvfCode: "DVF-BRG-005",
    }),
    op("br_done", {
      state: "DELIVERED",
      sourceChain: "ethereum",
      destChain: "bsc",
      sourceWalletId: "w_lane_eth",
      destWalletId: "w_lane_bsc",
      sourceAsset: "0xdac17f958d2ee523a2206206994597c13d831ec7",
      destAsset: "0x55d398326f99059ff775485246999027b3197955",
      amount: "45000000",
      receivedAmount: "44910000000000000000",
      createdAt: iso(2 * DAY + 3 * HOUR),
      sourceTxs: [tx(43, "ethereum", "deposit")],
      destTxs: [tx(44, "bsc", "fill")],
    }),
    // ?mock=proposal: the strategy's first live move after the policy changed, waiting for the owner's approval (ADR 0005).
    ...(opts.proposal ? [proposal()] : []),
    // The owner's own bridge, for contrast with the engine's.
    op("br_manual", {
      kind: "manual",
      state: "DELIVERED",
      sourceChain: "ethereum",
      destChain: "solana",
      sourceWalletId: "w_eth1",
      destWalletId: "w_sol1",
      sourceAsset: T.usdc,
      destAsset: T.solUsdc,
      amount: "250000000",
      receivedAmount: "249870000",
      createdAt: iso(5 * DAY),
      sourceTxs: [tx(45, "ethereum", "burn")],
      destTxs: [tx(46, "solana", "mint")],
    }),
  ];
}

const fakeHash = (n: number, solana = false) =>
  solana
    ? `${"5Kq9xZ".repeat(15)}${n.toString().padStart(4, "0")}`.slice(0, 88)
    : `0x${n.toString(16).padStart(2, "0")}${"c0ffee11".repeat(7)}${"ab".repeat(3)}`;
const baseUnits = (human: number, decimals: number) => (BigInt(Math.round(human * 1e6)) * 10n ** BigInt(Math.max(0, decimals - 6))).toString();

function recentBuys(): Execution[] {
  type Spec = {
    wallet: string;
    chain: ChainKey;
    strategy: string;
    dex: string;
    inAsset: string;
    inSymbol: string;
    inDecimals: number;
    inPrice: number;
    out: string;
    outSymbol: string;
    outDecimals: number;
    outPrice: number;
    usd: number;
    minsAgo: number;
    status?: Execution["status"];
    mode?: Execution["mode"];
  };
  const specs: Spec[] = [
    {
      wallet: "w_eth1",
      chain: "ethereum",
      strategy: "s_mix",
      dex: "uniswap-v3",
      inAsset: NATIVE,
      inSymbol: "ETH",
      inDecimals: 18,
      inPrice: 3412.5,
      out: T.tsla,
      outSymbol: "TSLAx",
      outDecimals: 18,
      outPrice: 342.8,
      usd: 14.12,
      minsAgo: 9,
      status: "submitted",
    },
    {
      wallet: "w_eth1",
      chain: "ethereum",
      strategy: "s_week",
      dex: "uniswap-v3",
      inAsset: NATIVE,
      inSymbol: "ETH",
      inDecimals: 18,
      inPrice: 3412.5,
      out: T.link,
      outSymbol: "LINK",
      outDecimals: 18,
      outPrice: 18.74,
      usd: 277.74,
      minsAgo: 38,
    },
    {
      wallet: "w_eth1",
      chain: "ethereum",
      strategy: "s_week",
      dex: "uniswap-v3",
      inAsset: T.usdc,
      inSymbol: "USDC",
      inDecimals: 6,
      inPrice: 1,
      out: T.uni,
      outSymbol: "UNI",
      outDecimals: 18,
      outPrice: 9.12,
      usd: 195.17,
      minsAgo: 125,
    },
    {
      wallet: "w_bsc1",
      chain: "bsc",
      strategy: "s_daily",
      dex: "pancake-v3",
      inAsset: NATIVE,
      inSymbol: "BNB",
      inDecimals: 18,
      inPrice: 618.2,
      out: T.cake,
      outSymbol: "CAKE",
      outDecimals: 18,
      outPrice: 2.64,
      usd: 168.7,
      minsAgo: 300,
    },
    {
      wallet: "w_sol1",
      chain: "solana",
      strategy: "s_sol",
      dex: "jupiter",
      inAsset: NATIVE,
      inSymbol: "SOL",
      inDecimals: 9,
      inPrice: 187.4,
      out: T.jup,
      outSymbol: "JUP",
      outDecimals: 6,
      outPrice: 0.84,
      usd: 346.5,
      minsAgo: 540,
    },
    {
      wallet: "w_eth1",
      chain: "ethereum",
      strategy: "s_mix",
      dex: "uniswap-v3",
      inAsset: NATIVE,
      inSymbol: "ETH",
      inDecimals: 18,
      inPrice: 3412.5,
      out: T.aapl,
      outSymbol: "AAPLon",
      outDecimals: 18,
      outPrice: 231.4,
      usd: 87.93,
      minsAgo: 1200,
    },
    {
      wallet: "w_eth1",
      chain: "ethereum",
      strategy: "s_week",
      dex: "uniswap-v3",
      inAsset: T.usdc,
      inSymbol: "USDC",
      inDecimals: 6,
      inPrice: 1,
      out: T.aave,
      outSymbol: "AAVE",
      outDecimals: 18,
      outPrice: 286.4,
      usd: 148.93,
      minsAgo: 1700,
    },
  ];
  return specs.map((x, i) => {
    const status = x.status ?? "confirmed";
    const out = baseUnits(x.usd / x.outPrice, x.outDecimals);
    const at = iso(x.minsAgo * MIN);
    return {
      id: `x_recent_${i}`,
      kind: "auto_buy",
      mode: x.mode ?? "paper",
      status,
      chain: x.chain,
      walletId: x.wallet,
      depositId: null,
      strategyId: x.strategy,
      batchId: `batch_recent_${i}`,
      parentId: null,
      assetIn: x.inAsset,
      assetOut: x.out,
      amountIn: baseUnits(x.usd / x.inPrice, x.inDecimals),
      expectedOut: out,
      minOut: baseUnits((x.usd / x.outPrice) * 0.99, x.outDecimals),
      actualOut: status === "confirmed" ? out : null,
      toAddress: null,
      dex: x.dex,
      route: `${x.inSymbol} > ${x.outSymbol}`,
      priceImpactBps: 12 + i * 4,
      usdValue: x.usd,
      txHash: fakeHash(i + 1, x.chain === "solana"),
      feeNative: status === "confirmed" ? "1800000000000000" : null,
      feeUsd: status === "confirmed" ? 0.42 + i * 0.07 : null,
      error: null,
      attempts: 1,
      createdAt: at,
      updatedAt: at,
    } satisfies Execution;
  });
}

// ---------- Events, keys, chains, settings, analytics ----------

/** The category comes from the server's own rule (type and level), so the log's category filter works on the mock as on the server. */
export function buildEvents(): EventEntry[] {
  const kinds: [EventEntry["level"], string, string, Record<string, unknown>?][] = [
    ["info", "scanner", "BNB Smart Chain: catching up, 120 blocks behind"],
    ["info", "scheduler.dust", "Weekly blue chips: deposit of $0.42 ignored (below $1)"],
    ["info", "baskets", "Basket 'Blue chips' created (3 tokens)"],
    ["warn", "tokens.market", "Market data failed for LINK: fetch failed"],
    ["error", "execution.failed", "Price impact 4.8% exceeds the strategy limit of 3.0%"],
    ["debug", "tokens.sync", "Token lists for Ethereum: 214 tokens"],
    ["info", "tokens.ranks", "Market-cap ranks: 980 tokens ranked, 12 added from on-chain data"],
    ["info", "tokens", "Imported ZKAI on Ethereum (risk: high)"],
    ["info", "auth", "Signed in: 0x71c7…976f"],
    ["warn", "telegram", "Polling failed: fetch failed"],
    // An RPC endpoint with a key in its path, as providers hand them out: the details show its host only.
    [
      "warn",
      "monitor.rpc",
      "BNB Smart Chain RPC error: The request took too long to respond.",
      { chain: "bsc", url: "https://bsc-mainnet.rpc-provider.example/v3/2f4c9e8a7b6d5c4e3f2a1b0c9d8e7f6a", apiKey: "mock-key-0f1e2d3c" },
    ],
  ];
  return Array.from({ length: 140 }, (_, i) => {
    const [level, type, message, extra] = kinds[(i * 5) % kinds.length] as (typeof kinds)[number];
    const generic = i % 3 === 0 ? { chain: pick(["ethereum", "bsc", "solana"] as const), latencyMs: Math.round(80 + rand() * 900), attempt: 1 } : null;
    return {
      id: 1000 - i,
      ts: iso(i * 9 * MIN + Math.round(rand() * 5 * MIN)),
      level,
      type,
      message,
      data: extra ?? generic,
      category: eventCategory(type, level),
      ...(type === "telegram" && i < 20 && { count: 6, lastTs: iso(i * 9 * MIN) }),
    };
  });
}

export function buildApiKeys(): ApiKey[] {
  return [
    {
      id: "k_1",
      name: "Claude desktop (MCP)",
      scope: "read",
      createdAt: iso(14 * DAY),
      lastUsedAt: iso(3 * HOUR),
      bounds: NO_KEY_BOUNDS,
      remote: false,
      agentSeenAt: null,
    },
    { id: "k_2", name: "Ops script", scope: "control", createdAt: iso(40 * DAY), lastUsedAt: null, bounds: NO_KEY_BOUNDS, remote: false, agentSeenAt: null },
    // Made for an app on the internet: such a key has an end and limits of its own.
    {
      id: "k_3",
      name: "Hosted agent",
      scope: "admin",
      createdAt: iso(2 * DAY),
      lastUsedAt: iso(26 * HOUR),
      bounds: { strategies: null, dailyBuyUsd: 50, dailySendUsd: null, expiresAt: iso(-28 * DAY) },
      remote: true,
      agentSeenAt: null,
    },
  ];
}

/** `allUp`: every node answers (`?mock=nodes-ok`), for the screens that show nothing needing attention. */
export function buildChains(allUp = false): ChainStatus[] {
  const mk = (
    key: ChainKey,
    healthy: boolean,
    head: string,
    host: string | null,
    lastError: string | null,
    enabled = true,
    vaultAvailable = false,
  ): ChainStatus => ({
    key,
    kind: CHAINS[key].kind,
    name: CHAINS[key].name,
    nativeSymbol: CHAINS[key].nativeSymbol,
    nativeDecimals: CHAINS[key].nativeDecimals,
    testnet: CHAINS[key].testnet,
    enabled,
    rpcHost: host,
    healthy,
    head: enabled ? head : null,
    lastError,
    lastCheckedAt: enabled ? iso(12_000) : null,
    dexes: CHAINS[key].dexes,
    vaultAvailable,
  });
  return [
    mk("ethereum", true, "21402118", "eth-mainnet.g.alchemy.com", null),
    mk("bsc", allUp, "44190872", "bsc-dataseed.bnbchain.org", allUp ? null : "HTTP 429: rate limited. Retrying with backoff (attempt 3).", true, true),
    mk("solana", true, "312448901", "mainnet.helius-rpc.com", null),
    mk("sepolia", true, "7340112", "rpc.sepolia.org", null, false),
  ];
}

export function buildSettings(): Settings {
  return {
    tradingMode: "paper",
    liveAllowedByEnv: true,
    killSwitch: false,
    gasReserve: { ethereum: CHAINS.ethereum.defaultGasReserve, bsc: CHAINS.bsc.defaultGasReserve, solana: CHAINS.solana.defaultGasReserve },
    // Like the server (db/store.ts defaultSettings): a number for every chain, its default unless the owner changed it.
    confirmations: Object.fromEntries(Object.values(CHAINS).map((c) => [c.key, c.defaultConfirmations])),
    marketData: { dexscreener: true, tokenLists: true },
    maxDepositAgeSec: 900,
    globalMaxTradeUsd: 5000,
    globalDailyCapUsd: null,
    defaultPricingPolicy: "ANY_TIME_DEX",
    gasTopUp: { enabled: true, refillMultiple: 3 },
    crossChain: { enabled: true, maxBridgeFeePct: 0.5, minGainPct: 1, autoLanes: true, maxInTransitUsd: 500, dailyTransferUsd: 1_000 },
    keySends: { dailyUsd: 500 },
    keyBuys: { dailyUsd: 500 },
    reclaimRent: { enabled: false },
    history: { onRemove: "keep" },
    venues: {
      jupiterOrder: { enabled: false, minAdvantageBps: 50 },
      uniswapApi: { enabled: false, minAdvantageBps: 50 },
      kyberswap: { enabled: false, minAdvantageBps: 50 },
    },
    sources: defaultSources(),
  };
}

export function buildAnalytics(range: Analytics["range"], strategies: Strategy[], baskets: Basket[], tokens: readonly Token[]): Analytics {
  const days = range === "7d" ? 7 : range === "30d" ? 30 : range === "90d" ? 90 : 120;
  const r = rng(days);
  const daily = Array.from({ length: days }, (_, i) => {
    const d = new Date(NOW - (days - 1 - i) * DAY);
    const buys = Math.round(r() * 3);
    const volume = buys === 0 ? 0 : Math.round((8 + r() * 60) * 100) / 100;
    return {
      day: d.toISOString().slice(0, 10),
      buys,
      volumeUsd: volume,
      feesUsd: Math.round(buys * (0.25 + r() * 0.5) * 100) / 100,
      failed: r() > 0.93 ? 1 : 0,
    };
  });
  const invested = daily.reduce((s, d) => s + d.volumeUsd, 0);
  const rows = strategies.slice(0, 3).map((s, i) => {
    const inv = Math.round((invested / 3) * (1 - i * 0.2) * 100) / 100;
    const pnlPct = [8.4, -3.8, 5.1][i] ?? 0;
    const value = Math.round(inv * (1 + pnlPct / 100) * 100) / 100;
    const basketId = s.allocation.mode === "basket" ? s.allocation.basketId : s.allocation.basketIds[0];
    const basket = baskets.find((b) => b.id === basketId);
    const drift =
      [
        [-6, 3, 3],
        [4, -4],
        [2, -1, -1],
      ][i] ?? [];
    const holdings = (basket?.items ?? []).map((it, k) => {
      const actual = Math.max(100, it.weightBps + (drift[k] ?? 0) * 100);
      const meta = tokens.find((c) => c.address.toLowerCase() === it.token.toLowerCase());
      const decimals = meta?.decimals ?? 18;
      const investedUsd = Math.round(((inv * actual) / 10_000) * 100) / 100;
      return {
        token: it.token,
        symbol: meta?.symbol ?? null,
        decimals,
        acquired: (BigInt(Math.round((investedUsd / (meta?.market?.priceUsd ?? 1)) * 1e6)) * 10n ** BigInt(Math.max(0, decimals - 6))).toString(),
        investedUsd,
        valueUsd: Math.round(investedUsd * (1 + pnlPct / 100) * 100) / 100,
        weightBps: actual,
        targetWeightBps: it.weightBps,
        inBasket: true,
      };
    });
    // The stocks strategy once held NVDA: taken out of the basket, still held, so it keeps a row with a 0% target.
    if (s.id === "s_mix") {
      const nvda = CURATED.find((c) => c.address.toLowerCase() === T.nvda);
      const investedUsd = Math.round(inv * 0.07 * 100) / 100;
      holdings.push({
        token: T.nvda,
        symbol: nvda?.symbol ?? null,
        decimals: nvda?.decimals ?? 18,
        acquired: (BigInt(Math.round((investedUsd / (nvda?.price ?? 1)) * 1e6)) * 10n ** BigInt(Math.max(0, (nvda?.decimals ?? 18) - 6))).toString(),
        investedUsd,
        valueUsd: Math.round(investedUsd * (1 + pnlPct / 100) * 100) / 100,
        weightBps: 700,
        targetWeightBps: 0,
        inBasket: false,
      });
    }
    return {
      strategyId: s.id,
      name: s.name,
      chain: s.chain,
      buys: 18 - i * 5,
      investedUsd: inv,
      currentValueUsd: value,
      pnlUsd: Math.round((value - inv) * 100) / 100,
      pnlPct,
      feesUsd: Math.round(inv * 0.012 * 100) / 100,
      holdings,
    };
  });
  const totalValue = rows.reduce((s, x) => s + (x.currentValueUsd ?? 0), 0);
  const invTotal = rows.reduce((s, x) => s + x.investedUsd, 0);
  return {
    range,
    includePaper: true,
    daily,
    strategies: rows,
    totals: {
      investedUsd: invTotal,
      currentValueUsd: totalValue,
      pnlUsd: Math.round((totalValue - invTotal) * 100) / 100,
      feesUsd: Math.round(daily.reduce((s, d) => s + d.feesUsd, 0) * 100) / 100,
      successRate: 0.94,
    },
  };
}

/** Edits of the "Stocks and blue chips" basket, newest first: NVDA came in and went out again, weights moved. */
export function buildBasketChanges(): BasketChange[] {
  const line = (token: string, weightBps: number) => ({ token, weightBps });
  const base = { basketId: "b_mix", basketName: "Stocks and blue chips" };
  return [
    {
      ...base,
      id: 4,
      at: iso(5 * DAY),
      before: [line(T.tsla, 4000), line(T.aapl, 2000), line(T.nvda, 1000), line(T.link, 3000)],
      after: [line(T.tsla, 3000), line(T.aapl, 2000), line(T.link, 5000)],
    },
    {
      ...base,
      id: 3,
      at: iso(9 * DAY),
      before: [line(T.tsla, 5000), line(T.aapl, 3000), line(T.link, 2000)],
      after: [line(T.tsla, 4000), line(T.aapl, 2000), line(T.nvda, 1000), line(T.link, 3000)],
    },
    {
      ...base,
      id: 2,
      at: iso(12 * DAY),
      before: [line(T.tsla, 5000), line(T.aapl, 5000)],
      after: [line(T.tsla, 5000), line(T.aapl, 3000), line(T.link, 2000)],
    },
    { ...base, id: 1, at: iso(14 * DAY), before: [line(T.tsla, 10_000)], after: [line(T.tsla, 5000), line(T.aapl, 5000)] },
  ];
}

export function buildAddressBook(): AddressBookEntry[] {
  return [
    {
      id: "a_cold",
      chain: "ethereum",
      address: "0x5ad3b8e1c72f94a06db3e5c1f8a790d24b6c3e1f",
      label: "Cold storage (Ledger)",
      createdAt: iso(50 * DAY),
      icon: { kind: "glyph", glyph: "snowflake", tone: "teal" },
    },
    { id: "a_cex", chain: "ethereum", address: "0x9f2c41b07e3d5a86c1b0e7f4a2d89c3365e0b1a7", label: "Exchange deposit", createdAt: iso(20 * DAY) },
    { id: "a_bsc", chain: "bsc", address: "0x71c0e5b8d3a24f9617c8a0e2b5d4f3917a6c8e20", label: "BNB hardware wallet", createdAt: iso(15 * DAY) },
    { id: "a_sol", chain: "solana", address: "4Nd1mYQq7qkL3vTn8WcJ6pXeA2sRzHuB9fKtGoDyVa5E", label: "Phantom (Solana)", createdAt: iso(12 * DAY) },
  ];
}

export function buildTelegram(status: TelegramStatus["status"]): TelegramStatus {
  const on = status !== "off";
  return {
    configured: on,
    botUsername: on ? "diversify_demo_bot" : null,
    ownerUsername: on ? "satoshi_owner" : null,
    status,
    boundUserId: status === "active" || status === "error" ? "100200300" : null,
    boundUsername: status === "active" || status === "error" ? "satoshi_owner" : null,
    bindExpiresAt: null,
    lastError: status === "error" ? "Telegram answered: 401 Unauthorized (bot token revoked)." : null,
    avatar: status === "off" ? null : "calm",
    avatarBackground: "dark",
    notifications: { deposits: true, batches: true, confirmations: false, failures: true, lowGas: true, dailySummary: true, dailySummaryAtUtc: "08:00" },
  };
}

/** A comparison as the engine answers it: local first; the bridge is priced but is a plan until the owner turns it on. */
export function buildCrossChainPreview(req: CrossChainPreviewRequest, settings: Settings): CrossChainPreview {
  const speed = req.speed ?? "standard";
  const underlying = req.target.underlying ?? "NVDA";
  const token = (chain: ChainKey) => ({ chain, address: `${underlying.toLowerCase()}-${chain}`, symbol: `${underlying}x`, provider: "xstocks" });
  const dest: ChainKey = req.sourceChain === "solana" ? "ethereum" : "solana";
  const local = { code: "price_impact" as const, label: "Price impact and venue fees (a quoted round trip, halved)", usd: Math.round(req.amountUsd * 3) / 100 };
  const fee = { code: "swap_fee" as const, label: "Network fee of the swap", usd: 0.4 };
  const localCost = local.usd + fee.usd;
  const bridgeCost = 0.35 + 0.02 + Math.round(req.amountUsd * 0.5) / 100;
  const option = (o: Partial<RouteOption> & Pick<RouteOption, "kind" | "label">): RouteOption => ({
    feasible: true,
    executable: true,
    blockers: [],
    token: null,
    chain: null,
    costs: [],
    totalCostUsd: null,
    totalCostPct: null,
    timeSec: null,
    operations: 0,
    steps: [],
    risks: [],
    needs: [],
    ...o,
  });
  const pct = (usd: number) => Math.round((usd / req.amountUsd) * 10_000) / 100;
  const canBridge = settings.crossChain.enabled;
  return {
    generatedAt: new Date(NOW).toISOString(),
    sourceChain: req.sourceChain,
    amountUsd: req.amountUsd,
    speed,
    settings: settings.crossChain,
    target: {
      underlying,
      representations: [
        { ...token(req.sourceChain), halted: false },
        { ...token(dest), halted: false },
      ],
    },
    freeStableUsd: null,
    options: [
      option({
        kind: "local_buy",
        label: `Buy ${underlying}x on ${CHAINS[req.sourceChain].name}`,
        token: token(req.sourceChain),
        chain: req.sourceChain,
        costs: [local, fee],
        totalCostUsd: localCost,
        totalCostPct: pct(localCost),
        timeSec: { min: 15, max: 180 },
        operations: 2,
        steps: ["Approve the exact amount, then swap stablecoin"],
      }),
      option({
        kind: "bridge_then_buy",
        label: `Bridge USDC to ${CHAINS[dest].name}, then buy ${underlying}x`,
        executable: false,
        blockers: [
          ...(canBridge ? [] : ["Cross-chain execution is off (Settings > Cross-chain): this is a plan only"]),
          "Not executable yet: the Solana leg of CCTP is plan-only here",
        ],
        token: token(dest),
        chain: dest,
        costs: [
          { code: "bridge_protocol_fee", label: `Circle's ${speed} transfer fee`, usd: speed === "fast" ? 0.02 : 0 },
          { code: "bridge_source_fee", label: "Network fees on the source chain (approval and burn)", usd: 0.35 },
          { code: "price_impact", label: "Price impact and venue fees (a quoted round trip, halved)", usd: Math.round(req.amountUsd * 0.5) / 100 },
        ],
        totalCostUsd: bridgeCost,
        totalCostPct: pct(bridgeCost),
        timeSec: speed === "fast" ? { min: 80, max: 400 } : { min: 950, max: 1800 },
        operations: 5,
        steps: ["Burn USDC, wait for Circle's attestation, mint, buy"],
        risks: ["Two transactions on two chains, never atomic"],
      }),
      option({
        kind: "accumulate",
        label: "Wait: let the money accumulate",
        costs: [{ code: "idle", label: "Nothing is spent now", usd: 0 }],
        totalCostUsd: 0,
        totalCostPct: 0,
      }),
    ],
    recommended: { kind: "local_buy", reason: "Local first: the purchase on the chain the money is on" },
    notes: ["Preview only: nothing was sent, signed or approved."],
  };
}

/** The scheduled check of the books: all well, or, for a strategy, one of each thing the owner can act on. */
export function buildBooks(s: Strategy | undefined): BooksReport {
  if (!s) return { checkedAt: iso(3 * MIN), walletsCheckedAt: iso(20 * MIN), agree: true, mismatches: [], stuck: [], unbacked: [] };
  const base = {
    kind: "buy" as const,
    strategyId: s.id,
    strategyName: s.name,
    walletId: s.walletId,
    chain: "ethereum" as const,
    asset: T.usdc,
    symbol: "USDC",
    decimals: 6,
    txHash: null,
    detail: null,
  };
  return {
    checkedAt: iso(3 * MIN),
    walletsCheckedAt: iso(20 * MIN),
    agree: false,
    mismatches: [
      {
        kind: "orphaned",
        strategyId: s.id,
        strategyName: s.name,
        walletId: null,
        chain: "ethereum",
        asset: T.usdc,
        symbol: "USDC",
        decimals: 6,
        amount: "4250000",
        executionIds: ["ex_orphan"],
      },
    ],
    stuck: [
      { ...base, id: "ex_unknown", reason: "outcome_unknown", action: "return_to_pot", amount: "892000", since: iso(2 * DAY), txHash: `0x${"ab".repeat(32)}` },
      { ...base, id: "ex_gas1", reason: "needs_gas", action: "add_gas", amount: "1000000", since: iso(5 * HOUR) },
      { ...base, id: "ex_gas2", reason: "needs_gas", action: "add_gas", amount: "1500000", since: iso(2 * HOUR) },
      { ...base, id: "pot_locked", kind: "pot", reason: "vault_locked", action: "unlock_vault", amount: "25000000", since: iso(HOUR) },
      { ...base, id: "br_stuck", kind: "bridge", reason: "transfer_needs_owner", action: "open_transfer", amount: "60000000", since: iso(3 * HOUR) },
      {
        ...base,
        id: `gap:${s.walletId}:140850000:${T.usdc}`,
        kind: "scan",
        reason: "deposits_unchecked",
        action: "dismiss",
        strategyId: null,
        strategyName: null,
        amount: "25000000",
        since: iso(5 * HOUR),
        detail: "140452394-140850000",
      },
      {
        ...base,
        id: `left:${s.walletId}::${T.usdc}`,
        kind: "scan",
        reason: "deposits_left",
        action: "dismiss",
        strategyId: null,
        strategyName: null,
        amount: "1500000",
        since: iso(HOUR),
      },
    ],
    unbacked: [{ strategyId: s.id, strategyName: s.name, chain: "ethereum", asset: NATIVE, amount: "6094439000000000" }],
  };
}

/**
 * ?mock=small: the lanes strategy as the owner is likely to run it, 70% on Solana and 30% on BNB Chain with buys of a few dollars:
 * both pots under the $5 target, $3.00 owed to BNB Chain against a $5.80 smallest transfer, and no BNB for fees (buildGas).
 */
export function applySmallLanes(strategies: Strategy[], baskets: Basket[]): void {
  const s = strategies.find((x) => x.id === "s_lanes");
  const basket = baskets.find((b) => b.id === "b_lanes");
  if (!s || !basket) return;
  basket.chain = "solana";
  basket.items = [
    { token: T.vx, weightBps: 7000 },
    { token: T.cake, weightBps: 3000, chain: "bsc" },
  ];
  s.chain = "solana";
  s.walletId = "w_lane_sol";
  s.triggerAssets = defaultTriggerAssets("solana");
  s.schedule = { mode: "threshold", minBatchUsd: 5 };
  s.minDepositUsd = 2;
  s.lanes = [
    { chain: "solana", walletId: "w_lane_sol", address: LANE_SOL_ADDRESS },
    { chain: "bsc", walletId: "w_lane_bsc", address: LANE_EVM_ADDRESS },
  ];
  s.state.pot = [{ asset: T.solUsdc, symbol: "USDC", decimals: 6, amount: "3900000", usdValue: 3.9, chain: "solana" }];
  s.state.potUsd = 3.9;
  s.state.waitingReason = null;
  s.state.lanes = [
    { chain: "solana", potUsd: 3.5, cashUsd: 0, inTransitUsd: 0, owed: [], potWait: waitRecord("size", { haveUsd: 3.5, needUsd: 5 }) },
    {
      chain: "bsc",
      potUsd: 0.4,
      cashUsd: 0,
      inTransitUsd: 0,
      potWait: waitRecord("size", { haveUsd: 0.4, needUsd: 5 }),
      topUp: { chain: "bsc", address: LANE_EVM_ADDRESS, coin: "USDC", missingUsd: 4.85, depositUsd: 16.17 },
      owed: [
        {
          from: { chain: "solana", coin: "USDC" },
          toChain: "bsc",
          usd: 3,
          minTransferUsd: 5.8,
          reason: "Waits until $5.80",
          wait: waitRecord("size", { haveUsd: 3, needUsd: 5.8, costUsd: 0.03, costPct: 0.96, limitPct: 0.5 }),
        },
      ],
    },
  ];
}

/** `Deposit.summary` as the server sums it, from the deposit's own split (engine/deposit-summary.ts). */
export function depositSummaryOf(split: DepositSplit | undefined): Deposit["summary"] {
  const allocations = split?.strategies.filter((a) => a.parts.length > 0) ?? [];
  if (allocations.length === 0) return undefined;
  const parts = allocations.flatMap((a) => a.parts);
  const sum = (...statuses: string[]) => Math.round(parts.filter((p) => statuses.includes(p.status)).reduce((n, p) => n + (p.usd ?? 0), 0) * 100) / 100;
  return {
    takenUsd: Math.round(allocations.reduce((n, a) => n + (a.usd ?? 0), 0) * 100) / 100,
    boughtUsd: sum("bought"),
    buyingUsd: sum("buying"),
    waitingUsd: sum("scheduled", "returned", "held", "in_transit", "arrived", "refunded"),
    keptUsd: sum("cash"),
    needsYouUsd: sum("stopped", "unsettled"),
    untracedUsd: sum("untraced"),
  };
}

/**
 * ?mock=small,transit / ,refunded / ,stuck: the small scenario's one move of $5.80 from Solana to BNB Chain, later than its route
 * usually takes, come back, or stopped for the owner.
 */
export function smallTransfer(base: BridgeOp, how: "transit" | "refunded" | "stuck"): BridgeOp {
  const state = { transit: "BRIDGE_PENDING", refunded: "SETTLED", stuck: "RECOVERY_REQUIRED" } as const;
  return {
    ...base,
    id: `br_small_${how}`,
    mode: "live",
    state: state[how],
    sourceChain: "solana",
    destChain: "bsc",
    sourceWalletId: "w_lane_sol",
    destWalletId: "w_lane_bsc",
    sourceAsset: T.solUsdc,
    destAsset: "0x55d398326f99059ff775485246999027b3197955",
    amount: "5800000",
    receivedAmount: how === "refunded" ? "5800000" : null,
    createdAt: new Date(Date.now() - 20 * MIN).toISOString(),
    note: how === "refunded" ? "Refunded: owed to the destination lane again" : null,
    error: how === "stuck" ? "Relay reported the order failed and no refund was found by the deadline" : null,
    resumeState: how === "stuck" ? "BRIDGE_PENDING" : null,
    usualSec: 95,
  };
}
