import { appendFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { world, wei, usdOf, type Chain3, type Coin, type World } from "./world.ts";

/**
 * What netting saves, measured on the engine itself: the savings tables of docs/design/lanes-faster-cheaper.md (B1, B2), which were
 * first worked out on a model of the books. The same streams of deposits (the model's generator and seed), the real planner, funder
 * and netting, the scenario world's provider at the route model's prices. A buy is made whenever money is there (per deposit), so
 * money owed is needed at once.
 *
 * `SCENARIOS=full` runs every row of both tables (about ten minutes); `SCENARIOS_OUT=<file>` appends each row as JSON.
 */
const FULL = process.env.SCENARIOS === "full";
const OUT = process.env.SCENARIOS_OUT;
const HOUR = 3_600_000;

type Shares = Partial<Record<Chain3, number>>;
interface Case {
  name: string;
  /** Tokens per chain of a basket of ten equal tokens: the lanes' shares in tenths. */
  mix: Record<Chain3, number>;
  /** The coin a deposit on each chain comes in. */
  coins: Record<Chain3, Coin>;
  deposits: { chain: Chain3; usd: number }[];
  /** Deposits that come in together, before the engine looks. */
  together?: number;
}
interface Saving {
  name: string;
  deposits: number;
  transfersPer100: number;
  costPct: number;
  /** Owed to another lane after each deposit was dealt with, mean USD. */
  waitingUsd: number;
}

const ONE: Record<Chain3, Coin> = { solana: "USDT", bsc: "USDT", ethereum: "USDT" };
/** What an owner holds on each chain as a rule: USDC on Solana and Ethereum, USDT on BNB Smart Chain. */
const NATURAL: Record<Chain3, Coin> = { solana: "USDC", bsc: "USDT", ethereum: "USDC" };
const THREE = { solana: 6, bsc: 2, ethereum: 2 };
const TWO = { solana: 7, bsc: 3, ethereum: 0 };

/** The model's generator (a linear congruential one), so a stream here is the stream there. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
function stream(n: number, usd: number, where: Shares, seed = 1): Case["deposits"] {
  const r = rng(seed);
  const chains = Object.entries(where) as [Chain3, number][];
  return Array.from({ length: n }, () => {
    const x = r();
    let upTo = 0;
    const hit = chains.find(([, p]) => {
      upTo += p;
      return x < upTo;
    });
    return { chain: (hit ?? chains.at(-1)!)[0], usd };
  });
}
/** The panel's "split your deposit" advice: every round one deposit per chain, in proportion to the shares. */
function splitRounds(rounds: number, usd: number, mix: Record<Chain3, number>): Case["deposits"] {
  const parts = (Object.entries(mix) as [Chain3, number][]).filter(([, tenths]) => tenths > 0);
  return Array.from({ length: rounds }, () => parts.map(([chain, tenths]) => ({ chain, usd: (usd * tenths) / 10 }))).flat();
}

let w: World;
afterEach(() => w.close());

async function measure(c: Case): Promise<Saving> {
  w = await world({ tokens: 10, weights: "equal", mix: c.mix, moves: true, schedule: { mode: "per_deposit" } });
  const store = w.rig.app.store;
  const owed = () =>
    usdOf(
      store
        .openCredits(w.strategy.id)
        .filter((x) => x.reservedForLane && x.reservedForLane !== "cash")
        .reduce((n, x) => n + wei(store.getWallet(x.walletId)!.chain, x.amount), 0n),
    );
  let waiting = 0;
  let steps = 0;
  const step = c.together ?? 1;
  for (let i = 0; i < c.deposits.length; i += step) {
    for (const d of c.deposits.slice(i, i + step)) w.deposit(d.chain, c.coins[d.chain], d.usd);
    await w.settle();
    waiting += owed();
    steps++;
    w.wait(HOUR);
  }
  await w.check();
  const r = await w.report();
  const row = {
    name: c.name,
    deposits: c.deposits.length,
    transfersPer100: (100 * r.transfers) / c.deposits.length,
    costPct: (100 * r.moveCostUsd) / r.depositedUsd,
    waitingUsd: waiting / steps,
  };
  if (OUT) appendFileSync(OUT, `${JSON.stringify(row)}\n`);
  return row;
}

const WHERE3 = { solana: 0.5, bsc: 0.4, ethereum: 0.1 };
const WHERE2 = { solana: 0.6, bsc: 0.4 };

describe("what netting saves", () => {
  it("three lanes, one coin, $10 deposits: a debt that passes through a lane is settled there, and a third less money waits", {
    timeout: 120_000,
  }, async () => {
    const r = await measure({ name: "3 lanes 60/20/20, one coin, $10", mix: THREE, coins: ONE, deposits: stream(40, 10, WHERE3) });
    // Pairs alone left $9.85 owed on average, with as many transfers.
    expect(r.waitingUsd).toBeLessThan(7);
    expect(r.transfersPer100).toBeLessThanOrEqual(25);
  });

  it("a deposit split over two chains in their own coins, $10 a round: nothing has to move", { timeout: 120_000 }, async () => {
    const r = await measure({ name: "split rounds, 2 lanes, $10", mix: TWO, coins: NATURAL, deposits: splitRounds(20, 10, TWO) });
    // Same coin only: 30 transfers per 100 deposits, 0.17% of the money.
    expect(r.transfersPer100).toBe(0);
    expect(r.costPct).toBe(0);
  });
});

describe.skipIf(!FULL)("the savings tables (SCENARIOS=full)", () => {
  const N = 200;
  const cases: Case[] = [
    ...[5, 10, 50, 100].map((usd) => ({ name: `B1: 3 lanes 60/20/20, one coin, $${usd}`, mix: THREE, coins: ONE, deposits: stream(N, usd, WHERE3) })),
    ...[5, 10].map((usd) => ({ name: `B2: 2 lanes 70/30, natural coins, $${usd}`, mix: TWO, coins: NATURAL, deposits: stream(N, usd, WHERE2) })),
    ...[10, 50].map((usd) => ({ name: `B2: 3 lanes 60/20/20, natural coins, $${usd}`, mix: THREE, coins: NATURAL, deposits: stream(N, usd, WHERE3) })),
    { name: "B2: split rounds, 2 lanes, $10 a round", mix: TWO, coins: NATURAL, deposits: splitRounds(N / 2, 10, TWO) },
    { name: "B2: split rounds, 2 lanes, $100 a round, seen together", mix: TWO, coins: NATURAL, deposits: splitRounds(N / 2, 100, TWO), together: 2 },
  ];
  for (const c of cases)
    it(c.name, { timeout: 1_200_000 }, async () => {
      const r = await measure(c);
      console.log(`| ${r.name} | ${r.transfersPer100.toFixed(1)} | ${r.costPct.toFixed(3)} | ${r.waitingUsd.toFixed(1)} |`);
    });
});
