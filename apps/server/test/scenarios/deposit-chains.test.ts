import { appendFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { type Chain3, type World, world } from "./world.ts";

/**
 * A strategy fed on a chain it buys nothing on (ADR 0031), with the real planner, scheduler, executor and lane funder over the world's
 * stubbed chains and Relay's measured prices. The case it exists for: USDT withdrawn from an exchange to BNB Smart Chain for next to
 * nothing, spent on Solana. `SCENARIOS_OUT=<file>` appends each run's figures: ADR 0031's table comes from it.
 */
const DAY = 86_400_000;
const OUT = process.env.SCENARIOS_OUT;
let w: World;
afterEach(() => w.close());

const only = (chain: Chain3): Record<Chain3, number> => ({ solana: 0, bsc: 0, ethereum: 0, [chain]: 10 });
const start = (mix: Record<Chain3, number>, over: Record<string, unknown> = {}, moves = true) =>
  world({ tokens: 4, weights: "equal", mix, moves, schedule: { mode: "per_deposit" }, over: { depositChains: ["bsc"], ...over } });
async function fed(usd: number, days: number) {
  for (let i = 0; i < days; i++) {
    w.deposit("bsc", "USDT", usd);
    await w.settle();
    w.wait(DAY);
  }
  await w.check();
  const r = await w.report();
  if (OUT) appendFileSync(OUT, `${JSON.stringify({ usd, days, ...r })}\n`);
  return r;
}

describe("USDT on BNB Smart Chain for a basket on Solana", () => {
  it.each([
    [10, 1, 1],
    [50, 1, 1],
    [100, 1, 1],
    [10, 10, 10],
  ])("$%d, %d time(s): all of it is bought on Solana, nothing on BNB Smart Chain, within the 0.5% limit", { timeout: 60_000 }, async (usd, days, transfers) => {
    w = await start(only("solana"));
    const r = await fed(usd, days);
    expect(r.transfers).toBe(transfers);
    expect(r.buys).toMatchObject({ bsc: 0, ethereum: 0 });
    expect(r.boughtUsd / r.depositedUsd).toBeGreaterThan(0.95);
    expect(r.moveCostUsd / r.depositedUsd).toBeLessThan(0.005);
    expect(r.owedUsd).toBe(0);
  });

  it("$3 a day waits until it is worth a move, and says so", { timeout: 60_000 }, async () => {
    w = await start(only("solana"));
    const first = await fed(3, 1);
    expect(first).toMatchObject({ transfers: 0, owedUsd: 3, boughtUsd: 0, waits: { "owed:size": 1 } });
    const r = await fed(3, 5);
    expect(r.transfers).toBeGreaterThanOrEqual(2);
    expect(r.boughtUsd).toBeGreaterThan(10);
  });

  it("survives a restart between the deposit and the move, and Relay not answering", { timeout: 60_000 }, async () => {
    w = await start(only("solana"));
    w.provider.down = true;
    w.deposit("bsc", "USDT", 20);
    await w.settle(5);
    expect((await w.report()).owedUsd).toBe(20);
    await w.restart();
    w.provider.down = false;
    w.wait(3_600_000);
    await w.settle();
    await w.check();
    expect(await w.report()).toMatchObject({ transfers: 1, owedUsd: 0 });
  });
});

it("USDT on BNB Smart Chain for a basket on Ethereum: moved once it is worth Ethereum's fees", { timeout: 60_000 }, async () => {
  w = await start(only("ethereum"), { maxFeePct: 1 });
  const r = await fed(50, 2);
  expect(r.transfers).toBeGreaterThanOrEqual(1);
  expect(r.buys).toMatchObject({ bsc: 0, solana: 0 });
  expect(r.buys.ethereum).toBeGreaterThan(0);
  expect(r.moveCostUsd / r.depositedUsd).toBeLessThan(0.005);
});

it("a basket on Solana and Ethereum fed on BNB Smart Chain: each chain gets its share", { timeout: 60_000 }, async () => {
  w = await start({ solana: 5, bsc: 0, ethereum: 5 }, { maxFeePct: 1 });
  const r = await fed(100, 2);
  expect(r.buys.bsc).toBe(0);
  expect(r.buys.solana).toBeGreaterThan(0);
  expect(r.buys.ethereum).toBeGreaterThan(0);
  expect(r.boughtUsd / r.depositedUsd).toBeGreaterThan(0.9);
});

it("money that came while moves were off is bought with once the owner turns them on", { timeout: 60_000 }, async () => {
  w = await start(only("solana"), {}, false);
  const off = await fed(20, 1);
  expect(off).toMatchObject({ transfers: 0, potUsd: 20, boughtUsd: 0, waits: { "pot:off": 1 } });
  await w.rig.call("PATCH", `/api/strategies/${w.strategy.id}/lane-transfers`, { on: true });
  await w.settle();
  await w.check();
  expect(await w.report()).toMatchObject({ transfers: 1, potUsd: expect.any(Number), owedUsd: 0, buys: { bsc: 0 } });
});
