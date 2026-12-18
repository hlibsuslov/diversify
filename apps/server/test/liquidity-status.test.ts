import {
  AssetReadinessState,
  LIQUIDITY_STATUS_KEYS,
  LIQUIDITY_STATUS_TEXT,
  liquidityStatusAdvice,
  readinessStatusKey,
  TradabilityStatus,
  tradabilityStatusKey,
} from "@diversify/shared";
import { describe, expect, it } from "vitest";

describe("liquidity status advice", () => {
  it("maps every tradability status and every readiness state to a key with words", () => {
    for (const s of TradabilityStatus.options) expect(LIQUIDITY_STATUS_KEYS).toContain(tradabilityStatusKey(s));
    for (const s of AssetReadinessState.options) expect(LIQUIDITY_STATUS_KEYS).toContain(readinessStatusKey(s));
    for (const key of LIQUIDITY_STATUS_KEYS) {
      const a = liquidityStatusAdvice(key, "solana");
      expect(a.label.length).toBeGreaterThan(0);
      expect(a.meaning).not.toContain("{chain}");
      // Anything the owner should look at says what to do.
      if (a.tone === "attention") expect(a.todo).not.toBeNull();
    }
  });

  it("KYIVx on Solana (Jupiter 'No routes found'): no market on that chain, pick another issuer or chain, or remove", () => {
    const a = liquidityStatusAdvice(readinessStatusKey("no_route", "no_route"), "solana");
    expect(a).toMatchObject({ key: "no_market", tone: "attention", action: "change_placement" });
    expect(a.meaning).toBe("Nobody trades this token on Solana: no venue quotes a buy.");
    expect(a.todo).toBe("Pick another issuer or chain for it, or remove it from the basket.");
    // Read from a measurement (asset finder, MCP) it says less: NO_BUY_ROUTE also covers a refused quote.
    expect(tradabilityStatusKey("NO_BUY_ROUTE")).toBe("no_buy_quote");
    expect(liquidityStatusAdvice("no_buy_quote", "solana").label).toBe(a.label);
    expect(readinessStatusKey("no_route", "not_tradable")).toBe("no_market");
  });

  it("a refused quote isn't 'no market', and a halt isn't a plain set-aside", () => {
    expect(readinessStatusKey("no_route", "quote_rejected")).toBe("venue_refused");
    expect(readinessStatusKey("deferred", "halted")).toBe("halted");
    expect(readinessStatusKey("deferred", "premium")).toBe("deferred");
  });

  it("normal waiting is never 'attention', and an outage says nothing about the token", () => {
    expect(liquidityStatusAdvice(tradabilityStatusKey("MARKET_CLOSED")).tone).toBe("waiting");
    expect(liquidityStatusAdvice(tradabilityStatusKey("PROVIDER_UNAVAILABLE")).tone).toBe("waiting");
    expect(liquidityStatusAdvice(tradabilityStatusKey("UNKNOWN")).tone).toBe("waiting");
    expect(liquidityStatusAdvice(readinessStatusKey("accumulating")).tone).toBe("waiting");
  });

  it("thin markets suggest smaller slices, never a changed weight by itself", () => {
    expect(tradabilityStatusKey("EXCESSIVE_PRICE_IMPACT")).toBe("thin");
    expect(tradabilityStatusKey("INSUFFICIENT_LIQUIDITY")).toBe("thin");
    expect(LIQUIDITY_STATUS_TEXT.thin.action).toBe("buy_smaller");
  });

  it("an unknown status string from another server version claims nothing", () => {
    expect(tradabilityStatusKey("SOMETHING_NEW")).toBe("unknown");
    expect(liquidityStatusAdvice("no_market").meaning).toContain("this chain");
  });
});
