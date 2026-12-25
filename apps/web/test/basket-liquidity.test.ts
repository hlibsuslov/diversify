/** The basket editor's liquidity: which rows are looked at and at what size, the batch to start from, and the one line a row may carry. */
import { beforeEach, describe, expect, it } from "vitest";
import { CASH, KEYLESS_SLOW_FROM, keylessBuildSeconds, MAX_BASKET_ITEMS, type LiquidityAdvice, type Strategy } from "@diversify/shared";
import { adviceText, batchLimit, DEFAULT_BATCH_USD, parseBatch, rowAdvice, rowTokens, typicalBatchUsd } from "../src/features/baskets/basket-liquidity.ts";
import type { WeightRow } from "../src/features/baskets/weight-math.ts";
import { solanaTokens } from "../src/features/baskets/basket-notes.tsx";
import {
  asksToMeasure,
  liquidityPollMs,
  liquidityTokens,
  lookupChunks,
  lookupState,
  measurementEnded,
  type LiquidityView,
} from "../src/hooks/use-liquidity.ts";
import { setLocale, TRANSLATORS } from "../src/lib/i18n/core.ts";

const t = TRANSLATORS.en;
const A = "0x68749665ff8d2d112fa859aa293f07a622782f38";
const B = "0x45804880de22913dafe09f4980848ece6ecbaf78";

const row = (token: string, bps: number): WeightRow => ({ token, bps, pinned: 0 });

const step = (usd: number, costPct: number | null) => ({ usd, costPct, status: costPct === null ? "INSUFFICIENT_LIQUIDITY" : "TRADABLE" });
const profile = (token: string, over: Partial<LiquidityView> = {}): LiquidityView => ({
  chain: "ethereum",
  token,
  checkedAt: "2026-12-17T10:00:00.000Z",
  stale: false,
  steps: [step(10, 0.35), step(100, 0.45), step(1_000, 1.2), step(10_000, null)],
  comfortableUsd: 100,
  limitUsd: 1_000,
  limitPct: 1.5,
  testedUpToUsd: 10_000,
  grade: "ok",
  buyUsd: 100,
  buyCostPct: 0.45,
  marketMaker: false,
  poolsUsd: null,
  volume24hUsd: null,
  queued: false,
  wait: null,
  ...over,
});

beforeEach(() => setLocale("en"));

describe("rows to look at", () => {
  it("looks at each token row at its share of the batch, and skips the stablecoin share, an empty row and the native coin", () => {
    const rows = [row(A, 5_000), row(B, 2_500), row(CASH, 2_000), row("", 500), row("native", 0)];
    expect(rowTokens("ethereum", rows, 200)).toEqual([
      { chain: "ethereum", address: A, buyUsd: 100 },
      { chain: "ethereum", address: B, buyUsd: 50 },
    ]);
  });

  it("looks at a row on another chain there, not on the basket's", () => {
    const rows: WeightRow[] = [row(A, 5_000), { ...row(B, 5_000), chain: "solana" }];
    expect(rowTokens("ethereum", rows, 100)).toEqual([
      { chain: "ethereum", address: A, buyUsd: 50 },
      { chain: "solana", address: B, buyUsd: 50 },
    ]);
  });

  it("sends each token once, a buy size to the cent, and no size for a row at 0%", () => {
    const sent = liquidityTokens([
      { chain: "ethereum", address: A, buyUsd: 33.3333 },
      { chain: "ethereum", address: A.toUpperCase().replace("0X", "0x"), buyUsd: 5 },
      { chain: "ethereum", address: B, buyUsd: 0 },
    ]);
    expect(sent).toEqual([
      { chain: "ethereum", address: A, buyUsd: 33.33 },
      { chain: "ethereum", address: B },
    ]);
  });

  it("asks about a whole basket's tokens and no more", () => {
    const many = Array.from({ length: 75 }, (_, i) => ({ chain: "ethereum" as const, address: `0x${String(i).padStart(40, "0")}` }));
    expect(liquidityTokens(many)).toHaveLength(MAX_BASKET_ITEMS);
  });
});

describe("polling", () => {
  it("looks again every 30 s while anything waits, and stops when nothing does", () => {
    expect(liquidityPollMs({ profiles: [profile(A), profile(B, { queued: true })], pending: 1 })).toBe(30_000);
    expect(liquidityPollMs({ profiles: [profile(A), profile(B)], pending: 0 })).toBe(false);
    expect(liquidityPollMs(undefined)).toBe(false);
  });

  it("doesn't poll for tomorrow's budget; a token that got no place in the queue is asked for again once the queue is free", () => {
    const budget = profile(A, { queued: true, wait: { why: "budget", until: "2026-12-18T00:00:00.000Z" } });
    const full = profile(B, { wait: { why: "queue_full", until: null } });
    expect(liquidityPollMs({ profiles: [budget], pending: 1 })).toBe(false);
    expect(liquidityPollMs({ profiles: [profile(A), full], pending: 0 })).toBe(30_000);
    expect(asksToMeasure(undefined)).toBe(true);
    expect(asksToMeasure({ profiles: [profile(A), profile(B)], pending: 0 })).toBe(false);
    expect(asksToMeasure({ profiles: [profile(A, { queued: true }), full], pending: 1 })).toBe(false);
    expect(asksToMeasure({ profiles: [profile(A), full], pending: 0 })).toBe(true);
  });

  it("a measurement ended: one waited, by the last answer or by the placement's, and none does now", () => {
    const answer = (queued: boolean) => ({ profiles: [profile(A, { queued })], pending: 0 });
    expect(measurementEnded(answer(true), answer(false))).toBe(true);
    expect(measurementEnded(answer(true), answer(true))).toBe(false);
    // Measured between the placement's answer and the first look: the placement is asked again, once.
    expect(measurementEnded(undefined, answer(false), [`ethereum:${A}`])).toBe(true);
    expect(measurementEnded(answer(false), answer(false), [`ethereum:${A}`])).toBe(false);
    expect(measurementEnded(undefined, answer(false))).toBe(false);
  });
});

describe("typical batch", () => {
  const strategy = (over: Record<string, unknown>) =>
    ({ allocation: { mode: "basket", basketId: "b1" }, schedule: { mode: "per_deposit" }, minBatchUsd: null, ...over }) as unknown as Strategy;

  it("starts at $100 when no strategy says more, and for a basket not saved yet", () => {
    expect(typicalBatchUsd([], "b1")).toBe(DEFAULT_BATCH_USD);
    expect(typicalBatchUsd([strategy({ minBatchUsd: 500 })], undefined)).toBe(DEFAULT_BATCH_USD);
    expect(typicalBatchUsd([strategy({})], "b1")).toBe(DEFAULT_BATCH_USD);
  });

  it("takes the largest smallest-batch among the strategies that buy this basket, rotations included", () => {
    const list = [
      strategy({ minBatchUsd: 250 }),
      strategy({ schedule: { mode: "threshold", minBatchUsd: 400 } }),
      strategy({ allocation: { mode: "rotation", period: "week", basketIds: ["b2", "b1"] }, minBatchUsd: 300 }),
      strategy({ allocation: { mode: "basket", basketId: "other" }, minBatchUsd: 9_000 }),
    ];
    expect(typicalBatchUsd(list, "b1")).toBe(400);
  });

  it("prefers a batch the engine works out when it is the larger one", () => {
    expect(typicalBatchUsd([strategy({ minBatchUsd: 250 })], "b1", [180, 640])).toBe(640);
    expect(typicalBatchUsd([strategy({ minBatchUsd: 250 })], "b1", [180])).toBe(250);
    expect(typicalBatchUsd([], "b1", [75])).toBe(75);
  });

  it("reads what is typed, with a comma too, and nothing else", () => {
    expect(parseBatch("250")).toBe(250);
    expect(parseBatch(" 12,5 ")).toBe(12.5);
    for (const text of ["", "  ", "0", "-5", "abc"]) expect(parseBatch(text)).toBeNull();
  });
});

describe("advice per row", () => {
  const rows = [row(A, 5_000), row(B, 5_000)];
  const at = (batch: number | null, map: Record<string, LiquidityView | undefined>) => rowAdvice(rows, (token) => map[token], batch);

  it("is quiet while the batch is not a number", () => {
    expect(at(null, { [A]: profile(A), [B]: profile(B) }).size).toBe(0);
  });

  it("is quiet for a row within the comfortable size", () => {
    expect(at(100, { [A]: profile(A), [B]: profile(B) }).size).toBe(0);
  });

  it("says a buy above the comfortable size, with that size", () => {
    expect(at(1_000, { [A]: profile(A), [B]: profile(B, { comfortableUsd: 1_000 }) }).get(A)).toEqual({
      token: A,
      code: "above_comfortable",
      buyUsd: 500,
      boundUsd: 100,
    });
  });

  it("says a buy the token can't take at all", () => {
    expect(at(20_000, { [A]: profile(A), [B]: profile(B) }).get(A)).toEqual({ token: A, code: "above_limit", buyUsd: 10_000, boundUsd: 100 });
  });

  it("keeps the advice of a measured token while it is measured again", () => {
    expect(at(20_000, { [A]: profile(A, { queued: true }), [B]: profile(B) }).get(A)?.code).toBe("above_limit");
  });

  it("says nothing about a token not measured, or measured long ago", () => {
    const advice = at(20_000, { [A]: undefined, [B]: profile(B, { queued: true, steps: [], grade: "unknown" }) });
    expect(advice.size).toBe(0);
    expect(at(20_000, { [A]: profile(A, { stale: true, grade: "unknown" }), [B]: profile(B, { steps: [], grade: "unknown" }) }).size).toBe(0);
  });

  it("speaks of the network fee when the panel knows the smallest buy", () => {
    const advice = rowAdvice(
      rows,
      (token) => profile(token),
      100,
      () => 80,
    );
    expect(advice.get(A)).toEqual({ token: A, code: "below_fee_minimum", buyUsd: 50, boundUsd: 80 });
  });
});

describe("advice for rows on two chains", () => {
  it("keys a row on another chain by its chain, so the same address on two chains is two rows", () => {
    const rows: WeightRow[] = [row(A, 5_000), { ...row(A, 5_000), chain: "bsc" }];
    const asked: (string | undefined)[] = [];
    const advice = rowAdvice(
      rows,
      (token, chain) => {
        asked.push(chain);
        return chain === "bsc" ? profile(token, { limitPct: 0.1 }) : profile(token);
      },
      100,
    );
    expect(asked).toEqual([undefined, "bsc"]);
    expect([...advice.keys()]).toEqual([`bsc:${A}`]);
  });
});

describe("advice text", () => {
  const advice = (over: Partial<LiquidityAdvice>): LiquidityAdvice => ({ token: A, code: "above_comfortable", buyUsd: 500, boundUsd: 100, ...over });

  it("names the buy and the comfortable size", () => {
    expect(adviceText(advice({}), t, false)).toBe("One buy ≈ $500, comfortable up to $100: buy more often or cap one buy");
  });

  it("says so when no tested size is comfortable, and claims no cost", () => {
    expect(adviceText(advice({ boundUsd: null }), t, false)).toBe("One buy ≈ $500 isn't comfortable at any tested size: buy more often or cap one buy");
  });

  it("offers another issuer only when the row has one", () => {
    const over = advice({ code: "above_limit", buyUsd: 5_000, boundUsd: 1_000 });
    expect(adviceText(over, t, false)).toBe("Can't take $5K per buy: lower its weight");
    expect(adviceText(over, t, true)).toBe("Can't take $5K per buy: lower its weight or add another issuer");
  });

  it("names the smallest buy the network fee allows", () => {
    expect(adviceText(advice({ code: "below_fee_minimum", buyUsd: 4, boundUsd: 10 }), t, false)).toBe("One buy ≈ $4: network fees need $10+: buy less often");
  });
});

describe("a picker's liquidity lookup (issue #65)", () => {
  const addr = (i: number) => `0x${i.toString(16).padStart(40, "0")}`;
  it("asks a request's limit at a time, each token once, with no buy size", () => {
    const tokens = Array.from({ length: 135 }, (_, i) => ({ chain: "bsc" as const, address: addr(i % 130) }));
    const chunks = lookupChunks(tokens);
    expect(chunks.map((c) => c.length)).toEqual([60, 60, 10]);
    expect(chunks.flat().every((c) => c.buyUsd === undefined)).toBe(true);
  });
  it("reads a token's state from its request: waiting, failed or answered", () => {
    const chunks = lookupChunks([
      { chain: "bsc", address: A },
      { chain: "bsc", address: B },
    ]);
    expect(lookupState(chunks, [{ isPending: true, isError: false }], "bsc", A)).toBe("loading");
    expect(lookupState(chunks, [{ isPending: false, isError: true }], "bsc", B)).toBe("failed");
    expect(lookupState(chunks, [{ isPending: false, isError: false }], "bsc", A)).toBe("ready");
    // A token no request asked about is not claimed either way.
    expect(lookupState(chunks, [{ isPending: false, isError: false }], "bsc", addr(7))).toBe("failed");
  });
});

describe("what limits the batch", () => {
  const rows = [row(A, 8_000), row(B, 2_000)];
  const limit = (a: Partial<LiquidityView> | null, b: Partial<LiquidityView> | null) =>
    batchLimit(rows, (token) => ((token === A ? a : b) as LiquidityView | null) ?? undefined, 100);
  const comfy = (usd: number, tested = 10_000) => ({ stale: false, grade: "ok" as const, comfortableUsd: usd, testedUpToUsd: tested });

  it("the token that runs out first, by its weight", () => {
    // $1,000 at 80% is a $1,250 batch; $100 at 20% is a $500 one.
    expect(limit(comfy(1_000), comfy(100))).toEqual({ kind: "upTo", row: rows[1], batchUsd: 500, atMax: false });
    expect(limit(comfy(10_000), comfy(10_000))).toEqual({ kind: "upTo", row: rows[0], batchUsd: 12_500, atMax: true });
  });

  it("a token that doesn't fill comes before one that costs too much, and no figure is given while one isn't measured", () => {
    expect(limit({ stale: false, grade: "thin", comfortableUsd: null }, { stale: false, grade: "none", comfortableUsd: null })).toMatchObject({
      kind: "over",
      row: rows[1],
      severity: "limit",
    });
    expect(limit({ stale: false, grade: "thin", comfortableUsd: null }, comfy(100))).toMatchObject({ kind: "over", row: rows[0], severity: "comfort" });
    // A closed market is no verdict on the batch: it is said as such, after what is one.
    const closed = { stale: false, grade: "closed" as const, comfortableUsd: null };
    expect(limit(comfy(1_000), closed)).toMatchObject({ kind: "over", row: rows[1], severity: "closed" });
    expect(limit(closed, { stale: false, grade: "thin", comfortableUsd: null })).toMatchObject({ row: rows[1], severity: "comfort" });
    expect(limit(comfy(1_000), null)).toEqual({ kind: "unmeasured", count: 1 });
    expect(limit(comfy(1_000), { ...comfy(100), stale: true })).toEqual({ kind: "unmeasured", count: 1 });
  });
});

describe("a wide basket without a Jupiter key", () => {
  it("counts the tokens on Solana, whichever chain the basket is on, without the stablecoin share and empty rows", () => {
    const row = (token: string, chain?: "solana" | "bsc"): WeightRow => ({ token, bps: 100, pinned: 0, ...(chain ? { chain } : {}) });
    const rows = [row("So1"), row("So2"), row(A, "bsc"), row(CASH), row("")];
    expect(solanaTokens("solana", rows)).toBe(2);
    expect(solanaTokens("bsc", [row(A), row("So1", "solana")])).toBe(1);
  });
  it("waits for Jupiter's keyless pace: nothing for five buys, 31.5 s for 20, 52.5 s for 30", () => {
    expect([5, KEYLESS_SLOW_FROM, 30].map(keylessBuildSeconds)).toEqual([0, 31.5, 52.5]);
  });
});
