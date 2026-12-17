import { describe, expect, it } from "vitest";
import { driver, USDC } from "./helpers.ts";

/** Issue #48: JupiterZ market makers quote xStocks and Ondo tokens only against USDC, so a stock buy from another asset may go through it. */

const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const ON = { jupiterOrder: () => ({ enabled: true, minAdvantageBps: 50 }) };

describe("the Solana driver's hub for stock buys", () => {
  it("is USDC while the owner's order venue is on, with its margin; none from USDC itself", () => {
    const d = driver(ON);
    expect(d.stockHub(USDT)).toEqual({ asset: USDC, minAdvantageBps: 50 });
    expect(d.stockHub("native")).toEqual({ asset: USDC, minAdvantageBps: 50 });
    expect(d.stockHub(USDC)).toBeNull();
    expect(d.directSkipsVenues()).toBe(true);
  });

  it("is none while the venue is off, and direct delivery then leaves nothing out", () => {
    const d = driver({ jupiterOrder: () => ({ enabled: false, minAdvantageBps: 50 }) });
    expect(d.stockHub(USDT)).toBeNull();
    expect(d.directSkipsVenues()).toBe(false);
    expect(driver().stockHub(USDT)).toBeNull();
  });
});
