import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_GAS_WAIT_HOURS } from "@diversify/shared";
import type { ChainRegistry } from "../src/chains/registry.ts";
import { openDb } from "../src/db/db.ts";
import { Store } from "../src/db/store.ts";
import {
  type GasSample,
  gasAdvice,
  gasAdviceFor,
  gasSamples,
  gasStanding,
  gasWait,
  MAX_GAS_SAMPLES,
  recordBaseFees,
  withSample,
} from "../src/engine/gas-history.ts";

/**
 * Ethereum block headers, every 100th block for 14 days to 2026-12-24 23:44 UTC (publicnode RPC): [block, unix seconds, base fee in
 * gwei, gas used, gas limit]. The advice is worded from the last 7 days of such samples.
 */
const HEADERS = (JSON.parse(readFileSync(new URL("./fixtures/gas/ethereum-base-fee-2026-12-24.json", import.meta.url), "utf8")) as number[][])
  .map(([, at, gwei]) => [at, gwei] as GasSample)
  .sort((a, b) => a[0] - b[0]);
const upTo = (iso: string): GasSample[] => HEADERS.filter(([t]) => t <= Date.parse(iso) / 1000);
const at = (samples: GasSample[]): number => samples.at(-1)![0];

describe("where the base fee stands in its last 7 days", () => {
  it("the afternoon of 2026-12-23 is in the dearest quarter, and the samples show which hours are dear", () => {
    const samples = upTo("2026-12-23T15:00:00Z");
    const standing = gasStanding(samples, at(samples))!;
    expect(standing.dear).toBe(true);
    expect(standing.gwei).toBeGreaterThan(standing.medianGwei);
    // 13:00 to 18:00 UTC against the other hours: about three times (the module's header).
    expect(standing.dearHoursRatio).toBeGreaterThan(2);
    expect(standing.dearHoursRatio).toBeLessThan(5);
  });

  it("the night after is not, and nothing is advised", () => {
    const samples = upTo("2026-12-24T03:00:00Z");
    expect(gasStanding(samples, at(samples))!.dear).toBe(false);
    expect(gasAdviceFor("ethereum", samples, at(samples), false)).toBeNull();
  });

  it("says nothing on less than a day of samples, or when the last reading is old", () => {
    const samples = upTo("2026-12-23T15:00:00Z");
    expect(gasStanding(samples.slice(-30), at(samples))).toBeNull();
    expect(gasStanding(samples, at(samples) + 3600)).toBeNull();
    expect(gasStanding([], 1)).toBeNull();
  });

  it("flat fees name no hours", () => {
    const flat: GasSample[] = Array.from({ length: 300 }, (_, i) => [1_800_000_000 + i * 600, i === 299 ? 2 : 1]);
    const standing = gasStanding(flat, at(flat))!;
    expect(standing).toMatchObject({ dear: true, dearHoursRatio: null });
    expect(gasAdviceFor("ethereum", flat, at(flat), false)!.nextAction).toMatch(/^Nothing has to be done/);
  });
});

describe("the advice", () => {
  const samples = upTo("2026-12-23T15:00:00Z");

  it("names the fee, the usual fee and a calendar outside the dear hours; nothing in it waits", () => {
    const advice = gasAdviceFor("ethereum", samples, at(samples), false)!;
    expect(advice.message).toMatch(/^The network fee on ethereum is in the dearest quarter of the last 7 days: [\d.]+ gwei now, [\d.]+ as a rule\./);
    expect(advice.nextAction).toMatch(/13:00-18:00 UTC was [\d.]+ times that of the other hours: a calendar schedule with run times outside them/);
    expect(advice.baseFeeGwei).toBeGreaterThan(advice.medianGwei);
  });

  it("a strategy on a calendar already is told about its run times, not to get a calendar", () => {
    expect(gasAdviceFor("ethereum", samples, at(samples), true)!.nextAction).toMatch(/: run times outside them/);
  });
});

describe("the samples kept", () => {
  it("one per 10 minutes, never more than 7 days of them", () => {
    let kept: GasSample[] = [];
    for (let i = 0; i < 3 * MAX_GAS_SAMPLES; i++) kept = withSample(kept, 1_800_000_000 + i * 300, 1 + (i % 7));
    expect(kept).toHaveLength(MAX_GAS_SAMPLES);
    expect(at(kept) - kept[0]![0]).toBeLessThan(7 * 86_400);
    for (let i = 1; i < kept.length; i++) expect(kept[i]![0] - kept[i - 1]![0]).toBeGreaterThanOrEqual(600);
    // After a gap (the server was off) the old samples stay in the list and out of the window that is read.
    const later = withSample(kept, at(kept) + 8 * 86_400, 3);
    expect(later).toHaveLength(MAX_GAS_SAMPLES);
    expect(gasStanding(later, at(later))).toBeNull();
    // A reading of nothing is not a sample.
    expect(withSample(kept, at(kept) + 600, 0)).toBe(kept);
  });

  it("keeps recording, and its history, after one reading stamped in the future", () => {
    const now = 1_800_000_000;
    let samples: GasSample[] = [];
    for (let t = now - 2 * 86_400; t < now; t += 600) samples = withSample(samples, t, 0.1);
    const before = samples.length;
    samples = withSample(samples, now + 30 * 86_400, 0.1); // the host's clock ran a month ahead for one reading
    expect(samples).toHaveLength(before + 1);
    for (let t = now + 600; t <= now + 86_400; t += 600) samples = withSample(samples, t, 0.1);
    expect(samples).toHaveLength(before + 144);
    expect(samples.every(([t]) => t <= now + 86_400)).toBe(true);
    expect(gasStanding(samples, now + 86_400)).not.toBeNull();
  });

  it("leaves out a reading stamped before many samples it holds: that clock is the wrong one", () => {
    let samples: GasSample[] = [];
    for (let i = 0; i < 100; i++) samples = withSample(samples, 1_800_000_000 + i * 600, 1);
    expect(withSample(samples, 1_800_000_000 - 30 * 86_400, 1)).toBe(samples);
  });

  describe("in the database", () => {
    let dir: string;
    let store: Store;
    let read: { wei: bigint; at: number } | null;
    let asked: number;
    const chains = {
      enabled: (chain: string) => chain === "ethereum",
      get: () => ({ lastBaseFee: () => (asked++, read) }),
    } as unknown as ChainRegistry;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "diversify-gas-"));
      store = new Store(openDb(join(dir, "db.sqlite")));
      read = null;
      asked = 0;
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("keeps what the driver read last, once, and survives a restart", () => {
      recordBaseFees(store, chains);
      expect(gasSamples(store, "ethereum")).toEqual([]);
      read = { wei: 250_000_000n, at: 1_800_000_000_000 };
      recordBaseFees(store, chains);
      recordBaseFees(store, chains);
      read = { wei: 300_000_000n, at: 1_800_000_300_000 };
      recordBaseFees(store, chains);
      read = { wei: 90_000_000n, at: 1_800_000_600_000 };
      recordBaseFees(store, chains);
      expect(asked).toBe(5);
      const reopened = new Store(openDb(join(dir, "db.sqlite")));
      expect(gasSamples(reopened, "ethereum")).toEqual([
        [1_800_000_000, 0.25],
        [1_800_000_600, 0.09],
      ]);
    });

    it("advises a strategy only for the chains it buys on", () => {
      const samples = upTo("2026-12-23T15:00:00Z");
      store.setKv("gasHistory:ethereum", samples.slice(-MAX_GAS_SAMPLES));
      const now = at(samples) * 1000;
      expect(gasAdvice(store, ["bsc", "ethereum"], false, now).map((a) => a.chain)).toEqual(["ethereum"]);
      expect(gasAdvice(store, ["bsc", "solana"], false, now)).toEqual([]);
    });
  });
});

// ADR 0025: a batch may wait, for up to 12 hours, while the base fee is above the median of the last 7 days.
describe("whether a batch waits for a cheaper fee", () => {
  const H = 3_600_000;
  const dear = upTo("2026-12-23T15:00:00Z");
  const nowOf = (samples: GasSample[]) => at(samples) * 1000;

  it("waits in the dear afternoon, until 12 hours after it was due, and says the fee it buys at", () => {
    const now = nowOf(dear);
    const w = gasWait(dear, { now, since: now, maxHours: 12 })!;
    expect(w.until).toBe(now + 12 * H);
    expect(w.gwei).toBeGreaterThan(w.lineGwei);
    expect(w.lineGwei).toBe(gasStanding(dear, at(dear))!.medianGwei);
  });

  it("does not wait at or under the median", () => {
    const night = upTo("2026-12-24T03:00:00Z");
    expect(gasStanding(night, at(night))!.gwei).toBeLessThanOrEqual(gasStanding(night, at(night))!.medianGwei);
    expect(gasWait(night, { now: nowOf(night), since: nowOf(night), maxHours: 12 })).toBeNull();
  });

  it("does not wait without a day of samples, without any, or on a reading older than half an hour", () => {
    const now = nowOf(dear);
    expect(gasWait([], { now, since: now, maxHours: 12 })).toBeNull();
    expect(gasWait(dear.slice(-50), { now, since: now, maxHours: 12 })).toBeNull();
    expect(gasWait(dear, { now: now + H, since: now + H, maxHours: 12 })).toBeNull();
  });

  it("three readings, two of them two days old, are not a day of samples: it takes readings from 24 different hours", () => {
    const now = Date.now();
    const s0 = Math.floor(now / 1000);
    const hourly = (hours: number): GasSample[] => Array.from({ length: hours }, (_, h) => [s0 - 2 * 86_400 + h * 3600, 0.05]);
    expect(
      gasWait(
        [
          [s0 - 2 * 86_400, 0.05],
          [s0 - 2 * 86_400 + 600, 0.05],
          [s0, 0.5],
        ],
        { now, since: now, maxHours: 12 },
      ),
    ).toBeNull();
    expect(gasWait([...hourly(22), [s0, 0.5]], { now, since: now, maxHours: 12 })).toBeNull();
    expect(gasWait([...hourly(23), [s0, 0.5]], { now, since: now, maxHours: 12 })).toMatchObject({ gwei: 0.5, lineGwei: 0.05 });
  });

  it("ends when its time is up, whatever the fee, and is never longer than 12 hours", () => {
    const now = nowOf(dear);
    expect(gasWait(dear, { now, since: now - 12 * H, maxHours: 12 })).toBeNull();
    expect(gasWait(dear, { now, since: now - 3 * H, maxHours: 3 })).toBeNull();
    expect(gasWait(dear, { now, since: now - 2 * H, maxHours: 3 })!.until).toBe(now + H);
    expect(MAX_GAS_WAIT_HOURS).toBe(12);
    expect(gasWait(dear, { now, since: now, maxHours: 72 })!.until).toBe(now + 12 * H);
    expect(gasWait(dear, { now, since: now, maxHours: 0 })).toBeNull();
  });

  it("ends no later than the moment it is given (a market that closes), and not at all when that has passed", () => {
    const now = nowOf(dear);
    expect(gasWait(dear, { now, since: now, maxHours: 12, latest: now + 2 * H })!.until).toBe(now + 2 * H);
    expect(gasWait(dear, { now, since: now, maxHours: 12, latest: now })).toBeNull();
  });

  it("a newer reading of the driver decides, not the last sample kept", () => {
    const now = nowOf(dear) + 5 * 60_000;
    const cheap = { at: now, gwei: 0.01 };
    expect(gasWait(dear, { now, since: now, maxHours: 12 })).not.toBeNull();
    expect(gasWait(dear, { now, since: now, maxHours: 12, read: cheap })).toBeNull();
  });

  // The table of evm-cheaper-buys.md 4.4, on the 14 days of headers: a buy due at every sample of the second week, bought at the first
  // sample at or under the median of its last 7 days, or when its 12 hours are up.
  it("on the 14-day sample a wait of up to 12 hours pays about half of what buying at once does", () => {
    const start = HEADERS[0]![0] + 7 * 86_400;
    let atOnce = 0;
    let waited = 0;
    let n = 0;
    let longest = 0;
    const due = HEADERS.filter(([t], i) => t >= start && i % 3 === 0);
    for (const [t, gwei] of due) {
      const since = t * 1000;
      let paid = gwei;
      let end = t;
      for (const [later, fee] of HEADERS) {
        if (later < t) continue;
        paid = fee;
        end = later;
        const window = HEADERS.filter(([x]) => x <= later && x > later - 7 * 86_400);
        if (!gasWait(window, { now: later * 1000, since, maxHours: 12 })) break;
      }
      atOnce += gwei;
      waited += paid;
      longest = Math.max(longest, end - t);
      n++;
    }
    expect(n).toBeGreaterThan(100);
    // Measured: 0.52 of the base fee paid at once, over the 168 hourly buys of the second week (the design's 0.43 counted every sample of
    // both weeks against the week before each).
    expect(waited / atOnce).toBeLessThan(0.55);
    expect(waited / atOnce).toBeGreaterThan(0.4);
    // Never held past its 12 hours, by more than the gap between two samples.
    expect(longest).toBeLessThan(12 * 3600 + 1800);
  });
});
