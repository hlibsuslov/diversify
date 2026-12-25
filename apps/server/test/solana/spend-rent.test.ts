import { afterEach, describe, expect, it, vi } from "vitest";
import { addr, driver, json, JUP, jupiterLikeTx, mockNetwork, rpcContext, simulation, tokenEntry, USDC } from "./helpers.ts";

/**
 * What a swap may take of the wallet's SOL beyond its fee: the rent of two token accounts at the rent the node names now, and a margin
 * (docs/design/solana-cheaper-buys.md, P6). A fixed 5,000,000 lamports stood for two accounts of 2,039,280 each; since 2026-12-10 an
 * account costs 754,475 (165 bytes) to 790,525 (179 bytes; read 2026-12-24, api.mainnet-beta.solana.com), and the fixed figure let a
 * program take 3.4 M lamports more than two accounts.
 */

afterEach(() => vi.unstubAllGlobals());
const W = addr(1);
const LAMPORTS = 1_000_000_000;
const RENT_179 = 790_525;
/** What the node says the swap pays: above what its own message says, so this is the fee the proof counts. */
const FEE = 10_000;

async function simulated(takenBeyondFee: number, rent: (() => unknown) | null = () => RENT_179) {
  const quote = {
    inputMint: USDC,
    inAmount: "10000000",
    outputMint: JUP,
    outAmount: "3057580",
    otherAmountThreshold: "3027005",
    swapMode: "ExactIn",
    slippageBps: 100,
    platformFee: null,
    priceImpactPct: "0.0002",
    routePlan: [
      {
        swapInfo: { ammKey: addr(20), label: "Raydium CLMM", inputMint: USDC, outputMint: JUP, inAmount: "10000000", outAmount: "3057580" },
        percent: 100,
        bps: null,
      },
    ],
  };
  mockNetwork({ http: () => json(quote) });
  const q = await driver().quote({ assetIn: USDC, assetOut: JUP, amountIn: 10_000_000n, slippageBps: 100, wallet: W });
  vi.unstubAllGlobals();
  const swapTransaction = await jupiterLikeTx(W, [], 1_000n, { inputMint: USDC, outputMint: JUP, inAmount: 10_000_000n, quotedOut: 3_057_580n });
  const net = mockNetwork({
    http: () => json({ swapTransaction, lastValidBlockHeight: 1 }),
    rpc: {
      getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }),
      getFeeForMessage: () => rpcContext(FEE),
      simulateTransaction: () =>
        simulation({
          preBalances: [LAMPORTS],
          postBalances: [LAMPORTS - FEE - takenBeyondFee],
          preTokenBalances: [tokenEntry(1, USDC, W, 50_000_000n)],
          postTokenBalances: [tokenEntry(1, USDC, W, 40_000_000n), tokenEntry(2, JUP, W, 3_050_000n)],
        }),
      ...(rent ? { getMinimumBalanceForRentExemption: rent } : {}),
    },
  });
  const d = driver();
  const [tx] = await d.buildSwap(q, W, W);
  return { result: d.simulate(tx!, W), net };
}

describe("the SOL a swap may take beyond its fee", () => {
  it("is the rent of two accounts at today's rent and a margin: 1,681,050 lamports", async () => {
    expect(await (await simulated(754_475)).result).toMatchObject({ ok: true, exactFee: BigInt(FEE) });
    expect(await (await simulated(2 * RENT_179 + 100_000)).result).toMatchObject({ ok: true });
    expect(await (await simulated(2 * RENT_179 + 100_001)).result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Safety check failed: it would take 1691051 lamports of SOL, more than the fee and rent allowed \(1691050\)/),
    });
  });

  it("no longer lets through what the fixed 5,000,000 did", async () => {
    expect(await (await simulated(4_900_000)).result).toMatchObject({ ok: false, error: expect.stringMatching(/lamports of SOL/) });
  });

  it("follows the node when the rent changes: the next step of the schedule (1,322 lamports a byte) halves it", async () => {
    const step4 = () => (128 + 179) * 1_322;
    expect(await (await simulated(2 * 405_854 + 100_000, step4)).result).toMatchObject({ ok: true });
    expect(await (await simulated(2 * RENT_179, step4)).result).toMatchObject({ ok: false });
  });

  it("asks for no rent when only the fee leaves the wallet", async () => {
    const { result, net } = await simulated(0, null);
    expect(await result).toMatchObject({ ok: true });
    expect(net.calls("getMinimumBalanceForRentExemption")).toHaveLength(0);
  });

  it("proves nothing, and so signs nothing, while the node can't name the rent: never an allowance of zero or a guess", async () => {
    const { result } = await simulated(754_475, () => {
      throw new Error("node down");
    });
    await expect(result).rejects.toThrow();
  });
});
