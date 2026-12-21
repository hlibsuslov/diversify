import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainKey } from "@diversify/shared";
import type { ChainRegistry } from "../../src/chains/registry.ts";
import type { UiMultiplier } from "../../src/chains/types.ts";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { EventBus } from "../../src/engine/events.ts";
import { TokenCatalog } from "../../src/tokens/catalog.ts";
import { json, mockFetch } from "./mockFetch.ts";

const MINT = "k18WJUULWheRkSpSquYGdNNmtuE2Vbw1hpuUi92ondo";
const EVM = "0x00000000000000000000000000000000000000d0";
const HOUR = 3_600_000;
const LONG_AGO = Date.parse("2026-11-01T01:04:00Z");

let store: Store;
let catalog: TokenCatalog;
/** What the mint says; an Error fails the read. */
let mint: UiMultiplier | null | Error;
const settled = (ratio: number, at = LONG_AGO): UiMultiplier => ({ current: ratio, next: ratio, at });
const shares = async (chain: ChainKey = "solana", address = MINT, opts = {}) => (await catalog.stockReference(chain, address, opts))?.unitsPerToken ?? null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-16T15:00:00Z")); // a Wednesday, 10:00 in New York
  store = new Store(openDb(":memory:"));
  const getUiMultiplier = async () => {
    if (mint instanceof Error) throw mint;
    return mint;
  };
  const chains = { get: (c: ChainKey) => (c === "solana" ? { getUiMultiplier } : {}) } as unknown as ChainRegistry;
  catalog = new TokenCatalog(store, chains, new EventBus(store));
  for (const [chain, address, decimals] of [
    ["solana", MINT, 9],
    ["ethereum", EVM, 18],
  ] as const) {
    store.upsertTokenSeed({ chain, address, symbol: "SPYon", name: "SPY", decimals, logoUrl: null, source: "ondo", verified: true, tags: [] });
    store.setTokenStock(chain, address, {
      provider: "ondo",
      ticker: "SPY",
      isin: null,
      halted: false,
      multiplier: null,
      referencePriceUsd: null,
      referenceAt: null,
    });
  }
  mockFetch((url) => (url.includes("/price-data") ? json({ quote: 732.51 }) : json({}, 404)));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("shares per Ondo token (ADR 0010)", () => {
  it("is the mint's multiplier on Solana, a reverse split's part of a share included, and 1 on EVM", async () => {
    mint = settled(1.011785);
    expect(await shares()).toBe(1.011785);
    expect(store.getToken("solana", MINT)?.stock?.multiplier).toBe(1.011785); // what the panel shows the premium by
    expect(await shares("ethereum", EVM)).toBe(1);
    store.setKv(`refratio:solana:${MINT}`, null);
    mint = settled(0.1017);
    expect(await shares()).toBe(0.1017);
  });

  it("falls back to one share when the mint can't be read or says something absurd, and keeps a known part of a share", async () => {
    mint = settled(1.011785);
    await shares();
    for (const broken of [new Error("rpc down"), null, settled(1000)]) {
      mint = broken;
      const at = Date.now();
      const read = await shares();
      if (read === null) vi.setSystemTime(at + 25 * HOUR); // an absurd figure is a change too: it waits first
      expect(read ?? (await shares())).toBe(1);
    }
    store.setKv(`refratio:solana:${MINT}`, null);
    store.setKv(`refaction:solana:${MINT}`, null);
    mint = settled(0.1017);
    await shares();
    mint = new Error("rpc down");
    expect(await shares()).toBe(0.1017);
  });

  it("waits two hours around a dividend, announced or found, and a day after a split", async () => {
    const start = Date.now();
    mint = { current: 1.01, next: 1.02, at: start + HOUR };
    expect(await shares()).toBeNull();
    expect(catalog.referenceFailure("solana", MINT)).toMatchObject({ code: "corporate_action", untilMs: start + 3 * HOUR });
    vi.setSystemTime(start + HOUR);
    mint = settled(1.02, start + HOUR); // applied
    expect(await shares()).toBeNull();
    vi.setSystemTime(start + 3 * HOUR + 1);
    expect(await shares()).toBe(1.02);

    mint = settled(10.2, Date.now()); // a 10:1 split nobody announced
    expect(await shares()).toBeNull();
    expect(catalog.referenceFailure("solana", MINT)?.untilMs).toBe(Date.now() + 24 * HOUR);
    vi.setSystemTime(Date.now() + 24 * HOUR + 1);
    expect(await shares()).toBe(10.2);
  });

  it("the first reading after an upgrade waits too when the mint was changed a moment ago", async () => {
    mint = settled(10, Date.now() - 3 * HOUR);
    expect(await shares()).toBeNull();
    mint = settled(10, Date.now() - 3 * HOUR);
    vi.setSystemTime(Date.now() + 22 * HOUR);
    expect(await shares()).toBe(10);
  });

  it("never sets a last close from before a split against the new share count", async () => {
    vi.setSystemTime(new Date("2026-12-18T15:00:00Z")); // Friday, in session
    mint = settled(1);
    expect(await shares()).toBe(1);
    mint = settled(10, Date.parse("2026-12-19T01:04:00Z"));
    vi.setSystemTime(new Date("2026-12-20T15:00:00Z")); // Sunday: more than a day later, the close is still Friday's
    const weekend = { allowLastClose: true, policy: "TWENTY_FOUR_SEVEN_VERIFIED" };
    expect(await shares("solana", MINT, weekend)).toBeNull();
    expect(catalog.referenceFailure("solana", MINT)?.code).toBe("corporate_action");
    vi.setSystemTime(new Date("2026-12-21T14:00:00Z")); // Monday before the open: a current price again, over a day after the split
    expect(await shares("solana", MINT, weekend)).toBe(10);
  });

  it("an announced change leaves the last close usable until it applies", async () => {
    vi.setSystemTime(new Date("2026-12-18T15:00:00Z")); // Friday, in session
    mint = settled(1.01);
    await shares();
    vi.setSystemTime(new Date("2026-12-19T15:00:00Z")); // Saturday
    mint = { current: 1.01, next: 1.02, at: Date.now() + 240 * HOUR };
    expect(await shares("solana", MINT, { allowLastClose: true, policy: "TWENTY_FOUR_SEVEN_VERIFIED" })).toBe(1.01);
  });

  it("counts the wait from the mint's own time, unless that time can't be the change's", async () => {
    mint = settled(1.01);
    await shares();
    vi.setSystemTime(Date.now() + 7 * 24 * HOUR);
    mint = settled(1.02, Date.now() - 5 * 24 * HOUR); // a dividend five days ago, first check since
    expect(await shares()).toBe(1.02);
    vi.setSystemTime(Date.now() + HOUR);
    mint = settled(1.03, LONG_AGO); // changed after the last reading, dated before it
    expect(await shares()).toBeNull();
  });

  it("a later announcement doesn't end the wait after a split, and a cancelled one stops blocking", async () => {
    const start = Date.now();
    mint = settled(1);
    await shares();
    mint = settled(10, start);
    expect(await shares()).toBeNull();
    mint = { current: 10, next: 10.1, at: start + 48 * HOUR };
    vi.setSystemTime(start + HOUR);
    expect(await shares()).toBeNull();
    vi.setSystemTime(start + 47 * HOUR);
    expect(await shares()).toBeNull(); // the announced one is near
    mint = settled(10, start);
    expect(await shares()).toBe(10);
  });
});
