import { readFileSync } from "node:fs";

/**
 * Real answers of CoW Protocol's quote endpoint, recorded 2026-12-28 11:22 UTC (POST https://api.cow.fi/{mainnet,bnb}/api/v1/quote with
 * priceQuality "verified" and from 0x…01): no key, no signature, no order. KMBx (Kimberly-Clark, xStocks) and TSLAon (Ondo) have no usable
 * pool on either chain; the share prices of the same minutes are xStocks' own (api.xstocks.fi price-data).
 */
const USDC_ETH = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const USDT_BSC = "0x55d398326f99059fF775485246999027B3197955";
const KMBX = "0x518b9f5aa6e8ce40b0242f6c48e3947cb4255f3a";

export const COW_CASES = {
  "eth-usdc-weth-100": { chain: "ethereum", chainId: 1, sell: USDC_ETH, buy: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", amount: 100_000_000n },
  "eth-usdc-kmbx-100": { chain: "ethereum", chainId: 1, sell: USDC_ETH, buy: KMBX, amount: 100_000_000n },
  "eth-usdc-tslaon-100": { chain: "ethereum", chainId: 1, sell: USDC_ETH, buy: "0xf6b1117ec07684D3958caD8BEb1b302bfD21103f", amount: 100_000_000n },
  "bsc-usdt-kmbx-100": { chain: "bsc", chainId: 56, sell: USDT_BSC, buy: KMBX, amount: 100n * 10n ** 18n },
  "bsc-usdt-bnb-100": { chain: "bsc", chainId: 56, sell: USDT_BSC, buy: null, amount: 100n * 10n ** 18n },
  "error-too-small": { chain: "ethereum", chainId: 1, sell: USDC_ETH, buy: KMBX, amount: 1_000_000n },
  "error-cent": { chain: "ethereum", chainId: 1, sell: USDC_ETH, buy: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", amount: 1_000n },
  "error-no-token": { chain: "ethereum", chainId: 1, sell: USDC_ETH, buy: "0x00000000000000000000000000000000000dEaD1", amount: 100_000_000n },
} as const;
export type CowCase = keyof typeof COW_CASES;

export interface CowAnswer {
  status: number;
  body: { quote: Record<string, string>; verified: boolean } & Record<string, unknown>;
}
export const cowAnswer = (name: CowCase): CowAnswer => JSON.parse(readFileSync(new URL(`../fixtures/cow/${name}.json`, import.meta.url), "utf8")) as CowAnswer;
export const cowResponse = ({ status, body }: { status: number; body: unknown }, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
