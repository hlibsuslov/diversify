import { describe, expect, it } from "vitest";
import { CHAIN_STABLES } from "@diversify/shared";
import { payingText, strategyLine } from "../src/format.ts";
import { strategyFixture } from "./helpers.ts";

const [usdc, usdt] = CHAIN_STABLES.ethereum.map((s) => s.address) as [string, string];
const strategy = (triggerAssets: string[], lanes: object[] = []) => strategyFixture({ triggerAssets, lanes }) as never;

describe("what a strategy pays with", () => {
  it("names the chain's stablecoins and says the native coin stays for fees", () => {
    expect(payingText(strategy([usdc, usdt.toUpperCase().replace("0X", "0x")]))).toBe("pays with USDC, USDT (ETH is kept for fees, never spent)");
  });

  it('reads "*" as any token, not the native coin', () => {
    expect(payingText(strategy(["*"]))).toBe("pays with any token (ETH is kept for fees, never spent)");
  });

  it("says plainly when the native coin is spent", () => {
    expect(payingText(strategy([usdc, "native"]))).toBe("pays with USDC and also ETH (spent on buys, not kept for fees)");
    expect(payingText(strategy(["native"]))).toBe("pays with ETH only (spent on buys, not kept for fees)");
    expect(strategyLine(strategy(["*", "native"]), [])).toContain("pays with any token and also ETH");
  });
});

describe("what pays for a strategy on several chains", () => {
  const lanes = [
    { chain: "ethereum" as const, walletId: "w1", address: "0x1" },
    { chain: "bsc" as const, walletId: "w2", address: "0x2" },
  ];
  it.each([
    [["*"], "pays with USDC, USDT on each"],
    [[usdc], "pays with USDC on each"],
    [["native"], "pays with nothing on each"],
  ])("%j names only the coins that are credited there", (triggers, text) => {
    expect(payingText(strategy(triggers, lanes))).toContain(text);
  });
});
