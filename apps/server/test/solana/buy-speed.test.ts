import { appendFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runBatch, type SpeedResult } from "./speed-world.ts";

/** How much a batch asks Jupiter for, and how long it takes: 16 buys, each forwarded, on a simulated clock (docs/design/buy-speed.md). */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;
const line = (name: string, r: SpeedResult, buys: number) =>
  `${name}: ${r.seconds.toFixed(0)} s, Jupiter ${JSON.stringify(r.jupiter)} = ${(r.jupiterTotal / buys).toFixed(2)} per buy; per buy total ${(median(r.buyTimes.map((t) => t.total)) / 1000).toFixed(1)} s, pacing ${(median(r.buyTimes.map((t) => t.pacing)) / 1000).toFixed(1)}, tick ${(median(r.buyTimes.map((t) => t.tick)) / 1000).toFixed(1)}; forward total ${(median(r.forwardTimes.map((t) => t.total)) / 1000).toFixed(1)}, tick ${(median(r.forwardTimes.map((t) => t.tick)) / 1000).toFixed(1)}; RPC ${r.rpcTotal}, peak per 10 s ${r.rpcPeak.all} (one method ${r.rpcPeak.method})`;

describe("a batch of 16 buys and their forwards", () => {
  for (const keyed of [false, true])
    for (const busy of [false, true])
      it(`${keyed ? "with a Jupiter key (1.1 s)" : "without a key (2.1 s)"}${busy ? ", with kept money and old analyses" : ""}`, async () => {
        const r = await runBatch({ keyed, buys: 16, ...(busy ? { kept: true, analysedHoursAgo: 30 } : {}) });
        if (process.env.SPEED_OUT) appendFileSync(process.env.SPEED_OUT, `${line(`${keyed ? "keyed" : "keyless"}${busy ? " busy" : ""}`, r, 16)}\n`);
        expect(r.confirmed).toBe(32);
        // A quote and a build per buy, and a fee estimate (two requests) per 30 s of the batch (docs/design/buy-speed.md).
        expect(r.jupiterTotal).toBeLessThanOrEqual(16 * 2 + 2 * Math.ceil(r.seconds / 30));
        expect(r.jupiter.order ?? 0).toBe(0);
        // A public endpoint's limits: 100 requests in 10 s, 40 of one method.
        expect(r.rpcPeak.all).toBeLessThan(100);
        expect(r.rpcPeak.method).toBeLessThan(40);
      }, 120_000);

  it("follows the limits Jupiter names: buys hardly wait for a turn, and none is refused", async () => {
    const r = await runBatch({ keyed: false, buys: 16, limits: true });
    if (process.env.SPEED_OUT) appendFileSync(process.env.SPEED_OUT, `${line("keyless, limits named", r, 16)}; refused ${r.jupiterRefused}\n`);
    expect(r.confirmed).toBe(32);
    expect(r.jupiterRefused).toBe(0);
    expect(median(r.buyTimes.map((t) => t.pacing))).toBeLessThan(300);
  }, 120_000);

  it("leaves room for the deposit scan on one small endpoint (10 requests a second)", async () => {
    const r = await runBatch({ keyed: true, buys: 16, scan: { accounts: 22, nodePerSecond: 10 } });
    const said = `${r.seconds} s, ${r.scans} scans, ${r.longestWithoutScan} s without one, ${r.limited} of ${r.rpcTotal} refused`;
    if (process.env.SPEED_OUT) appendFileSync(process.env.SPEED_OUT, `scan beside it: ${said}\n`);
    expect(r.confirmed).toBe(32);
    expect(r.limited, said).toBeLessThanOrEqual(3);
    expect(r.longestWithoutScan, said).toBeLessThan(30);
    expect(r.seconds, said).toBeLessThan(230);
  }, 120_000);

  it("asks for no second quote on a slow Jupiter: the fee is estimated before the quote, not while it ages", async () => {
    const r = await runBatch({ keyed: false, buys: 6, jupiterMs: 3_000 });
    expect(r.confirmed).toBe(12);
    // The estimate takes as many quotes as builds; the rest is one quote per buy.
    expect(r.jupiter.quote).toBe(r.jupiter.swap);
  }, 120_000);
});
