import { appendFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runEvmBatch } from "./speed-world.ts";

/**
 * How long a batch takes on an EVM chain from its deposit's credit to the last buy confirmed, on a simulated clock: one node that answers
 * in 100 ms, transactions that land with the next block. An EVM wallet makes one buy at a time (nonces). Asking for the simulation and its
 * gas at once was tried on 2026-12-24: 0.2 s of 24.5 s for 15 buys on BNB Smart Chain, the rest went into waiting for the next block, and
 * the node got 23 requests in its busiest second instead of 19. Not taken.
 */
const RPC_MS = 100;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const median = (list: number[]) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;

describe("a batch of buys", () => {
  for (const [chain, buys, limit, requests] of [
    ["bsc", 4, 9, 101],
    ["bsc", 15, 27, 340],
    ["ethereum", 4, 65, 195],
  ] as const)
    it(`${buys} on ${chain}`, async () => {
      const r = await runEvmBatch({ chain, buys, rpcMs: RPC_MS });
      const of = (field: "quote" | "simulate" | "sign" | "send" | "confirm" | "tick" | "total") => median(r.buys.map((b) => b[field]));
      const said = `${r.seconds} s, ${r.requests} requests, ${r.peak} in a second; a buy: quote ${of("quote")}, simulate ${of("simulate")}, sign ${of("sign")}, send ${of("send")}, confirm ${of("confirm")}, tick ${of("tick")}, total ${of("total")} ms`;
      if (process.env.SPEED_OUT) appendFileSync(process.env.SPEED_OUT, `${buys} on ${chain}: ${said}\n`);
      expect(r.buys).toHaveLength(buys);
      // One approval for all of them, by the first.
      expect(r.sent).toEqual(["approve", ...Array.from({ length: buys }, () => "swap")]);
      expect(r.seconds, said).toBeLessThan(limit);
      expect(r.requests, said).toBeLessThanOrEqual(requests);
      expect(r.peak, said).toBeLessThanOrEqual(19);
    }, 60_000);
});
