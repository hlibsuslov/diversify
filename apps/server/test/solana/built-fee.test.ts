import { address } from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import { afterEach, expect, it, vi } from "vitest";
import { generateSolanaKey } from "../../src/chains/solana/keys.ts";
import { PROGRAMS } from "../../src/chains/solana/swap-guard.ts";
import { checkFee } from "../../src/engine/buy-checks.ts";
import type { PriceService } from "../../src/engine/prices.ts";
import { addr, driver, json, JUP, jupiterRouteTx, mockNetwork, rpcContext, simulation, TOKEN_PROGRAM, USDC, WSOL } from "./helpers.ts";

/**
 * The fee limit is held to the swap that is signed, not to the estimate (docs/design/solana-cheaper-buys.md, D1). The estimate is read
 * on the SOL -> USDC route for a typical 100,000 compute units; the swap Jupiter builds is priced for its own route and its own limit,
 * up to the level's cap. The two differ by a factor of 30 here, and only the second is what the wallet pays.
 */

afterEach(() => vi.unstubAllGlobals());
const WALLET = generateSolanaKey();
const IN = 5_000_000n; // 5 USDC
/** SOL at $60. */
const prices = { valueUsd: async (_chain: string, _asset: string, amount: bigint) => (Number(amount) / 1e9) * 60 } as unknown as PriceService;

const quoteResponse = (inputMint: string, outputMint: string, inAmount: string) => ({
  inputMint,
  inAmount,
  outputMint,
  outAmount: "80611927",
  otherAmountThreshold: "79808000",
  swapMode: "ExactIn",
  slippageBps: 100,
  platformFee: null,
  priceImpactPct: "0.0002",
  routePlan: [{ swapInfo: { ammKey: addr(20), label: "Raydium CLMM", inputMint, outputMint, inAmount, outAmount: "80611927" }, percent: 100, bps: null }],
});
const ata = async (mint: string) =>
  String((await findAssociatedTokenPda({ owner: address(WALLET.address), mint: address(mint), tokenProgram: address(TOKEN_PROGRAM) }))[0]);

/** A simulation in which the wallet (the first account) pays the fee and nothing else of its SOL moves. */
const landed = (over: Record<string, unknown> = {}) => simulation({ preBalances: [1_000_000_000], postBalances: [1_000_000_000 - 215_000], ...over });

/** The estimate every plan uses (7,000 lamports), and the swap the driver accepts for this very buy at the same level (215,000). */
async function estimateAndBuiltSwap() {
  const d = driver();
  mockNetwork({
    http: (url: string) =>
      url.includes("/quote")
        ? json(quoteResponse(WSOL, USDC, "100000000"))
        : json({
            swapTransaction: "AAAA",
            lastValidBlockHeight: 1,
            prioritizationFeeLamports: 1,
            prioritizationType: { computeBudget: { microLamports: 20_000, estimatedMicroLamports: 20_000 } },
          }),
  });
  const estimate = await d.estimateSwapFee("standard");
  vi.unstubAllGlobals();

  mockNetwork({ http: () => json(quoteResponse(USDC, JUP, IN.toString())) });
  const quote = await d.quote({ assetIn: USDC, assetOut: JUP, amountIn: IN, slippageBps: 100, wallet: WALLET.address });
  vi.unstubAllGlobals();
  // A long route (1.4M compute units) on a busier market (150,000 micro-lamports a unit): within standard's cap.
  const swapTransaction = await jupiterRouteTx({
    wallet: WALLET.address,
    source: await ata(USDC),
    destination: PROGRAMS.jupiter,
    userDestination: await ata(JUP),
    sourceMint: USDC,
    destinationMint: JUP,
    inAmount: IN,
    quotedOut: 80_615_000n,
    computeUnits: 1_400_000,
    priceMicroLamports: 150_000n,
  });
  mockNetwork({
    http: () => json({ swapTransaction, lastValidBlockHeight: 1 }),
    rpc: { getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }) },
  });
  const [tx] = await d.buildSwap(quote, WALLET.address, WALLET.address, { feeLevel: "standard" });
  vi.unstubAllGlobals();
  return { d, estimate, tx: tx! };
}

it("the simulation names the built swap's own fee, 215,000 lamports where the estimate said 7,000", async () => {
  const { d, estimate, tx } = await estimateAndBuiltSwap();
  expect(estimate).toBe(7_000n);
  mockNetwork({ rpc: { simulateTransaction: () => landed({ fee: 215_000 }), getFeeForMessage: () => rpcContext(215_000) } });
  expect((await d.simulate(tx, WALLET.address)).exactFee).toBe(215_000n);
});

it("the fee is read from the message itself when the node gives none: never unknown, never zero", async () => {
  const { d, tx } = await estimateAndBuiltSwap();
  mockNetwork({ rpc: { simulateTransaction: () => landed({ fee: null }), getFeeForMessage: () => rpcContext(null) } });
  const sim = await d.simulate(tx, WALLET.address);
  expect(sim.fee).toBeNull();
  expect(sim.exactFee).toBe(215_000n);
});

it("a node that says more than the message is believed", async () => {
  const { d, tx } = await estimateAndBuiltSwap();
  mockNetwork({ rpc: { simulateTransaction: () => landed(), getFeeForMessage: () => rpcContext(220_000) } });
  expect((await d.simulate(tx, WALLET.address)).exactFee).toBe(220_000n);
});

it("a 1% limit refuses that swap for a $1 buy and lets it through for $25, whatever the estimate says", async () => {
  const { d, tx } = await estimateAndBuiltSwap();
  mockNetwork({ rpc: { simulateTransaction: () => landed(), getFeeForMessage: () => rpcContext(215_000) } });
  const { exactFee } = await d.simulate(tx, WALLET.address);
  vi.unstubAllGlobals();
  // No network from here: the built fee needs no estimate.
  mockNetwork({});
  const check = (usdIn: number) =>
    checkFee({ prices }, { chain: "solana", driver: d, level: "standard", assetIn: USDC, vault: false, swapFee: exactFee!, maxFeePct: 1, usdIn });
  const small = await check(1);
  expect(small.ok).toBe(false);
  expect(!small.ok && small.code).toBe("fee_limit");
  expect(small.fee).toBe(215_000n);
  expect((await check(25)).ok).toBe(true);
});

it("a transfer, signed in the variant of its level, names no exact fee from its first variant", async () => {
  const d = driver();
  mockNetwork({ rpc: { getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }) } });
  const [transfer] = await d.buildTransfer(WALLET.address, "native", addr(9), 1_000n);
  vi.unstubAllGlobals();
  mockNetwork({ rpc: { simulateTransaction: () => simulation(), getFeeForMessage: () => rpcContext(5000) } });
  expect((await d.simulate(transfer!, WALLET.address)).exactFee).toBeUndefined();
});
