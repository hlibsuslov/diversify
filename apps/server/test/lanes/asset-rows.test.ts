import { catalogAssets, type ChainKey, inTheme, type StockInfo, type StockProvider, type Token, unitsPerToken } from "@diversify/shared";
import { describe, expect, it } from "vitest";

let next = 1;
function token(chain: ChainKey, symbol: string, over: Partial<Token> = {}): Token {
  return {
    chain,
    address: `0x${(next++).toString(16).padStart(40, "0")}`,
    symbol,
    name: symbol,
    decimals: 18,
    assetClass: "crypto",
    stock: null,
    market: null,
    rank: null,
    coingeckoId: null,
    ...over,
  } as Token;
}
function share(provider: StockProvider, symbol: string, ticker: string, more: Partial<StockInfo> = {}, over: Partial<Token> = {}): Token {
  const stock = { provider, ticker, isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null, ...more } as StockInfo;
  return token("ethereum", symbol, { assetClass: "stock", stock, ...over });
}
const pools = (usd: number) => ({ market: { liquidityUsd: usd } as Token["market"] });
const XAUT = token("ethereum", "XAUt", { address: "0x68749665ff8d2d112fa859aa293f07a622782f38", ...pools(15_000_000) });
const XAUT0 = token("bsc", "XAUt", { address: "0x21caef8a43163eea865baee23b9c2e327696a3bf" });
const PAXG = token("ethereum", "PAXG", { address: "0x45804880de22913dafe09f4980848ece6ecbaf78" });
const FAKE_GOLD = token("bsc", "XAUt");

describe("metals and commodities", () => {
  const rows = catalogAssets("commodity", [
    XAUT,
    XAUT0,
    PAXG,
    FAKE_GOLD,
    share("ondo", "GDXon", "GDX", {}, pools(9_000_000)),
    share("ondo", "GLDon", "GLD"),
    share("ondo", "CPERon", "CPER"),
    share("ondo", "COPXon", "COPX"),
    share("ondo", "USOon", "USO"),
    share("ondo", "URAon", "URA"),
    share("ondo", "NVDAon", "NVDA"),
    share("ondo", "SGOVon", "SGOV"),
  ]);

  it("lists each metal's own tokens by issuer, then funds: the metal, futures, miners last whatever their size", () => {
    expect(rows.map((r) => [r.id, r.holds])).toEqual([
      ["commodity:gold:tether", "physical"],
      ["commodity:gold:paxos", "physical"],
      ["commodity:gold:GLD", "physical"],
      ["commodity:gold_miners:GDX", "miners"],
      ["commodity:copper:CPER", "futures"],
      ["commodity:copper_miners:COPX", "miners"],
      ["commodity:oil:USO", "futures"],
      ["commodity:uranium_miners:URA", "miners"],
    ]);
    expect(rows.find((r) => r.ticker === "GDX")).toMatchObject({ theme: "gold", underlyingName: "Gold miners" });
  });

  it("an issuer's chains are one row in ounces; a token with its symbol at another address is in none", () => {
    expect(rows[0]).toMatchObject({ instrument: "token", unitOf: "troy_ounce", tokens: [XAUT, XAUT0] });
    expect(rows.flatMap((r) => r.tokens)).not.toContain(FAKE_GOLD);
    expect(rows[2]).toMatchObject({ instrument: "fund", fund: "trust", unitOf: "share" });
  });
});

describe("funds and stocks", () => {
  const tokens = [
    share("ondo", "SPYon", "SPY", {}, pools(100)),
    share("xstocks", "SPYx", "SPY", { underlyingIsin: "US78462F1030", listing: { country: "US", mic: "ARCX" } }, pools(5_000_000)),
    share("ondo", "SGOVon", "SGOV", {}, pools(1_000)),
    share("ondo", "TQQQon", "TQQQ", {}, pools(9_000_000)),
    share("ondo", "SQQQon", "SQQQ"),
    share("ondo", "GLDon", "GLD"),
    share("ondo", "BIG5on", "BIG5"),
    share("ondo", "AIPon", "AIP", {}, { name: "Arteris (Ondo Tokenized)" }),
    share("xstocks", "AI.FRx", "AI.FR", { underlyingIsin: "FR0000120073", listing: { country: "FR", mic: "XPAR" } }, pools(1_000_000)),
    share("ondo", "NVDAon", "NVDA"),
  ];

  it("a fund is one row for every issuer, filed by what it follows; a metal's fund is under ETFs too", () => {
    const rows = catalogAssets("etf", tokens);
    expect(rows.map((r) => [r.ticker, r.theme, r.tokens.length])).toEqual([
      ["TQQQ", "leveraged", 1],
      ["SPY", "broad", 2],
      ["SGOV", "bonds", 1],
      ["BIG5", "other", 1],
      ["GLD", "commodities", 1],
      ["SQQQ", "leveraged", 1],
    ]);
    expect(rows.find((r) => r.ticker === "SQQQ")).toMatchObject({ leverage: -3, holds: "derivatives", underlying: "nasdaq_100" });
    expect(rows.find((r) => r.ticker === "BIG5")?.fund).toBe("portfolio");
  });

  it("all funds leave the leveraged and inverse ones out; their own theme has them", () => {
    const rows = catalogAssets("etf", tokens);
    expect(rows.filter((r) => inTheme(r, undefined)).map((r) => r.ticker)).toEqual(["SPY", "SGOV", "BIG5", "GLD"]);
    expect(rows.filter((r) => inTheme(r, "leveraged")).map((r) => r.ticker)).toEqual(["TQQQ", "SQQQ"]);
  });

  it("stocks: by company size, a foreign share on its own and last", () => {
    const rows = catalogAssets("stock", tokens);
    expect(rows.map((r) => [r.ticker, r.name, r.tokens.length])).toEqual([
      ["NVDA", expect.stringMatching(/nvidia/i), 1],
      ["AIP", "Arteris", 1],
      ["AI.FR", "AI.FRx", 1],
    ]);
  });
});

describe("coins", () => {
  it("are the ranked ones, a coin's chains together, without stablecoins and unranked tokens", () => {
    const rows = catalogAssets("crypto", [
      token("bsc", "LINK", { rank: 16, coingeckoId: "chainlink" }),
      token("ethereum", "UNI", { rank: 29, coingeckoId: "uniswap" }),
      token("ethereum", "LINK", { rank: 15, coingeckoId: "chainlink" }),
      token("ethereum", "LINK"),
      token("ethereum", "USDC", { address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", rank: 7, coingeckoId: "usd-coin" }),
      { ...PAXG, rank: 60, coingeckoId: "pax-gold" },
    ]);
    expect(rows.map((r) => [r.id, r.tokens.map((t) => t.chain)])).toEqual([
      ["crypto:chainlink", ["ethereum", "bsc"]],
      ["crypto:uniswap", ["ethereum"]],
    ]);
  });
});

describe("units", () => {
  it("one token is an ounce, one share, or the issuer's multiplier; Ondo's EVM figure is not known", () => {
    const stock = (provider: string, multiplier: number | null) => ({ provider, multiplier });
    expect(unitsPerToken(XAUT)).toBe(1);
    expect(unitsPerToken({ chain: "bsc", stock: stock("xstocks", 1.02) })).toBe(1);
    expect(unitsPerToken({ chain: "solana", stock: stock("ondo", 1.0118) })).toBe(1.0118);
    expect(unitsPerToken({ chain: "bsc", stock: stock("ondo", null) })).toBeNull();
    expect(unitsPerToken({ chain: "bsc", stock: stock("bstocks", 0.125) })).toBe(0.125);
  });
});
