/**
 * What the token icon asks for and shows around it: the one URL it loads, the placeholder letters (the ones the server draws),
 * and which assets may fall back to a bundled mark when the server's icon does not come.
 */
import { CHAINS, NATIVE } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { fallbackIconLoader } from "../src/components/common/token-icon-fallback.ts";
import { iconInitials, markSymbol, serverIconUrl } from "../src/components/common/token-icon-model.ts";

const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

describe("serverIconUrl", () => {
  it("is a path on the panel's own origin, never a third-party host", () => {
    for (const url of [serverIconUrl("ethereum", USDC), serverIconUrl("solana", MINT), serverIconUrl("bsc", NATIVE)]) {
      expect(url.startsWith("/api/icons/")).toBe(true);
      expect(url).not.toMatch(/^[a-z]+:\/\/|^\/\//i);
    }
  });

  it("names the chain and the asset, and the coin as native", () => {
    expect(serverIconUrl("ethereum", USDC)).toBe(`/api/icons/ethereum/${USDC}`);
    expect(serverIconUrl("solana", MINT)).toBe(`/api/icons/solana/${MINT}`);
    expect(serverIconUrl("bsc", NATIVE)).toBe("/api/icons/bsc/native");
  });

  it("cannot be bent into another path by an odd asset string", () => {
    const url = serverIconUrl("ethereum", "../../vault?x=1#y");
    expect(url).toBe("/api/icons/ethereum/..%2F..%2Fvault%3Fx%3D1%23y");
    expect(new URL(url, "http://panel.test").pathname.split("/")).toHaveLength(5);
  });
});

describe("iconInitials", () => {
  it.each([
    ["USDC", "US"],
    ["TSLAx", "TS"],
    ["$PEPE", "PE"],
    ["x", "X"],
  ])("shows %j as %j", (symbol, initials) => {
    expect(iconInitials(symbol)).toBe(initials);
  });

  it.each([null, undefined, "", "   ", "$$", "\u0442\u0435\u0441\u0442"])("shows a question mark for %j", (symbol) => {
    expect(iconInitials(symbol)).toBe("?");
  });
});

describe("markSymbol: which assets may fall back to a bundled mark", () => {
  it("lets a chain's coin look its symbol up", () => {
    for (const chain of ["ethereum", "bsc", "solana"] as const) {
      const symbol = CHAINS[chain].nativeSymbol;
      expect(markSymbol(NATIVE, symbol)).toBe(symbol);
      expect(fallbackIconLoader(markSymbol(NATIVE, symbol))).not.toBeNull();
    }
  });

  it("never lets a token borrow a mark by its name: any token can call itself USDC", () => {
    expect(fallbackIconLoader("USDC")).not.toBeNull(); // the mark exists...
    expect(markSymbol(USDC, "USDC")).toBeNull(); // ...but a token is not asked for it
    expect(markSymbol(MINT, "SOL")).toBeNull();
    expect(fallbackIconLoader(markSymbol(MINT, "WBTC"))).toBeNull();
  });

  it("has nothing to look up for a coin without a symbol", () => {
    expect(markSymbol(NATIVE, null)).toBeNull();
    expect(markSymbol(NATIVE, "  ")).toBeNull();
  });
});
