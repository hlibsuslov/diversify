import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NATIVE } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import type { Store } from "../src/db/store.ts";
import { coinText } from "../src/engine/coin-text.ts";

const store = { getToken: (_chain: string, asset: string) => (asset === "usdt" ? { decimals: 18, symbol: "USDT" } : null) } as unknown as Store;

describe("an amount in a message", () => {
  it("is in whole coins with the coin's name, to the last unit", () => {
    expect(coinText(store, "bsc", "usdt", 2_474_929_000_000_000_001n)).toBe("2.474929000000000001 USDT");
    expect(coinText(store, "ethereum", NATIVE, "500000000000000000")).toBe("0.5 ETH");
  });

  it("knows the pinned stablecoins without a catalog row", () => {
    expect(coinText(store, "ethereum", "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", 16_000_000n)).toBe("16 USDC");
    expect(coinText(store, "bsc", "0x55d398326f99059ff775485246999027b3197955", 10n ** 18n)).toBe("1 USDT");
  });

  it("is never raw units when the coin can't be read", () => {
    expect(coinText(store, "bsc", "0xdead", 5n)).toBe("an unknown amount of 0xdead");
  });

  it("is how every message gives amounts: none speaks of base units", () => {
    const src = join(import.meta.dirname, "../src");
    const offenders = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith(".ts"))
      .flatMap((f) =>
        readFileSync(join(src, f), "utf8")
          .split("\n")
          .filter((line) => /base units/.test(line) && !/^\s*(\/\/|\*|\/\*\*)/.test(line) && /["`].*base units.*["`]/.test(line))
          .map((line) => `${f}: ${line.trim()}`),
      );
    expect(offenders).toEqual([]);
  });
});
