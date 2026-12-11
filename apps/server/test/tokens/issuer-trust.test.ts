import { describe, expect, it } from "vitest";
import { asIssuerControl, isTrustedIssuer, riskFrom } from "../../src/tokens/catalog.ts";

const freeze = { code: "freeze_authority", severity: "danger" as const, message: "Freeze authority is set" };
const delegate = { code: "permanent_delegate", severity: "danger" as const, message: "A permanent delegate can move or burn any holder's tokens" };
const noRoute = { code: "no_sell_route", severity: "danger" as const, message: "No route back" };
const stock = (provider: string) => ({
  assetClass: "stock" as const,
  rank: null,
  stock: { provider, ticker: "NVDA", isin: null, halted: false, multiplier: null, referencePriceUsd: null, referenceAt: null },
});

describe("trusted issuers", () => {
  it("treats xStocks and Ondo issuer controls as expected, not as high risk", () => {
    for (const p of ["xstocks", "ondo"]) {
      const t = stock(p) as Parameters<typeof isTrustedIssuer>[0];
      expect(isTrustedIssuer(t)).toBe(true);
      expect(riskFrom([freeze, delegate].map(asIssuerControl)).level).toBe("low");
    }
  });

  it("keeps real dangers dangerous even for trusted issuers", () => {
    expect(riskFrom([freeze, noRoute].map(asIssuerControl)).level).toBe("high");
  });

  it("does not trust unknown stock providers or unranked tokens", () => {
    expect(isTrustedIssuer(stock("someone") as Parameters<typeof isTrustedIssuer>[0])).toBe(false);
    // Listed, but not trusted until it is known whether any wallet can receive them.
    expect(isTrustedIssuer(stock("bstocks") as Parameters<typeof isTrustedIssuer>[0])).toBe(false);
    expect(isTrustedIssuer({ assetClass: "crypto", rank: null, stock: null })).toBe(false);
    expect(isTrustedIssuer({ assetClass: "crypto", rank: 3, stock: null })).toBe(true);
  });
});
