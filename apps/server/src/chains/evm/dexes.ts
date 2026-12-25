import type { ChainKey, DexId } from "@diversify/shared";
import type { Address } from "viem";

/**
 * DEX and token addresses. THESE MOVE REAL MONEY: change nothing here without re-checking the
 * source URL next to the entry and reading the code on-chain (router.factory() / WETH(), quoter.WETH9()).
 *
 * Every entry was cross-checked on 2026-12-09 against the official page quoted beside it and by
 * read-only eth_call against the deployed contracts (factory and wrapped-native getters agree with
 * the documentation; function selectors present in the bytecode; fee tiers enabled in the factory).
 * A testnet DEX that could not be verified is omitted, not guessed.
 */

export interface TokenRef {
  address: Address;
  symbol: string;
  decimals: number;
}

export interface V2Dex {
  id: DexId;
  kind: "v2";
  router: Address;
  /** What every pool keeps of a swap, bps: 30 on Uniswap V2 (docs.uniswap.org), 25 on PancakeSwap V2 (docs.pancakeswap.finance), 2026-12-21. */
  poolFeeBps: number;
}

export interface V3Dex {
  id: DexId;
  kind: "v3";
  /** QuoterV2 (non-view; called through eth_call). */
  quoter: Address;
  factory: Address;
  router: Address;
  /**
   * swaprouter02: Uniswap SwapRouter02 (struct without deadline, deadline via multicall).
   * swaprouter: classic V3 SwapRouter / PancakeSwap SwapRouter (deadline inside the struct).
   */
  routerKind: "swaprouter02" | "swaprouter";
  /** Fee tiers enabled in the factory, in hundredths of a bip (500 = 0.05%). */
  feeTiers: readonly number[];
}

export type Dex = V2Dex | V3Dex;

/**
 * How transactions are priced. eip1559: tips from eth_feeHistory (see fees.ts). gas-price: legacy transactions
 * priced from the network's minimum accepted gas price (BSC validators do not need a base fee market).
 */
export type FeeModel = { type: "eip1559" } | { type: "gas-price"; minGasPrice: bigint };

export interface EvmChainConfig {
  evmChainId: number;
  feeModel: FeeModel;
  wrappedNative: TokenRef;
  /** Stablecoins used as intermediate hops; may be empty on testnets. */
  stables: readonly TokenRef[];
  dexes: readonly Dex[];
  /**
   * How often a sent transaction is looked at, where blocks are faster than the engine's own tick (1.5 s). BNB Chain makes a block
   * every 0.45 s (2026-12): a transaction is mined a block or two after it was sent.
   */
  pollMs?: number;
}

export type EvmChainKey = "ethereum" | "bsc" | "sepolia" | "bsc-testnet";

const UNISWAP_V3_TIERS = [100, 500, 3000, 10000] as const;
const PANCAKE_V3_TIERS = [100, 500, 2500, 10000] as const;

// Same SwapRouter, factory and QuoterV2 on BSC mainnet and BSC testnet (pancake-v3-contracts deployments).
const PANCAKE_V3_SWAP_ROUTER: Address = "0x1b81D678ffb9C0263b24A97847620C99d213eB14";
const PANCAKE_V3_FACTORY: Address = "0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865";

export const EVM_CHAIN_CONFIG: Record<EvmChainKey, EvmChainConfig> = {
  ethereum: {
    evmChainId: 1,
    feeModel: { type: "eip1559" },
    // WETH9: https://docs.uniswap.org/contracts/v3/reference/deployments/ethereum-deployments ("Wrapped Native Token Addresses")
    wrappedNative: { address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", symbol: "WETH", decimals: 18 },
    stables: [
      // USDC (Circle, Ethereum): https://developers.circle.com/stablecoins/usdc-contract-addresses
      { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", symbol: "USDC", decimals: 6 },
      // USDT (Tether, Ethereum): https://tether.to/en/supported-protocols/ (links etherscan.io/token/0xdac17f95...)
      { address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", symbol: "USDT", decimals: 6 },
    ],
    dexes: [
      {
        id: "uniswap-v3",
        kind: "v3",
        // https://docs.uniswap.org/contracts/v3/reference/deployments/ethereum-deployments (QuoterV2, SwapRouter02, UniswapV3Factory, Mainnet column)
        quoter: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
        factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
        router: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
        routerKind: "swaprouter02",
        feeTiers: UNISWAP_V3_TIERS,
      },
      {
        id: "uniswap-v2",
        kind: "v2",
        poolFeeBps: 30,
        // V2Router02, Mainnet: https://docs.uniswap.org/contracts/v2/reference/smart-contracts/v2-deployments
        router: "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D",
      },
    ],
  },

  bsc: {
    evmChainId: 56,
    pollMs: 750,
    // Minimum gas price validators accept, 0.05 gwei: DefaultConfig.GasPrice = params.GWei / 20 ("Minimum gas price for
    // mining a transaction") in https://github.com/bnb-chain/bsc/blob/master/miner/minerconfig/config.go ; matches
    // eth_gasPrice = 0x2faf080 and the p10/p50 tips of recent blocks on public BSC nodes (checked 2026-12-09).
    feeModel: { type: "gas-price", minGasPrice: 50_000_000n },
    // WBNB: https://docs.uniswap.org/contracts/v3/reference/deployments/bnb-deployments ("Wrapped Native Token Addresses")
    //       and https://tokens.pancakeswap.finance/pancakeswap-extended.json (chainId 56)
    wrappedNative: { address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", symbol: "WBNB", decimals: 18 },
    stables: [
      // Binance-Peg BSC-USD, listed as USDT: https://tokens.pancakeswap.finance/pancakeswap-extended.json (chainId 56)
      { address: "0x55d398326f99059fF775485246999027B3197955", symbol: "USDT", decimals: 18 },
      // Binance-Peg USDC: https://tokens.pancakeswap.finance/pancakeswap-extended.json (chainId 56)
      { address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", symbol: "USDC", decimals: 18 },
    ],
    dexes: [
      {
        id: "pancake-v3",
        kind: "v3",
        // https://developer.pancakeswap.finance/contracts/v3/addresses (QuoterV2, SwapRouter (v3), PancakeV3Factory; BSC column)
        // and https://github.com/pancakeswap/pancake-v3-contracts projects/v3-periphery/deployments/bscMainnet.json
        quoter: "0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997",
        factory: PANCAKE_V3_FACTORY,
        router: PANCAKE_V3_SWAP_ROUTER,
        routerKind: "swaprouter",
        feeTiers: PANCAKE_V3_TIERS,
      },
      {
        id: "pancake-v2",
        kind: "v2",
        poolFeeBps: 25,
        // PancakeRouter, BSC: https://developer.pancakeswap.finance/contracts/v2/addresses
        router: "0x10ED43C718714eb63d5aA57B78B54704E256024E",
      },
    ],
  },

  sepolia: {
    evmChainId: 11155111,
    feeModel: { type: "eip1559" },
    // WETH Sepolia: https://docs.uniswap.org/contracts/v3/reference/deployments/ethereum-deployments ("Wrapped Native Token Addresses")
    wrappedNative: { address: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14", symbol: "WETH", decimals: 18 },
    stables: [
      // USDC (Circle, "Ethereum Sepolia"): https://developers.circle.com/stablecoins/usdc-contract-addresses
      { address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", symbol: "USDC", decimals: 6 },
    ],
    dexes: [
      {
        id: "uniswap-v3",
        kind: "v3",
        // https://docs.uniswap.org/contracts/v3/reference/deployments/ethereum-deployments (QuoterV2, SwapRouter02, UniswapV3Factory, Sepolia column)
        quoter: "0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3",
        factory: "0x0227628f3F023bb0B980b67D528571c95c6DaC1c",
        router: "0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E",
        routerKind: "swaprouter02",
        feeTiers: UNISWAP_V3_TIERS,
      },
      {
        id: "uniswap-v2",
        kind: "v2",
        poolFeeBps: 30,
        // V2Router02, Sepolia: https://docs.uniswap.org/contracts/v2/reference/smart-contracts/v2-deployments
        router: "0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3",
      },
    ],
  },

  "bsc-testnet": {
    evmChainId: 97,
    pollMs: 750,
    // Empirical, not documented: public testnet nodes answer eth_gasPrice = 0.1 gwei and every non-empty recent block
    // carries tips of exactly 0.1 gwei (checked 2026-12-09), so 0.1 gwei is the lowest price that lands.
    feeModel: { type: "gas-price", minGasPrice: 100_000_000n },
    // WBNB testnet: the value router.WETH() returns on the documented testnet PancakeRouter below (read on-chain,
    // https://developer.pancakeswap.finance/contracts/v2/addresses lists the router but not the token).
    wrappedNative: { address: "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd", symbol: "WBNB", decimals: 18 },
    // No stablecoin with a verifiable official source on BSC testnet.
    stables: [],
    dexes: [
      {
        id: "pancake-v3",
        kind: "v3",
        // https://github.com/pancakeswap/pancake-v3-contracts projects/v3-periphery/deployments/bscTestnet.json
        // (SwapRouter, QuoterV2) and projects/v3-core/deployments/bscTestnet.json (PancakeV3Factory);
        // https://developer.pancakeswap.finance/contracts/v3/addresses (BSC TESTNET column).
        // Not in CHAINS.bsc-testnet.dexes (shared meta), so only used when a caller asks for it explicitly.
        quoter: "0xbC203d7f83677c7ed3F7acEc959963E7F4ECC5C2",
        factory: PANCAKE_V3_FACTORY,
        router: PANCAKE_V3_SWAP_ROUTER,
        routerKind: "swaprouter",
        feeTiers: PANCAKE_V3_TIERS,
      },
      {
        id: "pancake-v2",
        kind: "v2",
        poolFeeBps: 25,
        // PancakeRouter, BSC Testnet: https://developer.pancakeswap.finance/contracts/v2/addresses
        router: "0xD99D1c33F9fC3444f8101754aBC46c52416550D1",
      },
    ],
  },
};

export function isEvmChainKey(chain: ChainKey): chain is EvmChainKey {
  return chain in EVM_CHAIN_CONFIG;
}

export function evmChainConfig(chain: ChainKey): EvmChainConfig {
  if (!isEvmChainKey(chain)) throw new Error(`EvmDriver does not support chain "${chain}"`);
  return EVM_CHAIN_CONFIG[chain];
}
