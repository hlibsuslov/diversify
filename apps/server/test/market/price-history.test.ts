import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainKey } from "@diversify/shared";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { PriceDaysStore } from "../../src/db/price-days-store.ts";
import { PriceHistory } from "../../src/market/price-history.ts";
import { json, mockFetch, requestedUrls } from "../tokens/mockFetch.ts";

const T0 = Date.parse("2026-12-10T15:00:00Z");
const DAY = 86_400_000;
const CHAINS: ChainKey[] = ["ethereum", "bsc", "solana"];
const evm = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const USDT = "0x55d398326f99059ff775485246999027b3197955";

let dir: string;
let app: App;
let days: PriceDaysStore;
let history: PriceHistory;
let failures: string[];
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-history-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,ethereum,bsc,solana", DIVERSIFY_AUTH: "none" }));
  vi.useFakeTimers({ toFake: ["Date"], now: T0 });
  app.store.insertWallet({ id: "w1", chain: "bsc", address: evm(999), label: "w", role: "deposit", secret: null });
  days = new PriceDaysStore(app.store);
  history = new PriceHistory(app.store);
  failures = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

function bought(address: string, day: string, chain: ChainKey = "bsc") {
  app.store.db
    .prepare(
      `INSERT INTO executions (id, kind, mode, status, chain, wallet_id, asset_in, asset_out, amount_in, actual_out, usd_value, params, created_at, updated_at)
       VALUES (?, 'auto_buy', 'live', 'confirmed', ?, 'w1', ?, ?, '1', '1', 5, '{}', ?, ?)`,
    )
    .run(`e-${chain}-${address}-${day}`, chain, USDT, address, `${day}T12:00:00.000Z`, `${day}T12:00:00.000Z`);
}
const query = (url: string) => {
  const u = new URL(url);
  return { ids: u.pathname.split("/").at(-1)!.split(","), start: Number(u.searchParams.get("start")), span: Number(u.searchParams.get("span")) };
};
/** DefiLlama with a price for every midnight asked, some minutes off it; `missing` it has nothing on. */
const llama = (missing: string[] = []) =>
  mockFetch((url) => {
    const { ids, start, span } = query(url);
    if (ids.length * span > 500) return json({ message: "Requested data points exceeds the maximum of 500." }, 400);
    const prices = Array.from({ length: span }, (_, i) => ({ timestamp: start + i * 86_400 + (i % 2 ? 400 : -400), price: 100 + i }));
    return json({ coins: Object.fromEntries(ids.filter((id) => !missing.includes(id)).map((id) => [id, { symbol: "X", confidence: 0.99, prices }])) });
  });
const refresh = (requests = 2) =>
  history.refresh(
    CHAINS,
    requests,
    (m) => void failures.push(m),
    () => false,
  );

describe("daily prices of what was bought", () => {
  it("asks for the days from the first buy to yesterday, once, and files each close under its day", async () => {
    bought(evm(1), "2026-12-07");
    bought(evm(1), "2026-12-09");
    bought(USDT, "2026-12-01");
    const fetchMock = llama();
    await refresh();
    await refresh();
    expect(requestedUrls(fetchMock).map(query)).toEqual([{ ids: [`bsc:${evm(1)}`], start: Date.parse("2026-12-08T00:00:00Z") / 1000, span: 3 }]);
    expect([...days.days({ chain: "bsc", address: evm(1) })]).toEqual([
      ["2026-12-07", 100],
      ["2026-12-08", 101],
      ["2026-12-09", 102],
    ]);
  });

  it("the next day only the new day and the two before it are asked for", async () => {
    bought(evm(1), "2026-12-01");
    const fetchMock = llama();
    await refresh();
    // Half past midnight the day is not settled yet.
    vi.setSystemTime(Date.parse("2026-12-11T00:30:00Z"));
    await refresh();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.parse("2026-12-11T02:00:00Z"));
    await refresh();
    expect(query(requestedUrls(fetchMock)[1]!)).toMatchObject({ start: Date.parse("2026-12-09T00:00:00Z") / 1000, span: 3 });
    expect([...days.days({ chain: "bsc", address: evm(1) }).keys()].at(-1)).toBe("2026-12-10");
  });

  it("keeps each request under the provider's 500 points and each round within its budget", async () => {
    for (let n = 1; n <= 40; n++) bought(evm(n), "2026-11-10");
    const fetchMock = llama();
    await refresh();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await refresh();
    await refresh();
    expect(failures).toEqual([]);
    const asked = requestedUrls(fetchMock).map(query);
    expect(asked.every((q) => q.ids.length * q.span <= 500)).toBe(true);
    expect(new Set(asked.flatMap((q) => q.ids)).size).toBe(40);
    // A token bought years ago starts where one request reaches.
    bought(evm(50), "2024-01-01");
    vi.setSystemTime(T0 + 20 * 60_000);
    await refresh();
    expect(query(requestedUrls(fetchMock).at(-1)!)).toMatchObject({ ids: [`bsc:${evm(50)}`], span: 500 });
    vi.setSystemTime(T0 + 40 * 60_000);
    const calls = fetchMock.mock.calls.length;
    await refresh();
    expect(fetchMock).toHaveBeenCalledTimes(calls);
  });

  it("a failure keeps the days due; a token the provider doesn't know is not asked for again", async () => {
    bought(evm(1), "2026-12-08");
    mockFetch(() => json({}, 500));
    await refresh();
    expect(failures).toHaveLength(1);
    const fetchMock = llama([`bsc:${evm(1)}`]);
    await refresh();
    await refresh();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(days.days({ chain: "bsc", address: evm(1) }).size).toBe(0);
  });

  it("a request that always fails does not hold back the others, and today's price is noted all the while", async () => {
    bought(evm(1), "2026-12-05");
    bought(evm(2), "2026-12-07");
    app.store.upsertTokenSeed({ chain: "bsc", address: evm(1), symbol: "T", name: "T", decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
    app.store.db.prepare("UPDATE tokens SET market = ?").run(JSON.stringify({ priceUsd: 7, updatedAt: new Date(T0).toISOString() }));
    const good = llama();
    const answer = good.getMockImplementation()!;
    good.mockImplementation((...args) => (String(args[0]).includes(evm(1)) ? Promise.resolve(json({}, 500)) : answer(...args)));
    await refresh();
    expect(days.days({ chain: "bsc", address: evm(1) }).get("2026-12-10")).toBe(7);
    await refresh();
    expect(days.days({ chain: "bsc", address: evm(2) }).size).toBe(3);
  });

  it("a token left out of one answer is asked for all of its days again the next day", async () => {
    bought(evm(1), "2026-12-05");
    llama([`bsc:${evm(1)}`]);
    await refresh();
    vi.setSystemTime(T0 + DAY);
    llama();
    await refresh();
    expect([...days.days({ chain: "bsc", address: evm(1) }).keys()][0]).toBe("2026-12-05");
  });

  it("notes the market price of today, and the provider's close replaces it", async () => {
    bought(evm(1), "2026-12-10");
    app.store.upsertTokenSeed({ chain: "bsc", address: evm(1), symbol: "T", name: "T", decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
    const market = (priceUsd: number) =>
      app.store.db
        .prepare("UPDATE tokens SET market = ? WHERE address = ?")
        .run(JSON.stringify({ priceUsd, updatedAt: new Date(Date.now()).toISOString() }), evm(1));
    const today = () => days.days({ chain: "bsc", address: evm(1) }).get("2026-12-10");
    const fetchMock = llama();
    market(7);
    await refresh();
    expect(today()).toBe(7);
    vi.setSystemTime(T0 + 30 * 60_000);
    market(8);
    await refresh();
    expect(today()).toBe(8);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.setSystemTime(T0 + DAY);
    await refresh();
    expect(today()).toBe(100);
  });
});
