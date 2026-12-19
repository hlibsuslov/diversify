import { describe, expect, it } from "vitest";
import { readFilters } from "../src/features/tokens/use-token-filters";

describe("catalog filters", () => {
  it("sort by market-cap rank while searching, by liquidity otherwise, unless the URL names one", () => {
    expect(readFilters(new URLSearchParams("q=link")).sort).toBe("rank");
    expect(readFilters(new URLSearchParams("")).sort).toBe("liquidity");
    expect(readFilters(new URLSearchParams("q=link&sort=volume")).sort).toBe("volume");
  });
});
