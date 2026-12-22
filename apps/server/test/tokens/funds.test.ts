import { assetKindOf, classifyListing, fundOf, type StockInfo } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { EventBus } from "../../src/engine/events.ts";
import { FundDirectory, parseDirectory } from "../../src/tokens/funds.ts";
import { mockFetch } from "./mockFetch.ts";

const line = (ticker: string, name: string, etf: boolean) => ({ ticker, name, etf });
const HEADER =
  "Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|Round Lot Size|Test Issue|Financial Status|CQS Symbol|NASDAQ Symbol|NextShares";
const row = (ticker: string, name: string, etf: boolean, test = "N") => `Y|${ticker}|${name}|P| |${etf ? "Y" : "N"}|100|${test}||${ticker}|${ticker}|N`;
/** Letters only, as real symbols: 0 → XAAAA. */
const code = (n: number) => `X${[...n.toString(26).padStart(4, "0")].map((c) => String.fromCharCode(65 + Number.parseInt(c, 26))).join("")}`;
const filler = (companies: number, funds: number) => [
  ...Array.from({ length: companies }, (_, i) => row(code(i), "Some Company Inc. Common Stock", false)),
  ...Array.from({ length: funds }, (_, i) => row(code(200_000 + i), "Some Equity ETF", true)),
];
const file = (rows: string[]) => [HEADER, ...rows, "File Creation Time: 1222202603:03|||||", ""].join("\r\n");
const FILE = file([
  row("SPY", "State Street SPDR S&P 500 ETF Trust", true),
  row("NVDA", "NVIDIA Corporation - Common Stock", false),
  row("NEWF", "Global X Copper Miners Two ETF", true),
  ...filler(7_000, 5_000),
]);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a directory line", () => {
  it.each([
    [line("SPY", "State Street SPDR S&P 500 ETF Trust", true), { type: "etf", leverage: 1, underlying: "sp500" }],
    [line("GLD", "SPDR Gold Shares", true), { type: "trust", leverage: 1, underlying: "gold" }],
    [line("USO", "United States Oil Fund", true), { type: "etf", leverage: 1, underlying: "oil" }],
    [line("VXX", "iPath Series B S&P 500 VIX Short-Term Futures ETN", false), { type: "etn", leverage: 1, underlying: "volatility" }],
    [line("FNGU", "MicroSectors FANG+ 3X Leveraged ETNs", true), { type: "etn", leverage: 3 }],
    [line("SQQQ", "ProShares UltraPro Short QQQ", true), { leverage: -3, underlying: "nasdaq_100" }],
    [line("PSQ", "ProShares Short QQQ", true), { leverage: -1 }],
    [line("TBT", "ProShares UltraShort 20+ Year Treasury", true), { leverage: -2, underlying: "us_treasuries" }],
    [line("NEAR", "iShares Short Duration Bond Active ETF", true), { leverage: 1, underlying: "investment_grade" }],
    [line("TBLL", "Invesco Short Term Treasury ETF", true), { leverage: 1, underlying: "us_tbills" }],
    [line("SKDD", "GraniteShares 2x Short SK Hynix Daily ETF", true), { leverage: -2, underlying: "single_stock" }],
    [line("BOT", "RoboStrategy, Inc. - Common Stock", false), { type: "closed_end" }],
  ])("%o", (l, expected) => expect(classifyListing(l)).toMatchObject(expected));

  it("a company is no fund", () => {
    expect(classifyListing(line("NVDA", "NVIDIA Corporation - Common Stock", false))).toBeNull();
  });
});

describe("the snapshot, before any download", () => {
  const token = (stock: Partial<StockInfo> & Pick<StockInfo, "provider" | "ticker">) => ({
    chain: "ethereum" as const,
    address: "0x01",
    assetClass: "stock" as const,
    stock,
  });
  it("tells a fund from a company, a foreign share from the US fund with its ticker, and Ondo's portfolios", () => {
    expect(assetKindOf(token({ provider: "ondo", ticker: "PPLT" }))).toBe("etf");
    expect(assetKindOf(token({ provider: "ondo", ticker: "NVDA" }))).toBe("stock");
    expect(assetKindOf(token({ provider: "xstocks", ticker: "SHLD", listing: { country: "DE", mic: "XETR" } }))).toBe("stock");
    expect(fundOf(token({ provider: "ondo", ticker: "BIG5" }))?.type).toBe("portfolio");
    expect(fundOf(token({ provider: "bstocks", ticker: "BIG5" }))).toBeNull();
    // What the server stamped wins over the snapshot.
    expect(assetKindOf(token({ provider: "ondo", ticker: "SPY", fund: null }))).toBe("stock");
  });
});

describe("the directory in the catalog", () => {
  let store: Store;
  let funds: FundDirectory;
  const seed = (n: number, ticker: string) => {
    const address = `0x${n.toString(16).padStart(40, "0")}`;
    store.upsertTokenSeed({
      chain: "ethereum",
      address,
      symbol: `${ticker}on`,
      name: ticker,
      decimals: 18,
      logoUrl: null,
      source: "t",
      verified: true,
      tags: [],
    });
    const stock = { provider: "ondo" as const, ticker, isin: null, halted: false, multiplier: null, referencePriceUsd: null, referenceAt: null };
    store.setTokenStock("ethereum", address, stock);
  };
  const fund = (ticker: string) => store.stockTokens().find((t) => t.stock!.ticker === ticker)!.stock!.fund;

  beforeEach(() => {
    store = new Store(openDb(":memory:"));
    funds = new FundDirectory(store, new EventBus(store));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    ["SPY", "NVDA", "NEWF", "GONE"].forEach((t, i) => seed(i + 1, t));
  });

  it("stamps each token, and leaves a ticker it doesn't have as it was", () => {
    expect(funds.accept(FILE)).toBeNull();
    expect(fund("SPY")).toMatchObject({ type: "etf", underlying: "sp500" });
    expect(fund("NVDA")).toBeNull();
    expect(fund("NEWF")).toMatchObject({ underlying: "copper_miners" });
    expect(fund("GONE")).toBeUndefined();
  });

  it("refuses a cut file, another page, a shrunken one, and keeps the last good copy", () => {
    expect(funds.accept(FILE)).toBeNull();
    const cut = FILE.split("\r\n").slice(0, 11_000).join("\r\n");
    expect(funds.accept(cut)).toMatch(/cut/);
    expect(funds.accept("<html>maintenance</html>")).toMatch(/not the directory/);
    expect(funds.accept(file(filler(7_000, 4_200)))).toMatch(/only 11200 securities/);
    expect(funds.accept(file(filler(500, 100)))).toMatch(/only 600/);
    expect(fund("SPY")).toMatchObject({ underlying: "sp500" });
    expect(parseDirectory(cut)).toBeNull();
  });

  it("refuses a file that turns many known tickers around (an ETF column that went wrong)", () => {
    const names = ["VOO", "QQQ", "GLD", "SLV", "TLT", "SGOV"];
    names.forEach((t, i) => seed(20 + i, t));
    const flipped = file([...names.map((t) => row(t, "x", false)), ...filler(7_000, 5_000)]);
    expect(funds.accept(flipped)).toMatch(/would turn 6 known tickers/);
    expect(fund("GLD")).toBeUndefined();
  });

  it("downloads once a day; a failed download changes nothing and is not repeated at once", async () => {
    let body: string | null = null;
    const fetchMock = mockFetch(() => (body === null ? new Response(null, { status: 503 }) : new Response(body)));
    await funds.refresh();
    await funds.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fund("SPY")).toBeUndefined();
    store.setKv("funds.triedAt", null);
    body = FILE;
    await funds.refresh();
    expect(fund("SPY")).toMatchObject({ type: "etf" });
    store.setKv("funds.triedAt", null);
    await funds.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
