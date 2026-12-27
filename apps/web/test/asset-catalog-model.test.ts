import { describe, expect, it } from "vitest";
import { AssetCatalogRow } from "@diversify/shared";
import {
  availability,
  catalogCost,
  catalogStatus,
  followsName,
  minBuyShown,
  typicalSliceUsd,
  underlyingsNamed,
} from "../src/features/baskets/asset-catalog-model";
import { DEFAULT_BATCH_USD } from "../src/features/baskets/basket-liquidity.ts";
import { mockCatalog } from "../src/dev/mock-catalog";

const rows = (kind: "etf" | "commodity", theme?: "leveraged", buyUsd = 5) => mockCatalog({ kind, ...(theme && { theme }), buyUsd, limit: 50, offset: 0 }).rows;
const row = (id: string, buyUsd = 5) => {
  const found = [...rows("etf", undefined, buyUsd), ...rows("commodity", undefined, buyUsd)].find((r) => r.id === id);
  if (!found) throw new Error(id);
  return found;
};

describe("asset catalog", () => {
  it("serves rows the contract accepts, leveraged funds only under their own theme", () => {
    const all = [...rows("etf"), ...rows("etf", "leveraged"), ...rows("commodity")];
    for (const r of all) expect(AssetCatalogRow.safeParse(r).success, r.id).toBe(true);
    expect(rows("etf").every((r) => r.leverage === 1)).toBe(true);
    expect(rows("etf", "leveraged").every((r) => r.leverage !== 1)).toBe(true);
  });

  it("reads an unknown cost as not measured, never as zero", () => {
    expect(catalogCost(row("commodity:precious:gltr"))).toBeNull();
    expect(catalogCost(row("etf:SPY"))).not.toBeNull();
  });

  it("says why there is nothing to buy", () => {
    expect(catalogStatus(row("commodity:precious:gltr"))).toEqual({ kind: "queued", position: 3 });
    expect(catalogStatus(row("etf:DGRW"))).toEqual({ kind: "closed" });
    expect(catalogStatus(row("commodity:gold:tether"))).toMatchObject({ kind: "blocked", why: { code: "network_fee" } });
    expect(catalogStatus(row("etf:SPY"))).toEqual({ kind: "fine" });
  });

  it("shows the venue's smallest buy only when the slice is under it", () => {
    expect(minBuyShown(row("commodity:silver:slv", 0.5), 0.5)).toBe(1);
    expect(minBuyShown(row("commodity:silver:slv"), 5)).toBeNull();
    // A pool route has no minimum.
    expect(minBuyShown(row("etf:SPY", 0.5), 0.5)).toBeNull();
  });

  it("prices the list at an even share of the batch: the strategy's, else $5", () => {
    expect(DEFAULT_BATCH_USD).toBe(5);
    expect(typicalSliceUsd(DEFAULT_BATCH_USD, 1)).toBe(5);
    expect(typicalSliceUsd(10, 4)).toBe(2.5);
    expect(typicalSliceUsd(3, 4)).toBe(0.75);
  });

  it("says in a word whether this buy can be spent on it, and from how much when only the amount is in the way", () => {
    expect(availability(row("etf:SPY"), 5)).toEqual({ kind: "yes" });
    expect(availability(row("commodity:silver:slv", 0.5), 0.5)).toEqual({ kind: "from", usd: 1 });
    expect(availability(row("commodity:gold:tether"), 5)).toEqual({ kind: "from", usd: 6 });
    expect(availability(row("etf:DGRW"), 5)).toEqual({ kind: "closed" });
    expect(availability(row("commodity:precious:gltr"), 5)).toEqual({ kind: "measuring" });
  });

  it("says what a row follows in the panel's language, and what a word of it names; a fund's own name stays the issuer's", () => {
    const silver = row("commodity:silver:slv");
    expect([followsName(silver, "uk"), followsName(silver, "en")]).toEqual(["Срібло", "Silver"]);
    // The server knows English names: a Ukrainian word goes to it as what it names.
    expect(underlyingsNamed("срібл", "uk")).toEqual(["silver", "silver_miners"]);
    expect(underlyingsNamed("срібл", "en")).toEqual([]);
    expect(silver.name).toBe("Silver fund");
    // A company, or a key this panel doesn't know, keeps the name it came with.
    expect(followsName({ underlying: "AAPL", underlyingName: "Apple" }, "uk")).toBe("Apple");
  });
});
