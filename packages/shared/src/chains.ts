import { z } from "zod";

export const ChainKey = z.enum(["ethereum", "bsc", "solana", "sepolia", "bsc-testnet", "solana-devnet", "mock"]);
export type ChainKey = z.infer<typeof ChainKey>;

export const ChainKind = z.enum(["evm", "solana", "mock"]);
export type ChainKind = z.infer<typeof ChainKind>;

export const DexId = z.enum(["uniswap-v2", "uniswap-v3", "pancake-v2", "pancake-v3", "jupiter", "mock"]);
export type DexId = z.infer<typeof DexId>;

/** Sentinel asset id for a chain's native coin (ETH, BNB, SOL). Token assets use their contract/mint address. */
export const NATIVE = "native";
/** Basket item meaning "keep this share in the chain's stablecoin instead of buying". */
export const CASH = "cash";

export interface ChainMeta {
  key: ChainKey;
  kind: ChainKind;
  name: string;
  evmChainId?: number;
  nativeSymbol: string;
  nativeDecimals: number;
  testnet: boolean;
  dexes: DexId[];
  explorerTx: string;
  explorerAddress: string;
  explorerToken: string;
  /** Default confirmations (blocks for EVM; Solana uses commitment levels instead). */
  defaultConfirmations: number;
  /** Default amount of native coin kept untouched for fees, in base units. */
  defaultGasReserve: string;
  /**
   * Typical time between blocks, ms, for the chains that count blocks. An estimate only: a missed slot or a slow node makes a real
   * wait longer. Absent: no estimate is shown rather than a guessed one (Solana counts commitment, the simulator nothing).
   */
  blockTimeMs?: number;
  /** How many times the fee estimate a lane transfer needs room for before it is signed (engine/lane-gas.ts). Absent: 1. */
  signingRoom?: 2;
  /** Network fees are large enough to shape the protection limits (protection.ts). Absent: false. */
  costlyGas?: true;
  /** A testnet's mainnet: its coin looks like that one's (tokens/icons.ts). */
  mainnet?: ChainKey;
  /** This chain's name at each provider. Absent: the provider is not asked for this chain. */
  slugs?: ChainSlugs;
}

export interface ChainSlugs {
  /** DEX Screener, API and site. */
  dexscreener?: string;
  /** DEX Screener, site only: a testnet the API is never asked about. */
  dexscreenerSite?: string;
  defillama?: string;
  trustwallet?: string;
  coingeckoPlatform?: string;
  coingeckoCoin?: string;
  kyber?: string;
}

export const CHAINS: Record<ChainKey, ChainMeta> = {
  ethereum: {
    key: "ethereum",
    kind: "evm",
    name: "Ethereum",
    evmChainId: 1,
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    testnet: false,
    dexes: ["uniswap-v3", "uniswap-v2"],
    explorerTx: "https://etherscan.io/tx/{}",
    explorerAddress: "https://etherscan.io/address/{}",
    explorerToken: "https://etherscan.io/token/{}",
    defaultConfirmations: 12, // ~2.4 min: a deposit is acted on only once a short reorg can no longer undo it
    defaultGasReserve: "500000000000000", // 0.0005 ETH: ~40 economy swaps at Dec-2026 gas
    blockTimeMs: 12_000, // proof of stake: one slot every 12 s (ethereum.org, "Blocks"); Sepolia runs the same consensus rules
    signingRoom: 2,
    costlyGas: true,
    slugs: {
      dexscreener: "ethereum",
      defillama: "ethereum",
      trustwallet: "ethereum",
      coingeckoPlatform: "ethereum",
      coingeckoCoin: "ethereum",
      kyber: "ethereum",
    },
  },
  bsc: {
    key: "bsc",
    kind: "evm",
    name: "BNB Smart Chain",
    evmChainId: 56,
    nativeSymbol: "BNB",
    nativeDecimals: 18,
    testnet: false,
    dexes: ["pancake-v3", "pancake-v2"],
    explorerTx: "https://bscscan.com/tx/{}",
    explorerAddress: "https://bscscan.com/address/{}",
    explorerToken: "https://bscscan.com/token/{}",
    defaultConfirmations: 15, // ~7 s at 0.45 s blocks
    defaultGasReserve: "500000000000000", // 0.0005 BNB: ~70 swaps at the 0.05 gwei minimum
    blockTimeMs: 450, // BEP-619, Fermi hard fork (BNB Chain docs, January 2026): 0.45 s blocks; forks reach the testnet first
    slugs: {
      dexscreener: "bsc",
      defillama: "bsc",
      trustwallet: "smartchain",
      coingeckoPlatform: "binance-smart-chain",
      coingeckoCoin: "binancecoin",
      kyber: "bsc",
    },
  },
  solana: {
    key: "solana",
    kind: "solana",
    name: "Solana",
    nativeSymbol: "SOL",
    nativeDecimals: 9,
    testnet: false,
    dexes: ["jupiter"],
    explorerTx: "https://solscan.io/tx/{}",
    explorerAddress: "https://solscan.io/account/{}",
    explorerToken: "https://solscan.io/token/{}",
    defaultConfirmations: 1,
    defaultGasReserve: "10000000", // 0.01 SOL: fees plus rent for 13 new token accounts (754,475 lamports each, read 2026-12-24)
    slugs: { dexscreener: "solana", defillama: "solana", trustwallet: "solana", coingeckoPlatform: "solana", coingeckoCoin: "solana" },
  },
  sepolia: {
    key: "sepolia",
    kind: "evm",
    name: "Sepolia (testnet)",
    evmChainId: 11155111,
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    testnet: true,
    dexes: ["uniswap-v3", "uniswap-v2"],
    explorerTx: "https://sepolia.etherscan.io/tx/{}",
    explorerAddress: "https://sepolia.etherscan.io/address/{}",
    explorerToken: "https://sepolia.etherscan.io/token/{}",
    defaultConfirmations: 2,
    defaultGasReserve: "5000000000000000",
    blockTimeMs: 12_000,
    mainnet: "ethereum",
    slugs: { dexscreenerSite: "sepolia" },
  },
  "bsc-testnet": {
    key: "bsc-testnet",
    kind: "evm",
    name: "BSC Testnet",
    evmChainId: 97,
    nativeSymbol: "tBNB",
    nativeDecimals: 18,
    testnet: true,
    dexes: ["pancake-v2"],
    explorerTx: "https://testnet.bscscan.com/tx/{}",
    explorerAddress: "https://testnet.bscscan.com/address/{}",
    explorerToken: "https://testnet.bscscan.com/token/{}",
    defaultConfirmations: 3,
    defaultGasReserve: "5000000000000000",
    blockTimeMs: 450,
    mainnet: "bsc",
  },
  "solana-devnet": {
    key: "solana-devnet",
    kind: "solana",
    name: "Solana Devnet",
    nativeSymbol: "SOL",
    nativeDecimals: 9,
    testnet: true,
    dexes: ["jupiter"],
    explorerTx: "https://solscan.io/tx/{}?cluster=devnet",
    explorerAddress: "https://solscan.io/account/{}?cluster=devnet",
    explorerToken: "https://solscan.io/token/{}?cluster=devnet",
    defaultConfirmations: 1,
    defaultGasReserve: "20000000",
    mainnet: "solana",
  },
  mock: {
    key: "mock",
    kind: "mock",
    name: "Simulator",
    nativeSymbol: "MOCK",
    nativeDecimals: 18,
    testnet: true,
    dexes: ["mock"],
    explorerTx: "#tx/{}",
    explorerAddress: "#address/{}",
    explorerToken: "#token/{}",
    defaultConfirmations: 1,
    defaultGasReserve: "10000000000000000",
  },
};

export interface ChainStable {
  /** Canonical asset id (see normalizeAsset): lowercase for EVM, the mint for Solana. */
  address: string;
  symbol: string;
  decimals: number;
}

/**
 * The dollar stablecoins a strategy pays with by default: the chain's USDC and USDT (the simulator's mUSD). The native
 * coin is never on this list: on a strategy's wallet it pays the network fees. Sources match the server's chain config
 * (apps/server/src/chains/evm/dexes.ts and chains/coins.ts); testnets without a verifiable stablecoin have none.
 */
export const CHAIN_STABLES: Record<ChainKey, readonly ChainStable[]> = {
  ethereum: [
    { address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", symbol: "USDC", decimals: 6 },
    { address: "0xdac17f958d2ee523a2206206994597c13d831ec7", symbol: "USDT", decimals: 6 },
  ],
  bsc: [
    { address: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", symbol: "USDC", decimals: 18 },
    { address: "0x55d398326f99059ff775485246999027b3197955", symbol: "USDT", decimals: 18 },
  ],
  solana: [
    { address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6 },
    { address: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", symbol: "USDT", decimals: 6 },
  ],
  sepolia: [{ address: "0x1c7d4b196cb0c7b01d743fbc6116a902379c7238", symbol: "USDC", decimals: 6 }],
  "bsc-testnet": [],
  "solana-devnet": [],
  mock: [{ address: "0x00000000000000000000000000000000000000a1", symbol: "mUSD", decimals: 6 }],
};

export interface WrappedNative {
  /** Canonical asset id (lowercase). */
  address: string;
  symbol: string;
}

/**
 * The token a chain's coin is wrapped as, where a basket can hold it: a basket holds tokens, never the coin itself (the coin
 * pays the network fees), so picking BNB for a basket adds WBNB. Addresses as in the server's chain config
 * (apps/server/src/chains/evm/dexes.ts). EVM only: on Solana the engine's Jupiter swaps unwrap wSOL into the wallet's SOL
 * (wrapAndUnwrapSol), so a basket could not keep wSOL apart from the coin that pays the fees.
 */
export const WRAPPED_NATIVE: Partial<Record<ChainKey, WrappedNative>> = {
  ethereum: { address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", symbol: "WETH" },
  bsc: { address: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c", symbol: "WBNB" },
  sepolia: { address: "0xfff9976782d46cc05630d1f6ebab18b2324d6b14", symbol: "WETH" },
  "bsc-testnet": { address: "0xae13d989dac2f0debff460ac112a837c89baa7cd", symbol: "WBNB" },
};

/** The chains real money is on, in CHAINS order. */
export const MAINNET_CHAINS: readonly ChainKey[] = (Object.keys(CHAINS) as ChainKey[]).filter((chain) => !CHAINS[chain].testnet);

/** "bsc-testnet" becomes "BSC_TESTNET": the suffix of DIVERSIFY_RPC_* and DIVERSIFY_VAULT_FACTORY_*. */
export function envSuffix(chain: ChainKey): string {
  return chain.toUpperCase().replaceAll("-", "_");
}

/** What a new strategy on this chain pays with: its stablecoins, or any token (never the native coin) where the chain has none. */
export function defaultTriggerAssets(chain: ChainKey): string[] {
  const stables = CHAIN_STABLES[chain];
  return stables.length > 0 ? stables.map((s) => s.address) : ["*"];
}

export interface ExplorerTemplates {
  tx: string;
  address: string;
  token: string;
}

/**
 * Explorer templates the owner chose in Settings › Data sources, per chain. Module-level so every
 * `explorerUrl()` call site (admin pages, Telegram messages) honors them without being edited.
 * The web app sets it when settings load; the server sets it at startup and when settings are saved.
 */
let explorerOverrides: Partial<Record<ChainKey, ExplorerTemplates>> = {};

export function setExplorerOverrides(map: Partial<Record<ChainKey, ExplorerTemplates>> | null | undefined): void {
  const next: Partial<Record<ChainKey, ExplorerTemplates>> = {};
  for (const [chain, t] of Object.entries(map ?? {})) {
    if (chain in CHAINS && chain !== "mock" && t) next[chain as ChainKey] = { tx: t.tx, address: t.address, token: t.token };
  }
  explorerOverrides = next;
}

export function getExplorerOverrides(): Readonly<Partial<Record<ChainKey, ExplorerTemplates>>> {
  return explorerOverrides;
}

export function explorerUrl(chain: ChainKey, type: "tx" | "address" | "token", value: string): string {
  const meta = CHAINS[chain];
  const own = explorerOverrides[chain];
  const tpl = own ? own[type] : type === "tx" ? meta.explorerTx : type === "address" ? meta.explorerAddress : meta.explorerToken;
  return tpl.replace("{}", () => value);
}

/** Canonical form of an asset id for storage and comparison (EVM addresses are case-insensitive). */
export function normalizeAsset(chain: ChainKey, asset: string): string {
  if (asset === NATIVE) return NATIVE;
  return CHAINS[chain].kind === "solana" ? asset : asset.toLowerCase();
}

/** The pinned stablecoin `asset` is on `chain`, or null. `asset` in any case; compared as normalizeAsset gives it. */
export function stableOf(chain: ChainKey, asset: string): ChainStable | null {
  const id = normalizeAsset(chain, asset);
  return CHAIN_STABLES[chain].find((s) => s.address === id) ?? null;
}
