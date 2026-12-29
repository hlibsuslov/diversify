import { afterEach, describe, expect, it, vi } from "vitest";
import { NATIVE } from "@diversify/shared";
import { HELD, sendWorld, type SendChain } from "./send-world.ts";

/**
 * A send of four tokens and all of the coin, with the process killed before and after every write it makes: after a signature is stored,
 * after it is marked as sent, between two assets. Whatever the moment, the next life ends the send as if nothing had happened.
 */

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * On Solana two shared transactions and the coin's; on an EVM chain one for each. `kills`: both sides of each write of the engine; the last
 * ones find the send already done. `gasRises`: how many times as much gas costs once the send is queued.
 */
const CASES: { chain: SendChain; tokens: number; kills: number; gasRises: bigint }[] = [
  { chain: "solana", tokens: 7, kills: 90, gasRises: 1n },
  { chain: "bsc", tokens: 3, kills: 70, gasRises: 1n },
  { chain: "bsc", tokens: 3, kills: 80, gasRises: 3n },
];
const STEP = 10;

describe.each(CASES)("a send killed at any write, $chain, gas times $gasRises", ({ chain, tokens, kills, gasRises }) => {
  it.each(Array.from({ length: kills / STEP }, (_, i) => i * STEP + 1))(
    "from write %i on",
    async (from) => {
      for (let n = from; n < from + STEP; n++) {
        const w = await sendWorld({ chain, tokens, gasRises });
        try {
          const lives = w.killAt(n);
          const { status } = await w.send();
          expect(status).toBe(200);
          const group = await w.finish();
          const context = `killed at write ${n}`;
          expect(group.counts, context).toMatchObject({ total: tokens + 1, confirmed: tokens + 1 });
          for (const token of w.node.tokens) {
            // One transaction ever moved it, and all of it arrived.
            expect(w.node.sent.filter((t) => t.moves.some((m) => m.asset === token)).length, context).toBe(1);
            expect(w.node.received.get(token), context).toBe(HELD);
            expect(w.node.held.get(token), context).toBe(0n);
          }
          expect(w.node.sent.filter((t) => t.moves.some((m) => m.asset === NATIVE)).length, context).toBe(1);
          expect(new Set(w.node.sent.flatMap((t) => t.moves.map((m) => m.to))), context).toEqual(new Set([w.node.recipient]));
          if (chain === "solana") expect(w.node.held.get(NATIVE), context).toBe(0n);
          expect(w.node.unpaid, context).toBe(0);
          if (n === kills) expect(lives()).toBe(1);
          if (n < 35) expect(lives(), context).toBe(2);
        } finally {
          await w.close();
          vi.restoreAllMocks();
        }
      }
    },
    60_000,
  );
});
