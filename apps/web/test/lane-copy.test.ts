/** What the panel says about moving money between chains must match what the engine does, in both languages. */
import { describe, expect, it } from "vitest";
import { CASH } from "@diversify/shared";
import { nextBuyLabel } from "../src/features/strategies/overview-model.ts";
import { en } from "../src/lib/i18n/en.ts";
import { uk } from "../src/lib/i18n/uk.ts";

describe("cross-chain copy", () => {
  it("names Relay for strategy moves and claims no default", () => {
    for (const dictionary of [en, uk]) {
      expect(dictionary.settings.crossChain.desc).toContain("Relay");
      expect(dictionary.settings.crossChain.desc).not.toMatch(/CCTP|Off by default|Типово вимкнено/);
    }
  });

  it("does not call settling a stopped transfer 'close' in Ukrainian", () => {
    expect(uk.activity.transfers.resolve.action).not.toBe(uk.common.close);
    expect(uk.activity.transfers.resolve.title).not.toContain("Закрити");
  });
});

describe("nextBuyLabel", () => {
  it("words the stablecoin share; a token is its symbol, or its shortened address", () => {
    expect(nextBuyLabel({ token: CASH, symbol: "cash" }, "Стейблкоїни")).toBe("Стейблкоїни");
    expect(nextBuyLabel({ token: "0xabc", symbol: "LINK" }, "Stablecoins")).toBe("LINK");
    expect(nextBuyLabel({ token: "0x1234567890abcdef1234567890abcdef12345678", symbol: null }, "Stablecoins")).toMatch(/^0x.+…/);
  });
});
