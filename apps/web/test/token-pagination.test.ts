import { describe, expect, it } from "vitest";
import { pageItems } from "../src/components/common/page-items";
import { pageSizeOf, toPageSize, withPage } from "../src/features/tokens/page-size";
import { readFilters } from "../src/features/tokens/use-token-filters";

const url = (query: string) => new URLSearchParams(query);

describe("pager numbers", () => {
  it("lists every page while they fit", () => {
    expect(pageItems(1, 1)).toEqual([1]);
    expect(pageItems(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("keeps the first, the last and the neighbours", () => {
    expect(pageItems(1, 201)).toEqual([1, 2, 3, 4, 5, "end", 201]);
    expect(pageItems(5, 201)).toEqual([1, "start", 4, 5, 6, "end", 201]);
    expect(pageItems(198, 201)).toEqual([1, "start", 197, 198, 199, 200, 201]);
  });

  it("has one length wherever you are, and a gap never hides a single page", () => {
    for (let page = 1; page <= 30; page++) {
      const items = pageItems(page, 30);
      expect(items).toHaveLength(7);
      expect(items).toContain(page);
      items.forEach((item, i) => {
        if (typeof item === "string") expect((items[i + 1] as number) - (items[i - 1] as number)).toBeGreaterThan(2);
      });
    }
  });
});

describe("page and size in the address", () => {
  it("accepts only the sizes on offer", () => {
    expect(toPageSize("500")).toBe(500);
    expect(toPageSize("501")).toBeUndefined();
    expect(toPageSize(null)).toBeUndefined();
  });

  it("reads the size from the URL, then from what was chosen last", () => {
    expect(pageSizeOf(url("size=100"), 500)).toBe(100);
    expect(pageSizeOf(url(""), 500)).toBe(500);
    expect(pageSizeOf(url("size=7"), 250)).toBe(250);
  });

  it("opens a link to a page without a size with the default, whatever was chosen here", () => {
    expect(pageSizeOf(url("page=3"), 500)).toBe(50);
  });

  it("writes page and size together and leaves out the defaults", () => {
    expect(withPage(url("q=a"), 3, 100).toString()).toBe("q=a&page=3&size=100");
    expect(withPage(url("page=3&size=100"), 0, 50).toString()).toBe("");
    // Another size than the remembered one: a first page without it would open with that one.
    expect(withPage(url("page=1"), 0, 50, 100).toString()).toBe("size=50");
  });

  it("gives the filters a page and a size", () => {
    expect(readFilters(url("page=2&size=250"))).toMatchObject({ page: 2, pageSize: 250 });
    expect(readFilters(url("page=-4"), 100)).toMatchObject({ page: 0, pageSize: 100 });
    expect(readFilters(url("page=1.5"))).toMatchObject({ page: 1, pageSize: 50 });
  });
});
