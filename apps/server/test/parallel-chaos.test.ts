import { describe, expect, it } from "vitest";
import { run } from "./parallel-chaos.setup.ts";

// The runs with a process killed at every write are in parallel-chaos-kills.test.ts: files of their own run side by side.

describe("parallel legs under random interleavings", () => {
  const seeds = Array.from({ length: Number(process.env.CHAOS_SEEDS ?? 16) }, (_, i) => i + 1);
  /** Seen over all seeds: the runs do what they are about. */
  const seen = { peak: 0, widest: 0, lives: 0 };
  const note = (r: { peak: number; widest: number; lives: number }) => {
    seen.peak = Math.max(seen.peak, r.peak);
    seen.widest = Math.max(seen.widest, r.widest);
    seen.lives = Math.max(seen.lives, r.lives);
  };
  // 69: one of the few that have four buys in the network at once.
  it.each([...seeds, 69])(
    "seed %i: the money adds up and nothing is signed twice",
    async (seed) => {
      note(await run(seed, { legs: [4, 5, 8, 10][seed % 4]!, short: seed % 5 === 0 }));
    },
    60_000,
  );
  it.each(seeds)(
    "seed %i, forwards sharing transactions: the same, and each token leaves once",
    async (seed) => {
      note(await run(seed + 100, { legs: [4, 8, 10][seed % 3]!, short: seed % 7 === 0, sweep: true, oneByOne: seed % 4 === 0 }));
    },
    60_000,
  );
  // Seed 5 froze: signed and unsent buys, and an older one on a short wallet that waited for them (wallet-work.ts).
  it.each([1, 2, 5, 10])(
    "seed %i, restarted with both settings off: it still ends",
    async (seed) => {
      await run(seed + 5000, { legs: [4, 8, 10][seed % 3]!, short: seed % 5 === 0, sweep: true, offLater: true });
    },
    60_000,
  );
  it.each([1, 2, 7])(
    "seed %i, while the owner locks the vault, disables the wallet and edits the address book: the same",
    async (seed) => {
      await run(seed + 1000, { legs: [4, 8, 10][seed % 3]!, short: seed % 7 === 0, sweep: true, owner: true });
    },
    60_000,
  );
  it("the runs above had four buys and six tokens in flight, and were killed", () => {
    expect(seen).toMatchObject({ peak: 4, widest: 6 });
    expect(seen.lives).toBeGreaterThan(2);
  });
});
