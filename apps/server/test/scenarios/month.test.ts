import { appendFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cellName, MODES, runCell, type Cell, type Row } from "./matrix.ts";

/**
 * The same deposit every day: do the weights converge, what does a month cost, and what is still waiting at its end. A share too small
 * to buy or to move is owed to its token or its lane and caught up on when it is large enough, so the distance between what was bought
 * and the basket's weights has to shrink. `SCENARIOS=full` runs 216 strategies for 30 days each (about 10 minutes); `SCENARIOS_OUT=<file>`
 * appends every row.
 */
const FULL = process.env.SCENARIOS === "full";
const OUT = process.env.SCENARIOS_OUT;

interface MonthRow extends Row {
  /** Largest distance from the weights after the deposits of `DAYS`, percentage points. */
  drift: Record<number, number>;
}
const DAYS = [1, 3, 10, 20, 30];

async function month(c: Cell): Promise<MonthRow> {
  const drift: Record<number, number> = {};
  const row = await runCell(c, async (w, n) => {
    if (DAYS.includes(n + 1)) drift[n + 1] = (await w.report()).maxDriftPp;
  }).catch((e: unknown) => {
    throw new Error(`${cellName(c)}: ${e instanceof Error ? e.message : String(e)}`);
  });
  const out = { ...row, drift };
  if (OUT) appendFileSync(OUT, `${JSON.stringify(out)}\n`);
  return out;
}

const base = { weights: "equal", moves: true, mode: "per_deposit" } as const;

describe("the same deposit every day", () => {
  it("$10 a day into 20 tokens: every token is bought, at 0.72% in costs, and the weights are within 3 points after 30 days", { timeout: 60_000 }, async () => {
    const r = await month({ chain: "bsc", coin: "USDT", usd: 10, tokens: 20, ...base, deposits: 30 });
    expect(r.tokensBought).toBe(20);
    expect(r.drift[1]).toBeGreaterThan(10); // the first $10 buys on BNB Smart Chain only
    // "auto" counts buys worth making (ADR 0024, 0034): Ethereum buys one token with each transfer, where it bought 4; BNB Smart Chain, whose
    // buys cost under a cent, all of its 6 a day. Transactions, costs and points off after 30 days: 390, 0.86% and 0.02 before ADR 0024;
    // 255, 0.48% and 3.0 before ADR 0034; now 375, 0.72% and 3.0.
    expect(r.buys.bsc).toBe(180);
    expect(r.drift[10]).toBeLessThan(9);
    expect(r.maxDriftPp).toBeLessThan(3.5);
    expect(r.boughtUsd / r.depositedUsd).toBeGreaterThan(0.95);
    expect(r.feePct).toBeLessThan(0.75);
    expect(r.txs).toBeLessThan(380);
  });

  it("$10 a day into 55 tokens: 49 are bought by day 20, in about 37 transactions a day, at 1.06% in costs", { timeout: 60_000 }, async () => {
    const r = await month({ chain: "solana", coin: "USDC", usd: 10, tokens: 55, ...base, deposits: 20 });
    // Ethereum's lane gets a transfer every fourth day and buys one of its 11 tokens with it (ADR 0024): 5 by day 20, each in its turn.
    expect(r.tokensBought).toBe(49);
    expect(r.buys.ethereum).toBe(5);
    expect(r.maxDriftPp).toBeLessThan(2.5);
    expect(r.boughtUsd / r.depositedUsd).toBeGreaterThan(0.95);
    // 27 Solana tokens are bought every day, $0.18 at a time (each worth making there); BNB Smart Chain buys 8 or 9 of its 17 a day.
    // Transactions and costs: 744 and 1.26% before ADR 0024; 607 and 0.69% before ADR 0034; now 730 and 1.06%.
    expect(r.txs / 20).toBeGreaterThan(30);
    expect(r.txs).toBeLessThan(740);
    expect(r.feePct).toBeLessThan(1.1);
  });

  it("$2 a day into 6 tokens: Ethereum's token is bought once in the month, when its sixth of the deposits is worth a transfer", {
    timeout: 60_000,
  }, async () => {
    const r = await month({ chain: "solana", coin: "USDC", usd: 2, tokens: 6, ...base, deposits: 30 });
    expect(r.tokensBought).toBe(6);
    // A sixth of $2 a day reaches the smallest transfer to Ethereum worth its fee (about $7.9 from Solana at a 0.5% limit) on day 24.
    expect(r.buys.ethereum).toBe(1);
    expect(r.waits["owed:size"]).toBeGreaterThanOrEqual(1);
    // What has come in since waits for the next one, with its figure.
    expect(r.owedUsd).toBeGreaterThan(1);
    expect(r.owedUsd).toBeLessThan(7.9);
  });

  it("a threshold of $25 a lane, $10 a day into 6 tokens: every lane buys in batches and every token is held after 30 days", { timeout: 60_000 }, async () => {
    const r = await month({ chain: "solana", coin: "USDC", usd: 10, tokens: 6, ...base, mode: "threshold", deposits: 30 });
    expect(r.tokensBought).toBe(6);
    expect(r.maxDriftPp).toBeLessThan(8);
    expect(r.txs).toBeLessThan(40);
  });
});

describe.skipIf(!FULL)("a month of every strategy (SCENARIOS=full)", () => {
  const cells: Cell[] = [];
  for (const usd of [2, 10, 50, 100])
    for (const tokens of [6, 20, 55])
      for (const weights of ["equal", "skewed"] as const)
        for (const land of [
          { chain: "solana", coin: "USDC" },
          { chain: "bsc", coin: "USDT" },
          { chain: "ethereum", coin: "USDC" },
        ] as const)
          for (const mode of MODES) cells.push({ ...land, usd, tokens, weights, moves: true, mode, deposits: 30 });

  it("216 strategies keep every invariant after each of 30 deposits", { timeout: 3_600_000 }, async () => {
    for (const c of cells) await month(c);
  });
});
