import { MAX_BASKET_ITEMS } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { createClient } from "../src/client.ts";
import { createToolContext } from "../src/tools.ts";
import { basketFixture, textOf, tokenFixture, tool } from "./helpers.ts";

const addr = (n: number) => `0x${(0xa000 + n).toString(16).padStart(40, "0")}`;

/** An engine that answers every token after a moment, and counts how many lookups it holds at once. */
function slowEngine(baskets: unknown[]) {
  const seen = { now: 0, most: 0, lookups: 0 };
  const fetchMock = async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/baskets") return new Response(JSON.stringify(baskets));
    seen.lookups++;
    seen.most = Math.max(seen.most, ++seen.now);
    await new Promise((r) => setTimeout(r, 2));
    seen.now--;
    const address = path.split("/").at(-1)!;
    return new Response(JSON.stringify(tokenFixture({ address, symbol: `T${Number.parseInt(address.slice(-4), 16) - 0xa000}` })));
  };
  return { api: createClient({ baseUrl: "http://diversify.test", apiKey: "test-key" }, fetchMock as unknown as typeof fetch), seen };
}

describe("token names in an answer", () => {
  it("a full basket is named whole in one answer, its lookups a few at a time", async () => {
    const items = Array.from({ length: MAX_BASKET_ITEMS }, (_, i) => ({ token: addr(i), weightBps: i < 40 ? 167 : 166 }));
    const { api, seen } = slowEngine([{ ...basketFixture, items }]);
    const ctx = createToolContext(api);

    const text = textOf(await tool("list_baskets").call({}, ctx));
    for (let i = 0; i < MAX_BASKET_ITEMS; i++) expect(text).toContain(`«T${i}»`);
    expect(text).not.toMatch(/0xa0/i);
    expect(seen.lookups).toBe(MAX_BASKET_ITEMS);
    expect(seen.most).toBeLessThanOrEqual(6);

    // Asked again, nothing is looked up twice.
    await tool("list_baskets").call({}, ctx);
    expect(seen.lookups).toBe(MAX_BASKET_ITEMS);
  });

  it("an answer with more tokens than two full baskets names the first of them and leaves the rest as addresses", async () => {
    const basket = (n: number) => ({
      ...basketFixture,
      id: `b${n}`,
      items: Array.from({ length: MAX_BASKET_ITEMS }, (_, i) => ({ token: addr(n * 100 + i), weightBps: i < 40 ? 167 : 166 })),
    });
    const { api, seen } = slowEngine([basket(0), basket(1), basket(2)]);
    await tool("list_baskets").call({}, createToolContext(api));
    expect(seen.lookups).toBe(2 * MAX_BASKET_ITEMS);
  });
});
