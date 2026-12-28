import { deflateSync, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { portfolioPicture, type PortfolioCard } from "../../src/notify/portfolio-card.ts";
import { Canvas, hex, textWidth } from "../../src/notify/raster.ts";
import { testMessage, vaultLockedMessage } from "../../src/notify/telegram-format.ts";
import { CAPTION_MAX, dayCard, fitCaption, portfolioScreen, visibleLength, type JournalEntry } from "../../src/notify/telegram-screens.ts";

// The panel's picture is drawn by this code alone, and its text has to fit Telegram's limits whatever the numbers and names are.

const NOW = new Date("2026-12-11T12:00:00Z");

/** The picture's size and pixels, read back from the PNG. */
function read(png: Buffer): { width: number; height: number; at: (x: number, y: number) => number[] } {
  expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  const idat: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const size = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") idat.push(png.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(idat));
  expect(raw.length).toBe(height * (width * 3 + 1));
  return { width, height, at: (x, y) => [...raw.subarray(y * (width * 3 + 1) + 1 + x * 3, y * (width * 3 + 1) + 4 + x * 3)] };
}

describe("the picture", () => {
  it("draws rectangles and text where it is told, in their colors", () => {
    const c = new Canvas(40, 20, hex("#000000"));
    c.rect(10, 5, 20, 10, 0, hex("#ff8000"));
    const { width, height, at } = read(c.png());
    expect([width, height]).toEqual([40, 20]);
    expect(at(0, 0)).toEqual([0, 0, 0]);
    expect(at(20, 10)).toEqual([255, 128, 0]);
    expect(textWidth("WW", 40, "bold")).toBeGreaterThan(textWidth("ii", 40, "bold"));
  });

  it("lays an image over what is there by its alpha, and cuts it at the edges", () => {
    const c = new Canvas(4, 2, hex("#000000"));
    const rgba = deflateSync(Buffer.from([255, 0, 0, 255, 0, 0, 255, 0, 200, 100, 0, 128, 0, 255, 0, 255])).toString("base64");
    c.image({ width: 2, height: 2, rgba }, 0, 0);
    c.image({ width: 2, height: 2, rgba }, 3, 1);
    const { at } = read(c.png());
    expect([at(0, 0), at(1, 0), at(0, 1), at(1, 1)]).toEqual([
      [255, 0, 0],
      [0, 0, 0],
      [100, 50, 0],
      [0, 255, 0],
    ]);
    expect([at(2, 1), at(3, 1)]).toEqual([
      [0, 0, 0],
      [255, 0, 0],
    ]);
  });

  it("is in the panel's black palette: cards on black", () => {
    const { at } = read(portfolioPicture({ paper: true, valueUsd: 1, pnlUsd: null, pnlPct: null, daily: [1], holdings: [] }));
    expect(at(2, 2)).toEqual([0, 0, 0]);
    expect(at(40, 250)).toEqual([16, 16, 16]);
  });

  it("has the mascot beside the name", () => {
    const { at } = read(portfolioPicture({ paper: true, valueUsd: 1, pnlUsd: null, pnlPct: null, daily: [1], holdings: [] }));
    const [red, , blue] = at(64 + 50, 24 + 20);
    expect(blue! - red!).toBeGreaterThan(60);
  });

  it.each<[string, Partial<PortfolioCard>]>([
    ["nothing bought", { valueUsd: null, pnlUsd: null, pnlPct: null, holdings: [] }],
    ["a large portfolio with unknown letters in a name", { valueUsd: 123_456_789.12, holdings: [{ symbol: "日本<&>VERYLONGSYMBOL", share: 1 }] }],
    ["more assets than the legend holds", { holdings: Array.from({ length: 30 }, (_, i) => ({ symbol: `T${i}`, share: 1 / 30 })) }],
    ["a loss", { pnlUsd: -12, pnlPct: -8 }],
  ])("is drawn for %s", (_what, over) => {
    const card: PortfolioCard = {
      paper: true,
      valueUsd: 100,
      pnlUsd: 1,
      pnlPct: 1,
      daily: Array(30).fill(0),
      holdings: [{ symbol: "BTC", share: 1 }],
      ...over,
    };
    const png = portfolioPicture(card);
    expect(read(png)).toMatchObject({ width: 1280, height: 600 });
    expect(png.length).toBeLessThan(1_000_000);
  });
});

describe("limits of a message", () => {
  it("counts what is seen, not the markup", () => {
    expect(visibleLength('<b>a &amp; b</b> <a href="https://x.example/very/long">tx</a>')).toBe(8);
  });

  it("a caption that is too long loses lines above its footer, never half a tag", () => {
    const long = `<b>Title</b>\n\n${Array.from({ length: 200 }, (_, i) => `• <b>line ${i}</b>`).join("\n")}\n\n<i>footer</i>`;
    const fit = fitCaption(long);
    expect(visibleLength(fit)).toBeLessThanOrEqual(CAPTION_MAX);
    expect(fit).toMatch(/^<b>Title<\/b>/);
    expect(fit).toMatch(/<i>footer<\/i>$/);
    expect(fit.match(/<b>/g)).toHaveLength(fit.match(/<\/b>/g)!.length);
    const wide = { symbol: "W".repeat(80), valueUsd: 1e12, putInUsd: 1e12, pnlPct: 1e12, stale: true, sold: false };
    const total = { valueUsd: 1e12, investedUsd: 1e12, pnlUsd: 1e12, pnlPct: 1e12, feesUsd: 1e12 };
    const s = portfolioScreen({ paper: true, total, stale: 60, skipped: 1e6, holdings: Array(60).fill(wide) }, NOW);
    expect(visibleLength(s.text)).toBeLessThanOrEqual(CAPTION_MAX);
  });

  it("a busy day fits one message and says how many lines it left out", () => {
    const line: JournalEntry = {
      kind: "deposit",
      at: NOW,
      amount: "1",
      symbol: "USDC",
      usdValue: 1,
      wallet: "W".repeat(40),
      txUrl: null,
      simulated: false,
      pending: false,
    };
    const totals = { deposits: 200, depositsUsd: 200, buys: 0, volumeUsd: 0, feesUsd: 0, failed: 0 };
    const show = { deposits: true, confirmations: true, failures: true };
    const text = dayCard({
      day: NOW,
      paper: false,
      totals,
      entries: Array(200).fill(line),
      running: null,
      show,
      summary: { ...totals, pnlUsd: 1, pnlPct: 1, stale: 1e6, skipped: 1e6 },
    });
    expect(visibleLength(text)).toBeLessThanOrEqual(4096);
    expect(text).toMatch(/… and \d+ earlier/);
    expect(text).toContain("Day before");
  });
});

describe("the mascot in a message", () => {
  it("stands in a tag around the plain emoji, which is what counts and what stays without Premium", () => {
    for (const [message, plain] of [
      [testMessage(NOW), "👋 Test message"],
      [vaultLockedMessage(NOW), "🔒 Vault locked"],
    ] as const) {
      expect(message.text).toMatch(/^<b><tg-emoji emoji-id="\d+">\p{Emoji}<\/tg-emoji> /u);
      expect(message.text.replace(/<[^>]*>/g, "").split("\n")[0]).toBe(plain);
    }
  });
});
