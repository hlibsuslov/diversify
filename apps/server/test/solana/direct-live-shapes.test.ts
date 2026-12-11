import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertSafeSwap, SwapGuardError, type DirectSwapIntent } from "../../src/chains/solana/swap-guard.ts";
import { pda } from "./direct-world.ts";
import { addr } from "./helpers.ts";

interface Recorded {
  name: string;
  description: string;
  wallet: string;
  recipient: string;
  inputMint: string;
  outputMint: string;
  inAmount: string;
  otherAmountThreshold: string;
  inputTokenProgram: string;
  outputTokenProgram: string;
  destinationTokenAccount: string;
  swapTransaction: string;
}

const { cases } = JSON.parse(readFileSync(new URL("./fixtures/jupiter-direct.json", import.meta.url), "utf8")) as { cases: Recorded[] };

/**
 * Real answers from api.jup.ag/swap/v1 (recorded, not invented; see the fixture): the guard has to accept the shapes
 * Jupiter actually builds, and must stop accepting them the moment the approved intent no longer matches.
 */
describe("the direct swap guard against recorded Jupiter responses", () => {
  const intentOf = (c: Recorded, over: Partial<DirectSwapIntent> = {}): DirectSwapIntent => ({
    recipient: c.recipient,
    inputMint: c.inputMint,
    inputTokenProgram: c.inputTokenProgram,
    outputMint: c.outputMint,
    outputTokenProgram: c.outputTokenProgram,
    amountIn: BigInt(c.inAmount),
    minOut: BigInt(c.otherAmountThreshold),
    destinationAta: c.destinationTokenAccount,
    ...over,
  });
  const check = (c: Recorded, intent: DirectSwapIntent, wallet = c.wallet) =>
    assertSafeSwap(c.swapTransaction, { wallet, maxPriorityLamports: 200_000, direct: intent });

  it("has recordings of an SPL output, a SOL input and a Token-2022 output", () => {
    expect(cases.map((c) => c.name)).toEqual(["usdcjup", "sol", "pyusd"]);
  });

  it.each(cases.map((c) => [c.name, c] as const))("accepts %s", async (_name, c) => {
    expect(await pda(c.recipient, c.outputMint, c.outputTokenProgram)).toBe(c.destinationTokenAccount);
    await expect(check(c, intentOf(c))).resolves.toBeUndefined();
  });

  it.each(cases.map((c) => [c.name, c] as const))("rejects %s when it is judged against another recipient, amount, minimum or wallet", async (_name, c) => {
    const other = addr(66);
    await expect(check(c, intentOf(c, { recipient: other, destinationAta: await pda(other, c.outputMint, c.outputTokenProgram) }))).rejects.toBeInstanceOf(
      SwapGuardError,
    );
    await expect(check(c, intentOf(c, { amountIn: BigInt(c.inAmount) - 1n }))).rejects.toBeInstanceOf(SwapGuardError);
    await expect(check(c, intentOf(c, { minOut: BigInt(c.otherAmountThreshold) * 2n }))).rejects.toBeInstanceOf(SwapGuardError);
    await expect(check(c, intentOf(c), addr(9))).rejects.toBeInstanceOf(SwapGuardError);
  });
});
