import { bsc, bscTestnet, mainnet, sepolia } from "viem/chains";
import { describe, expect, it } from "vitest";
import { VIEM_CHAINS } from "../../src/chains/evm/client.ts";

/**
 * client.ts keeps its own small chain definitions so that start-up does not load viem's ~800 chain files. They must stay
 * equal to viem's own in everything the client uses.
 */
describe("own viem chain definitions", () => {
  const pairs = [
    ["ethereum", mainnet],
    ["bsc", bsc],
    ["sepolia", sepolia],
    ["bsc-testnet", bscTestnet],
  ] as const;

  for (const [key, viem] of pairs) {
    it(`${key} matches viem's definition`, () => {
      const own = VIEM_CHAINS[key];
      expect(own.id).toBe(viem.id);
      expect(own.name).toBe(viem.name);
      expect(own.nativeCurrency).toEqual(viem.nativeCurrency);
      expect(own.blockTime).toBe((viem as { blockTime?: number }).blockTime);
      expect(own.testnet).toBe((viem as { testnet?: boolean }).testnet);
      expect(own.contracts?.multicall3).toEqual(viem.contracts.multicall3);
    });
  }
});
