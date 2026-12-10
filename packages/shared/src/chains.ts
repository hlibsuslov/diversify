import { z } from "zod";

export const ChainKey = z.enum([
  "ethereum",
  "bsc",
  "solana",
  "sepolia",
  "bsc-testnet",
  "solana-devnet",
  "mock",
]);
export type ChainKey = z.infer<typeof ChainKey>;

export const ChainKind = z.enum(["evm", "solana", "mock"]);
export type ChainKind = z.infer<typeof ChainKind>;

export const DexId = z.enum([
  "uniswap-v2",
  "uniswap-v3",
  "pancake-v2",
  "pancake-v3",
  "jupiter",
  "mock",
]);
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
    defaultGasReserve: "10000000", // 0.01 SOL: fees plus rent for a few new token accounts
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
