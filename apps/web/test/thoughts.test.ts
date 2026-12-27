import type { Token } from "@diversify/shared";
import { afterEach, describe, expect, it } from "vitest";
import { marketNews, nextThought, OWN_THOUGHTS, pauseMs, standsMs, type Thought, thoughtText } from "../src/components/layout/thoughts";
import { onceMs } from "../src/components/common/mascot-play";
import { LOCALES, setLocale, tNow } from "../src/lib/i18n";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const MIN = 60_000;
let made = 0;
function token(
  symbol: string,
  pct: number | null,
  over: { age?: number; source?: string; ticker?: string; halted?: boolean; address?: string; chain?: string } = {},
): Token {
  const asOf = new Date(NOW - (over.age ?? 5 * MIN)).toISOString();
  return {
    chain: over.chain ?? "solana",
    address: over.address ?? `Token${++made}`.padEnd(32, "1"),
    symbol,
    name: symbol,
    assetClass: over.ticker ? "stock" : "crypto",
    stock: over.ticker ? { ticker: over.ticker, provider: "xstocks", halted: over.halted ?? false } : null,
    market: null,
    marketCheckedAt: asOf,
    quote: { priceUsd: 1, marketCapUsd: null, volume24hUsd: null, change24hPct: pct, scope: "asset", source: over.source ?? "coingecko", asOf },
  } as unknown as Token;
}
const news = (basket: Token[], followed: Token[] = [], complete = true) => marketNews({ basket, followed, complete }, NOW);
const said = (thoughts: Thought[]) => thoughts.map((n) => thoughtText(tNow, n));

afterEach(() => setLocale("en"));

describe("news of the market in the mascot's thoughts", () => {
  it("says a move with its period, up and down in the same tone", () => {
    const list = [token("NVDAx", 5.24, { ticker: "NVDA" }), token("JUP", -3.06)];
    expect(said(news(list))).toEqual(["NVIDIA (NVDAx) +5.2% in 24h", "JUP −3.1% in 24h"]);
    setLocale("uk");
    expect(said(news(list))).toEqual(["NVIDIA (NVDAx) +5,2\u00a0% за добу", "JUP −3,1\u00a0% за добу"]);
  });
  it("calls gold gold, and quiet what hardly moved", () => {
    const gold = token("PAXG", 0.04, { chain: "ethereum", address: "0x45804880de22913dafe09f4980848ece6ecbaf78" });
    expect(said(news([gold]))).toEqual(["Gold (PAXG) hardly moved in 24h"]);
    expect(news([token("AAA", 0.6)])).toEqual([]);
  });
  it("tells nothing that is old, missing, simulated, halted, a stablecoin or an advertisement", () => {
    const usdc = token("USDC", 0, { address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" });
    const none = [
      token("OLD", 9, { age: 61 * MIN }),
      token("NIL", null),
      token("SIM", 9, { source: "simulator" }),
      usdc,
      token("HLTx", 9, { ticker: "HLT", halted: true }),
      token("VISIT-MY-SITE.COM", 90),
    ];
    expect(news(none)).toEqual([]);
  });
  it("speaks of all the baskets only when it knows all of them", () => {
    const all = [token("AAA", 2), token("BBB", -6), token("CCC", 0.5), token("DDD", 0)];
    expect(said(news(all))).toEqual(expect.arrayContaining(["Biggest move in your baskets, 24h: BBB −6.0%", "Tokens in your baskets, 24h: 2 up, 1 down"]));
    const parts = (list: Thought[]) => list.filter((n) => n.about === "biggest" || n.about === "breadth");
    expect(parts(news(all, [], false))).toEqual([]);
    expect(parts(news([...all, token("EEE", null)]))).toEqual([]);
    expect(parts(news(all.slice(0, 3)))).toEqual([]);
    // What is only followed is not in the baskets.
    expect(said(news(all, [token("FFF", 40)]))).toContain("Biggest move in your baskets, 24h: BBB −6.0%");
  });
});

describe("the order of thoughts", () => {
  /** Deterministic, but spread over 0 to 1. */
  const dice = () => {
    let n = 0;
    return () => (n = (n + 0.618034) % 1);
  };
  const think = (count: number, about: Thought[] = []) => {
    const seen: string[] = [];
    const chance = dice();
    for (let i = 0; i < count; i++) seen.push(nextThought(about, seen, chance).id);
    return seen;
  };
  it("doesn't come back to a thought until most were seen, and comes to all of them", () => {
    const seen = think(400);
    const rest = Math.ceil(OWN_THOUGHTS.length * 0.75);
    for (const [i, id] of seen.entries()) expect(seen.slice(Math.max(0, i - rest), i), `${i}`).not.toContain(id);
    expect(new Set(seen).size).toBe(OWN_THOUGHTS.length);
  });
  it("mixes in news, never two in a row and never the same again soon", () => {
    const seen = think(200, news([token("AAA", 2), token("BBB", -6), token("CCC", 3), token("DDD", 0)]));
    const isNews = (id: string) => !id.startsWith("own:");
    expect(seen.filter(isNews).length).toBeGreaterThan(20);
    for (const [i, id] of seen.entries()) {
      if (!isNews(id)) continue;
      expect(isNews(seen[i + 1] ?? "own:")).toBe(false);
      expect(seen.slice(Math.max(0, i - 12), i)).not.toContain(id);
    }
  });
  it("leaves one to three minutes between two, and time to read each", () => {
    expect([pauseMs(0), pauseMs(1)]).toEqual([60_000, 180_000]);
    expect(standsMs("Slow is a speed, too.")).toBe(onceMs("think"));
    expect(standsMs("x".repeat(200))).toBe(8_000);
  });
});

describe("its own thoughts", () => {
  it("are about 25, each short, without noise, amounts or a repetition", () => {
    expect(OWN_THOUGHTS.length).toBeGreaterThanOrEqual(25);
    for (const locale of LOCALES) {
      setLocale(locale);
      const texts = said([...OWN_THOUGHTS]);
      expect(new Set(texts).size).toBe(texts.length);
      for (const text of texts) {
        expect(text.length, text).toBeLessThanOrEqual(48);
        expect(text, text).not.toMatch(/[!%$€\d]|\p{Extended_Pictographic}/u);
        expect(text, text).toMatch(/\.$/);
      }
    }
  });
});
