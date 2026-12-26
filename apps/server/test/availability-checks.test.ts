import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AvailabilityCheck,
  LIQUIDITY_LADDER_USD,
  liquidityCapUsd,
  liquidityProfile,
  placementQuote,
  TokenQuery,
  tradabilitySummary,
  type AvailabilityDepth,
} from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type App, createApp } from "../src/app.ts";
import { JupiterError } from "../src/chains/solana/jupiter.ts";
import { loadConfig } from "../src/config.ts";
import { CHECK_WAIT_MS, FRESH_CHECK_MS, MAX_CHECKS, MAX_KEY_CHECKS, TooManyChecksError } from "../src/engine/availability-checks.ts";
import { KEY_AHEAD_MS, LOOKED_SHARE, MEASURE_BUDGET, MeasureBudget } from "../src/engine/liquidity-budget.ts";
import { saveMeasurement, storedRecord } from "../src/engine/measurements.ts";
import { assessTradability, lastTradability } from "../src/engine/tradability.ts";
import { COIN, ONDO, type PacedVenue, pacedVenue, SOL_USDC, STOCK, storedLadder, timed, useVenue } from "./support/paced-venue.ts";

// A person's check of one token, against a venue paced as the real one, under fake time.

const START = new Date("2026-12-16T15:00:00Z"); // 10:00 in New York: the regular session
const noRoute = () => new JupiterError("Jupiter quote failed (HTTP 400): No routes found", 400, "NO_ROUTES_FOUND");
const rateLimit = () => new JupiterError("Jupiter rate limit reached (HTTP 429)", 429, null);

let dir: string;
let app: App;
let venue: PacedVenue;

function setVenue(mode?: "keyless" | "windows"): void {
  venue = pacedVenue(mode);
  useVenue(app, venue);
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-checks-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  const { venues } = app.store.getSettings();
  app.store.updateSettings({ venues: { ...venues, jupiterOrder: { ...venues.jupiterOrder, enabled: true } } });
  vi.useFakeTimers({ now: START });
  setVenue();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const asked = (token: string, depth: AvailabilityDepth = "quick") => ({ chain: "solana" as const, token, depth });
const ends = (c: AvailabilityCheck) => c.state !== "waiting" && c.state !== "running";
/** Clicks, and reads the check until it ends. */
const check = (token: string, depth: AvailabilityDepth = "quick") =>
  timed(async () => {
    let c = app.checks.start(asked(token, depth));
    while (!ends(c)) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      c = app.checks.view(asked(token, depth));
    }
    return c;
  });
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
/** A real buy is due from now on, until the returned function is called. */
function buyRuns(): () => void {
  const due = vi.spyOn(app.store, "executionsByStatus").mockReturnValue([{ status: "quoted" }] as never);
  return () => due.mockRestore();
}

describe("what a check costs", () => {
  it.each([
    ["a coin", COIN, 2, 3],
    ["a stock", STOCK, 2, 3],
    ["a stock its own venue fills", ONDO, 4, 6],
  ])("a quick check of %s takes %3$s requests and a few seconds, at the slowest pace too", async (_name, token, requests, seconds) => {
    // The pool route of an Ondo token has no use: its market makers fill it.
    if (token === ONDO) venue.refuse = ({ group, to }) => (group === "quote" && to === ONDO ? noRoute() : null);
    for (const mode of ["keyless", "windows"] as const) {
      const { refuse } = venue;
      setVenue(mode);
      venue.refuse = refuse;
      saveMeasurement(app.store, "solana", token, null);
      await later(FRESH_CHECK_MS);
      const { value, seconds: took } = await check(token);
      expect(value).toMatchObject({ state: "done", wait: null, availability: { status: "available_now", canBuy: true, canSell: true, fromUsd: 5 } });
      expect(venue.requests.length).toBeLessThanOrEqual(requests);
      expect(took).toBeLessThanOrEqual(mode === "windows" ? 2 : seconds);
    }
  });

  it("the full ladder is four sizes, each readable as soon as it is answered", async () => {
    app.checks.start(asked(COIN, "full"));
    const seen: number[] = [];
    let c = app.checks.view(asked(COIN, "full"));
    while (!ends(c)) {
      await later(100);
      c = app.checks.view(asked(COIN, "full"));
      if (c.state === "running" && c.steps.length !== seen.at(-1)) seen.push(c.steps.length);
    }
    expect(seen).toEqual([0, 1, 2, 3]);
    expect(c.state).toBe("done");
    expect(lastTradability(app.store, "solana", COIN)!.sizes.map((s) => s.usd)).toEqual([...LIQUIDITY_LADDER_USD]);
  });

  it("judges its size as the whole assessment does", async () => {
    const verdict = (s: { status: string; roundTripCostPct: number | null } | undefined) => [s?.status, s?.roundTripCostPct];
    const cases: [string, PacedVenue["refuse"], number][] = [
      [COIN, () => null, 0.999],
      [COIN, () => null, 0.9],
      [STOCK, ({ group }) => (group === "quote" ? noRoute() : null), 0.999],
      [STOCK, ({ from }) => (from === STOCK ? noRoute() : null), 0.999],
      [ONDO, ({ group, to }) => (group === "quote" && to === ONDO ? noRoute() : null), 0.999],
      [ONDO, ({ group }) => (group === "order" ? new JupiterError("Trading is not available outside of market hours", 400, null) : noRoute()), 0.999],
    ];
    for (const [token, refuse, keeps] of cases) {
      Object.assign(venue, { refuse, keeps });
      saveMeasurement(app.store, "solana", token, null);
      await later(FRESH_CHECK_MS);
      const whole = (await timed(() => assessTradability(app, { chain: "solana", token, sizesUsd: [5] }))).value.sizes[0];
      const status = tradabilitySummary(storedRecord(app.store, "solana", token))!.status;
      saveMeasurement(app.store, "solana", token, null);
      const quick = (await check(token)).value;
      expect(verdict(storedRecord(app.store, "solana", token)?.quick)).toEqual(verdict(whole));
      expect(quick.availability?.status).toBe(status);
    }
  });

  it("the stablecoin quotes are paid with is checked against the chain's other one", async () => {
    app.store.upsertTokenSeed({
      chain: "solana",
      address: SOL_USDC,
      symbol: "USDC",
      name: "USDC",
      decimals: 6,
      logoUrl: null,
      source: "test",
      verified: true,
      tags: [],
    });
    expect((await check(SOL_USDC)).value.availability?.status).toBe("available_now");
  });
});

describe("what is stored survives", () => {
  it("a five-size profile stays as it is under a quick check, whatever the check says", async () => {
    const before = storedLadder(COIN, ago(3));
    const read = () => {
      const t = lastTradability(app.store, "solana", COIN);
      const { quick: _quick, ...measured } = t!;
      return {
        measured,
        profile: liquidityProfile("solana", COIN, t, { now: new Date(START).toISOString() }),
        placed: placementQuote(t, 5),
        cap: liquidityCapUsd(t, 5_000, 0.05, new Date(START).toISOString()),
      };
    };
    saveMeasurement(app.store, "solana", COIN, before);
    const was = read();
    expect(was.measured).toEqual(before);
    expect((await check(COIN)).value.availability).toMatchObject({ status: "available_now", fromUsd: 5, maxTradableUsd: 10_000 });
    expect(read()).toEqual(was);

    await later(FRESH_CHECK_MS);
    venue.refuse = noRoute;
    // The older sizes filled, and the token can't be bought now: that is what the list says.
    expect((await check(COIN)).value.availability).toMatchObject({ status: "insufficient_liquidity", canBuy: false, maxTradableUsd: null });
    expect(read()).toEqual(was);
  });

  it("a venue that doesn't answer erases neither the measurement nor the last quick check", async () => {
    saveMeasurement(app.store, "solana", COIN, storedLadder(COIN, ago(3)));
    await check(COIN);
    const stored = storedRecord(app.store, "solana", COIN);
    await later(FRESH_CHECK_MS);
    venue.refuse = rateLimit;
    const { value } = await check(COIN);
    expect(value).toMatchObject({ state: "failed", wait: null, availability: { status: "available_now" } });
    expect(storedRecord(app.store, "solana", COIN)).toEqual(stored);
    await check(COIN, "full");
    await timed(() => assessTradability(app, { chain: "solana", token: COIN }));
    expect(storedRecord(app.store, "solana", COIN)).toEqual(stored);
  });

  it("half an answer is none: bought, but nobody said what selling it back gives", async () => {
    venue.refuse = ({ from }) => (from === COIN ? rateLimit() : null);
    expect((await check(COIN)).value).toMatchObject({ state: "failed", availability: null });
  });

  it("an assessment of some sizes keeps the others less than a day old, each with its own time", async () => {
    saveMeasurement(app.store, "solana", COIN, storedLadder(COIN, ago(3)));
    await timed(() => assessTradability(app, { chain: "solana", token: COIN, sizesUsd: [1, 10] }));
    const t = lastTradability(app.store, "solana", COIN)!;
    expect(t.sizes.map((s) => s.usd)).toEqual([1, 10, 100, 500, 1_000, 10_000]);
    expect(t.sizes.map((s) => s.checkedAt === new Date(START.getTime() - 3 * 3_600_000).toISOString())).toEqual([false, false, true, true, true, true]);
    expect(t.maxTradableUsd).toBe(10_000);

    // One the venue doesn't answer keeps what it was, and a small size that doesn't fill takes no larger one with it.
    venue.refuse = ({ amountIn }) => (amountIn === 1_000_000n ? noRoute() : amountIn === 10_000_000n ? rateLimit() : null);
    await timed(() => assessTradability(app, { chain: "solana", token: COIN, sizesUsd: [1, 10] }));
    expect(lastTradability(app.store, "solana", COIN)!.sizes.map((s) => [s.usd, s.status])).toEqual([
      [1, "NO_BUY_ROUTE"],
      ...[10, 100, 500, 1_000, 10_000].map((usd) => [usd, "TRADABLE"]),
    ]);
  });

  it("sizes over a day old don't make a new assessment look old", async () => {
    saveMeasurement(app.store, "solana", COIN, storedLadder(COIN, ago(30)));
    await timed(() => assessTradability(app, { chain: "solana", token: COIN }));
    const t = lastTradability(app.store, "solana", COIN)!;
    expect(t.sizes.map((s) => s.usd)).toEqual([1, 10, 100]);
    expect(Date.parse(t.checkedAt)).toBeGreaterThanOrEqual(START.getTime());
  });

  it("the measuring queue keeps the quick check, and a quick check is no measurement to it", async () => {
    await check(COIN);
    expect(lastTradability(app.store, "solana", COIN)).toBeNull();
    expect(app.liquidity.enqueue({ chain: "solana", address: COIN })).toBe("queued");
    const quick = storedRecord(app.store, "solana", COIN)!.quick;
    // The check spent the pace: the queue behind it waits its turn.
    await later((2 / MEASURE_BUDGET.jupiter.keyless.perMin) * 60_000);
    vi.spyOn(app.catalog, "refreshMarket").mockResolvedValue(undefined as never);
    await timed(() => app.liquidity.step());
    expect(lastTradability(app.store, "solana", COIN)!.sizes).toHaveLength(LIQUIDITY_LADDER_USD.length);
    expect(storedRecord(app.store, "solana", COIN)!.quick).toEqual(quick);
  });

  it("a full check keeps all it was told, whatever an older failure of a smaller size says", async () => {
    saveMeasurement(app.store, "solana", COIN, storedLadder(COIN, ago(3)));
    venue.refuse = ({ amountIn }) => (amountIn === 1_000_000n ? noRoute() : null);
    await timed(() => assessTradability(app, { chain: "solana", token: COIN, sizesUsd: [1] }));
    await later(60_000);
    expect((await check(COIN, "full")).value.state).toBe("done");
    const t = lastTradability(app.store, "solana", COIN)!;
    expect(t.sizes.filter((s) => LIQUIDITY_LADDER_USD.includes(s.usd as never)).map((s) => s.status)).toEqual(LIQUIDITY_LADDER_USD.map(() => "TRADABLE"));
    expect(placementQuote(t, 5)?.status).toBe("TRADABLE");
  });

  it("a size that stopped filling takes the older larger ones with it", async () => {
    saveMeasurement(app.store, "solana", COIN, storedLadder(COIN, ago(3)));
    venue.refuse = ({ amountIn }) => (amountIn >= 100_000_000n && amountIn < 1_000_000_000n ? noRoute() : null);
    await check(COIN, "full");
    expect(lastTradability(app.store, "solana", COIN)!.sizes.map((s) => [s.usd, s.status])).toEqual([
      [10, "TRADABLE"],
      [100, "NO_BUY_ROUTE"],
    ]);
  });

  it("the queue doesn't put an old measurement over a check that ended while it was quoting", async () => {
    const old = storedLadder(COIN, ago(31));
    saveMeasurement(app.store, "solana", COIN, old);
    vi.spyOn(app.catalog, "refreshMarket").mockResolvedValue(undefined as never);
    for (const answers of [false, true]) {
      await later(20 * 60_000); // past the pace and the pause after a failure
      const newer = storedLadder(COIN, new Date(Date.now() + 5 * 60_000).toISOString(), 0.3);
      saveMeasurement(app.store, "solana", COIN, old);
      app.liquidity.enqueue({ chain: "solana", address: COIN });
      const sent = venue.requests.length;
      venue.refuse = () => {
        saveMeasurement(app.store, "solana", COIN, newer);
        return answers ? null : rateLimit();
      };
      await timed(() => app.liquidity.step());
      expect(venue.requests.length).toBeGreaterThan(sent);
      const t = lastTradability(app.store, "solana", COIN)!;
      expect(t.sizes.map((s) => s.checkedAt)).toEqual(newer.sizes.map((s) => s.checkedAt));
    }
  });

  it("a new measurement is dated by its own answers, not by a smaller size kept from before", async () => {
    saveMeasurement(app.store, "solana", COIN, storedLadder(COIN, ago(20), 0.1, [5]));
    venue.refuse = noRoute;
    await check(COIN);
    await later(FRESH_CHECK_MS);
    venue.refuse = () => null;
    const { value } = await check(COIN, "full");
    expect(value.availability?.status).toBe("available_now");
    expect(Date.parse(value.availability!.checkedAt)).toBeGreaterThan(START.getTime() + FRESH_CHECK_MS);
  });

  it("the list's filters read a quick check like any other", async () => {
    await check(COIN);
    const found = (q: object) => app.store.queryTokens(TokenQuery.parse({ chain: "solana", limit: 50, ...q })).items.map((t) => t.address);
    expect(found({ tradingStatus: "available_now" })).toEqual([COIN]);
    expect(found({ tradingStatus: "not_checked" })).not.toContain(COIN);
    expect(found({ availableForUsd: 5 })).toEqual([COIN]);
  });
});

describe("one check for everyone who asks", () => {
  it("clicks on a token share its check, and an answer minutes old is given again without a request", async () => {
    const first = app.checks.start(asked(COIN));
    expect(first).toMatchObject({ state: "running", availability: null });
    for (let i = 0; i < 5; i++) app.checks.start(asked(COIN));
    await check(COIN);
    expect(venue.requests).toHaveLength(2);

    await later(FRESH_CHECK_MS - 10_000);
    expect(app.checks.start(asked(COIN)).state).toBe("done");
    expect(venue.requests).toHaveLength(2);
    await later(10_000);
    expect(app.checks.view(asked(COIN)).state).toBe("idle");
    expect(app.checks.start(asked(COIN)).state).toBe("running");
  });

  it("a ladder just measured answers a quick check, and is not measured again", async () => {
    await check(COIN, "full");
    const sent = venue.requests.length;
    expect(app.checks.start(asked(COIN)).state).toBe("done");
    expect(app.checks.start(asked(COIN, "full")).state).toBe("done");
    expect(venue.requests).toHaveLength(sent);
  });

  it("different tokens take turns, and a script can't pile them up", async () => {
    const tokens = Array.from({ length: MAX_CHECKS + 1 }, (_, i) => `C${"1".repeat(41)}${String.fromCharCode(65 + i)}`);
    for (const address of tokens)
      app.store.upsertTokenSeed({ chain: "solana", address, symbol: "T", name: "T", decimals: 6, logoUrl: null, source: "test", verified: true, tags: [] });
    const states = tokens.slice(0, MAX_CHECKS).map((t) => app.checks.start(asked(t)).state);
    expect(states.filter((s) => s === "running")).toHaveLength(3);
    expect(() => app.checks.start(asked(tokens[MAX_CHECKS]!))).toThrow(TooManyChecksError);
    await later(3 * 60_000);
    expect(tokens.slice(0, MAX_CHECKS).map((t) => app.checks.view(asked(t)).state)).toEqual(Array(MAX_CHECKS).fill("done"));
  });
});

describe("API keys and the owner", () => {
  const seed = (n: number) =>
    Array.from({ length: n }, (_, i) => {
      const address = `C${"1".repeat(41)}${String.fromCharCode(65 + i)}`;
      app.store.upsertTokenSeed({ chain: "solana", address, symbol: "T", name: "T", decimals: 6, logoUrl: null, source: "test", verified: true, tags: [] });
      return address;
    });

  it("keys can't take every place, and the owner's check goes before theirs", async () => {
    const tokens = seed(MAX_KEY_CHECKS + 2);
    for (const t of tokens.slice(0, MAX_KEY_CHECKS)) app.checks.start(asked(t), true);
    expect(() => app.checks.start(asked(tokens[MAX_KEY_CHECKS]!), true)).toThrow(TooManyChecksError);
    const own = tokens[MAX_KEY_CHECKS + 1]!;
    app.checks.start(asked(own));
    while (app.checks.view(asked(own)).state !== "done") await later(100);
    expect(app.checks.view(asked(tokens[MAX_KEY_CHECKS - 1]!)).state).toBe("waiting");
  });

  it("a key waits for the pace earlier than the owner", () => {
    const budget = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    budget.spend("jupiter", (KEY_AHEAD_MS / 60_000 + 1) * MEASURE_BUDGET.jupiter.keyless.perMin, START.getTime());
    expect(app.checks.start(asked(STOCK), true)).toMatchObject({ state: "waiting", wait: { why: "budget" } });
    expect(app.checks.start(asked(COIN)).state).toBe("running");
  });

  it("clicks never hold up what is about to be bought, and give way to it", () => {
    const budget = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    const now = START.getTime();
    budget.spend("jupiter", 90, now, { click: true });
    expect(budget.waitMs("jupiter", 12, now, { ownPace: true })).toBe(0);
    expect(budget.waitMs("jupiter", 12, now)).toBe(10 * 60_000);
    budget.spend("jupiter", 9, now);
    expect(budget.waitMs("jupiter", 12, now, { ownPace: true })).toBe(60_000);
    expect(budget.waitMs("jupiter", 12, now)).toBe(11 * 60_000);
  });
});

describe("a check that has to wait says why", () => {
  it("for a buy: nothing is asked while one is due, and it goes on after it", async () => {
    const bought = buyRuns();
    expect(app.checks.start(asked(COIN))).toMatchObject({ state: "waiting", wait: { why: "buys", until: null } });
    await later(60_000);
    expect(app.checks.view(asked(COIN))).toMatchObject({ state: "waiting", wait: { why: "buys" } });
    expect(venue.requests).toHaveLength(0);
    bought();
    expect((await check(COIN)).value.state).toBe("done");
  });

  it("a buy that goes on for minutes ends the check, still with no request", async () => {
    buyRuns();
    const { value, seconds } = await check(COIN);
    expect(value).toMatchObject({ state: "failed", wait: { why: "buys" } });
    expect(seconds).toBeLessThanOrEqual(CHECK_WAIT_MS / 1_000 + 1);
    expect(venue.requests).toHaveLength(0);
  });

  it("for the day's budget: refused at once, with the time it opens again", async () => {
    const budget = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    budget.spend("jupiter", MEASURE_BUDGET.jupiter.keyless.perDay * LOOKED_SHARE - 1, START.getTime());
    const c = app.checks.start(asked(COIN));
    expect(c).toMatchObject({ state: "failed", wait: { why: "budget", until: "2026-12-17T00:00:00.000Z" } });
    expect(venue.requests).toHaveLength(0);
  });

  it("runs ahead of the measuring queue's pace, and the queue waits the longer for it", async () => {
    const budget = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    budget.spend("jupiter", 30, START.getTime()); // a stock's ladder has just been measured
    const wait = budget.waitMs("jupiter", 1, Date.now());
    expect((await check(COIN)).seconds).toBeLessThanOrEqual(3);
    expect(budget.waitMs("jupiter", 1, START.getTime())).toBeGreaterThan(wait);
    expect(budget.usedToday("jupiter", Date.now())).toBe(32);
  });

  it("the average still holds: past ten minutes ahead of the pace a check waits for it", async () => {
    const budget = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    budget.spend("jupiter", 9 * 11, START.getTime());
    expect(app.checks.start(asked(COIN))).toMatchObject({ state: "waiting", wait: { why: "budget", until: "2026-12-16T15:01:00.000Z" } });
    expect((await check(COIN)).seconds).toBeGreaterThan(59);
  });
});
