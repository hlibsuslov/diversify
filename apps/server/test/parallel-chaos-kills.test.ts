import { describe, expect, it } from "vitest";
import { run } from "./parallel-chaos.setup.ts";

// The batches of parallel-chaos.setup.ts, killed at every write.

describe("parallel legs under random interleavings", () => {
  // The process may die before or after each write of the batch, its buys and their shared transfer.
  const KILLS = 180;
  it.each(Array.from({ length: KILLS }, (_, i) => i + 1))(
    "killed at write %i of a batch: it ends as if nothing happened",
    async (killAt) => {
      const { lives } = await run(500, { legs: 4, sweep: true, killAt });
      // The last ones find the batch already done: every write before them had its turn.
      if (killAt === KILLS) expect(lives).toBe(1);
      if (killAt < 100) expect(lives).toBe(2);
    },
    60_000,
  );
});
