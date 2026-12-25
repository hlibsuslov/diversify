import { appendFileSync } from "node:fs";
import { MAX_BASKET_ITEMS } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { BASKETS, cellName, CHAINS, DEPOSITS, fullMatrix, MODES, runCell, type Cell, type Row } from "./matrix.ts";

/**
 * One basket over Solana, BNB Smart Chain and Ethereum, one deposit: what is bought, in how many transactions, for what share of the
 * deposit, and what waits and why (docs/research/2026-12-24-scenarios.md has the tables). Every run checks the invariants of
 * `checkInvariants` (world.ts): money conserved to the base unit, no credit spent twice, no buy over the fee limit, a reason for
 * whatever waits, balanced books.
 *
 * The default run is a cut through the matrix, about 20 s. `SCENARIOS=full` runs all 1,080 cells (about 4 minutes);
 * `SCENARIOS_OUT=<file>` appends every row as a line of JSON.
 */
const FULL = process.env.SCENARIOS === "full";
const OUT = process.env.SCENARIOS_OUT;

const LANDS: Pick<Cell, "chain" | "coin">[] = [
  { chain: "solana", coin: "USDC" },
  { chain: "bsc", coin: "USDT" },
  { chain: "ethereum", coin: "USDC" },
];
const base = { weights: "equal", moves: true, mode: "per_deposit" } as const;

/** Every landing chain x every deposit x every basket, each other dimension once around $100 into 20 tokens, and a full basket. */
function cut(): Cell[] {
  const out: Cell[] = [];
  for (const land of LANDS) for (const usd of DEPOSITS) for (const tokens of BASKETS) out.push({ ...land, usd, tokens, ...base });
  for (const chain of CHAINS) out.push({ chain, coin: chain === "bsc" ? "USDC" : "USDT", usd: 100, tokens: 20, ...base });
  for (const tokens of BASKETS) out.push({ ...LANDS[1]!, usd: 100, tokens, ...base, weights: "skewed" });
  for (const land of LANDS) out.push({ ...land, usd: 100, tokens: 20, ...base, moves: false });
  for (const mode of MODES.slice(1)) for (const usd of [10, 100]) out.push({ ...LANDS[1]!, usd, tokens: 20, ...base, mode });
  // A full basket (MAX_BASKET_ITEMS), from every chain.
  for (const land of LANDS) out.push({ ...land, usd: 200, tokens: MAX_BASKET_ITEMS, ...base });
  return out;
}

/** The mix of basketItems: of every ten tokens five are on Solana, three on BNB Smart Chain, two on Ethereum. */
const tokensOn = (tokens: number, chain: Cell["chain"]): number =>
  Array.from({ length: tokens }, (_, i) => ["solana", "bsc", "solana", "ethereum", "bsc", "solana", "bsc", "ethereum", "solana", "solana"][i % 10]).filter(
    (c) => c === chain,
  ).length;

/** What holds for every cell beside the invariants. */
function holds(r: Row): void {
  const name = cellName(r);
  const left = r.depositedUsd - r.boughtUsd - r.potUsd - r.owedUsd - r.inTransitUsd - r.moveCostUsd;
  // The provider's cut is in moveCostUsd together with the source chain's fee, which the coin never paid: the rest adds up.
  expect(Math.abs(left), `${name}: every dollar is bought, waiting or paid for the move`).toBeLessThan(r.transfers * 0.04 + 1e-6);
  expect(r.inTransitUsd, `${name}: nothing is left in transit`).toBe(0);
  // 2% per buy (the strategy's limit) and 0.5% per move (Settings › Cross-chain), each of its own amount.
  expect(r.feePct, `${name}: costs within the limits`).toBeLessThanOrEqual(2.5);
  if (r.potUsd + r.owedUsd > 0.01) expect(Object.keys(r.waits).length, `${name}: what waits says why`).toBeGreaterThan(0);
  if (!r.moves) {
    expect(r.transfers, `${name}: nothing moves with moves off`).toBe(0);
    for (const chain of CHAINS) if (chain !== r.chain) expect(r.buys[chain], `${name}: no buy on ${chain}`).toBe(0);
  }
}

async function run(cells: Cell[]): Promise<Row[]> {
  const rows: Row[] = [];
  for (const c of cells) {
    const r = await runCell(c).catch((e: unknown) => {
      throw new Error(`${cellName(c)}: ${e instanceof Error ? e.message : String(e)}`);
    });
    holds(r);
    rows.push(r);
    if (OUT) appendFileSync(OUT, `${JSON.stringify(r)}\n`);
  }
  return rows;
}

describe("one deposit into a basket over three chains", () => {
  let rows: Row[] = [];
  const row = (q: Partial<Cell>): Row => {
    const want = { ...LANDS[1]!, usd: 100, tokens: 20, ...base, ...q };
    const found = rows.find((r) => (Object.keys(want) as (keyof Cell)[]).every((k) => r[k] === want[k]));
    if (!found) throw new Error(`no such cell: ${JSON.stringify(want)}`);
    return found;
  };

  it("keeps every invariant in every cell of the cut", { timeout: 120_000 }, async () => {
    rows = await run(cut());
    expect(rows.length).toBe(61);
  });

  it("from $200 into a full basket, whichever chain it lands on: 53 buys worth making, two transfers, costs under 0.3%", () => {
    for (const land of LANDS) {
      const r = row({ ...land, usd: 200, tokens: MAX_BASKET_ITEMS });
      // Ethereum's $40 buys 5 of its 12 tokens: $3.33 a token is a buy within the limit and not one worth making (ADR 0024).
      expect([r.tokensBought, r.transfers, r.potUsd, r.owedUsd]).toEqual([53, 2, 0, 0]);
      expect(r.buys).toEqual({ solana: 30, bsc: 18, ethereum: 5 });
      expect(r.txs).toBeLessThanOrEqual(53 + 4);
      expect(r.feePct).toBeLessThan(0.3);
      expect(r.quotes).toBe(53);
    }
  });

  it("buys 46 of 55 tokens from $100, with two transfers and under 0.35% in costs; all 55 from $1,000", () => {
    for (const land of LANDS) {
      const r = row({ ...land, tokens: 55 });
      expect([r.tokensBought, r.transfers]).toEqual([46, 2]);
      expect(r.buys.ethereum).toBe(2);
      expect(r.feePct).toBeLessThan(0.35);
      expect(r.txs).toBeLessThanOrEqual(46 + 4);
      expect(row({ ...land, usd: 1000, tokens: 55 }).tokensBought).toBe(55);
    }
  });

  it("from $50 on BNB Smart Chain, Ethereum's share waits for a transfer worth its fee; from Solana, where that takes less, it moves", () => {
    // Ethereum's share is $8.33 to $10. The smallest transfer there at the 0.5% limit: about $10.3 from BNB Smart Chain (Relay takes 10 bps
    // on that route), about $7.9 from Solana (0.8 bps).
    for (const tokens of BASKETS) {
      const bsc = row({ ...LANDS[1]!, usd: 50, tokens });
      expect(bsc.buys.ethereum).toBe(0);
      expect(bsc.buys.solana).toBe(tokensOn(tokens, "solana"));
      expect([bsc.transfers, bsc.waits]).toEqual([1, { "owed:size": 1 }]);
      const sol = row({ ...LANDS[0]!, usd: 50, tokens });
      expect([sol.transfers, sol.owedUsd]).toEqual([2, 0]);
      expect(sol.buys.ethereum).toBeGreaterThan(0);
    }
  });

  it("buys at most one token from $2 or $10 that lands on Ethereum, moves nothing, and says why", () => {
    for (const usd of [2, 10])
      for (const tokens of BASKETS) {
        const r = row({ ...LANDS[2]!, usd, tokens });
        expect(r.buys.ethereum).toBeLessThanOrEqual(1);
        if (usd === 2) expect(r.boughtUsd).toBe(0);
        expect(r.transfers).toBe(0);
        expect(r.waits["owed:size"]).toBe(2);
      }
  });

  it("buys only the landing chain's tokens with moves off, and keeps the rest of the deposit there", () => {
    for (const land of LANDS) {
      const r = row({ ...land, moves: false });
      expect(r.tokensBought).toBe(tokensOn(20, land.chain));
      expect(r.boughtUsd).toBeCloseTo(100, 0);
      expect(r.owedUsd).toBe(0);
    }
  });

  it("costs less the larger the deposit: the fixed part of a move and of a buy is spread", () => {
    for (const land of LANDS.slice(0, 2)) {
      const pct = [50, 100, 1_000].map((usd) => row({ ...land, usd, tokens: 55 }).feePct);
      expect(pct[1]!).toBeLessThanOrEqual(pct[0]! + 0.3);
      expect(pct[2]!).toBeLessThan(pct[1]!);
      expect(pct[2]!).toBeLessThan(0.3);
    }
  });

  it("a threshold of $25 is each lane's own: $10 buys nothing, $100 over 20 tokens buys the lanes that reach it", () => {
    expect(row({ mode: "threshold", usd: 10 }).boughtUsd).toBe(0);
    const r = row({ mode: "threshold", usd: 100 });
    expect(r.boughtUsd).toBeGreaterThan(75);
    expect(r.boughtUsd).toBeLessThan(100);
  });

  it("on an interval buys the same as per deposit, a day later", () => {
    for (const usd of [10, 100]) {
      const [a, b] = [row({ usd }), row({ usd, mode: "interval" })];
      expect(b.tokensBought).toBe(a.tokensBought);
      expect(b.boughtUsd).toBeCloseTo(a.boughtUsd, 1);
    }
  });
});

describe.skipIf(!FULL)("the whole matrix (SCENARIOS=full)", () => {
  for (const mode of MODES)
    it(`${mode}: 360 cells keep every invariant`, { timeout: 900_000 }, async () => {
      const rows = await run(fullMatrix().filter((c) => c.mode === mode));
      expect(rows.length).toBe(360);
    });
});
