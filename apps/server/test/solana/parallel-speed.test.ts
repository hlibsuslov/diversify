import { appendFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runBatch, type SpeedOptions } from "./speed-world.ts";

/**
 * How long a batch takes from its deposit's credit to the last token delivered, on a simulated clock (ADR 0015). Jupiter answers in
 * 250 ms, the node in 60 ms; `landsAfterMs` is what the chain takes.
 */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A healthy chain: 1 to 2 s. */
const healthy = (n: number) => 1_000 + ((n * 370) % 1_000);

describe("a batch with its delivery", () => {
  const cases: [string, SpeedOptions, number][] = [
    ["4 buys, no key", { keyed: false, buys: 4, limits: true, landsAfterMs: healthy }, 10],
    ["4 buys, no key, production's slow chain", { keyed: false, buys: 4, limits: true }, 15],
    ["15 buys, no key: Jupiter builds 5 swaps in 10 s", { keyed: false, buys: 15, limits: true, landsAfterMs: healthy }, 40],
    ["15 buys, no key, production's slow chain", { keyed: false, buys: 15, limits: true }, 50],
    ["15 buys, a free key", { keyed: true, buys: 15, limits: true, freeKey: true, landsAfterMs: healthy }, 20],
    ["15 buys, a free key, production's slow chain", { keyed: true, buys: 15, limits: true, freeKey: true }, 30],
  ];
  for (const [name, options, limit] of cases)
    it(name, async () => {
      const before = await runBatch({ ...options, together: false });
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      const r = await runBatch({ ...options, together: true });
      if (process.env.SPEED_OUT)
        appendFileSync(
          process.env.SPEED_OUT,
          `${name}: ${before.seconds.toFixed(1)} s -> ${r.seconds.toFixed(1)} s; sent ${before.sent.length} -> ${r.sent.length}; refused ${r.jupiterRefused}; RPC peak ${r.rpcPeak.all} (${r.rpcPeak.method})\n`,
        );
      expect(r.confirmed).toBe(options.buys * 2);
      // Builds asked for side by side may meet the edge of a window; a refused one is asked for again.
      expect(r.jupiterRefused).toBeLessThanOrEqual(3);
      expect(r.seconds).toBeLessThan(before.seconds);
      expect(r.seconds).toBeLessThan(limit);
      // One public endpoint takes 100 requests in 10 s, 40 of one method; what is over goes to the pool's next node.
      expect(r.rpcPeak.all).toBeLessThan(160);
      expect(r.rpcPeak.method).toBeLessThan(40);
    }, 120_000);
});

describe("20 buys over production's endpoints, with three wallets scanned beside them", () => {
  // Both nodes a little tighter than documented. Before 2026-12-23: 45 to 62 s to the last buy (48 to 74 s with shared forwards).
  for (const [sweep, bought, delivered] of [
    [false, 40, 110],
    [true, 40, 45],
  ] as const)
    it(`${sweep ? "shared" : "single"} forwards`, async () => {
      const r = await runBatch({
        keyed: true,
        buys: 20,
        limits: true,
        freeKey: true,
        together: true,
        sweep,
        nodes: { accounts: 25, ownPerSecond: 8, publicPerSecond: 3 },
        landsAfterMs: healthy,
      });
      const said = `bought ${r.boughtSeconds} s, delivered ${r.seconds} s, unsent ${r.longestUnsent} s, ${JSON.stringify(r.byNode)}`;
      if (process.env.SPEED_OUT) appendFileSync(process.env.SPEED_OUT, `production's endpoints, sweep ${sweep}: ${said}\n`);
      expect(r.confirmed).toBe(40);
      expect(r.boughtSeconds, said).toBeLessThan(bought);
      expect(r.seconds, said).toBeLessThan(delivered);
      // A signed transaction's blockhash lives about a minute.
      expect(r.longestUnsent, said).toBeLessThan(5);
    }, 120_000);
});
