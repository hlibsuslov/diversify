import type { ChainKey } from "@diversify/shared";
import { MOCK_TOKENS } from "./mock/driver.ts";

export const WRAPPED_NATIVE: Partial<Record<ChainKey, string>> = {
  ethereum: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
  bsc: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
  solana: "So11111111111111111111111111111111111111112",
};

export const STABLECOINS: Partial<Record<ChainKey, string[]>> = {
  ethereum: [
    "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", // USDC
    "0xdac17f958d2ee523a2206206994597c13d831ec7", // USDT
    "0x6b175474e89094c44da98b954eedeac495271d0f", // DAI
  ],
  bsc: [
    "0x55d398326f99059ff775485246999027b3197955", // USDT
    "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", // USDC
    "0xc5f0f7b66764f6ec8c8dff7ba683102295e16409", // FDUSD
  ],
  solana: [
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  ],
  mock: [MOCK_TOKENS[0]!.address],
};

export function isStable(chain: ChainKey, asset: string): boolean {
  return STABLECOINS[chain]?.includes(asset) ?? false;
}
