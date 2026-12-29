import {
  decompileTransactionMessage,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getTransactionMessageComputeUnitLimit,
  getTransactionMessageComputeUnitPrice,
} from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NATIVE } from "@diversify/shared";
import type { FeeLevel, PreparedTx, SwapQuote } from "../../src/chains/types.ts";
import { receivedAmount, WSOL_MINT } from "../../src/chains/solana/balances.ts";
import { generateSolanaKey } from "../../src/chains/solana/keys.ts";
import { addr, driver, JUP, json, mockNetwork, parsedTx, rpcContext, simulation, TOKEN_PROGRAM, USDC, WSOL } from "./helpers.ts";
import { jupiterLikeTx } from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const WALLET = generateSolanaKey();
const sol = (n: number) => n * 1_000_000_000;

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

/** What Jupiter would return for the quote below: 5 units of `inputMint` into SOL. */
const swapOf = (inputMint: string) => jupiterLikeTx(WALLET.address, [], 1_000n, { inputMint, outputMint: WSOL, inAmount: 5_000_000n, quotedOut: 80_615_000n });

async function quoted(assetIn: string, assetOut: string, amountIn: bigint): Promise<SwapQuote> {
  mockNetwork({ http: () => json(quoteResponse(assetIn === "native" ? WSOL : assetIn, assetOut === "native" ? WSOL : assetOut, amountIn.toString())) });
  const q = await driver().quote({ assetIn, assetOut, amountIn, slippageBps: 100, wallet: WALLET.address });
  vi.unstubAllGlobals();
  return q;
}

const swapBody = (net: ReturnType<typeof mockNetwork>) => JSON.parse(String(net.httpCalls.find((c) => c.url.endsWith("/swap"))!.init.body));

describe("buildSwap fee levels", () => {
  const cases: [FeeLevel | undefined, string, number][] = [
    [undefined, "high", 200_000],
    ["standard", "high", 200_000],
    ["economy", "medium", 10_000],
    ["fast", "veryHigh", 1_000_000],
  ];
  it.each(cases)("level %s asks Jupiter for %s capped at %i lamports", async (feeLevel, priorityLevel, maxLamports) => {
    const q = await quoted(JUP, "native", 5_000_000n);
    const swapTransaction = await swapOf(JUP);
    const net = mockNetwork({
      http: () => json({ swapTransaction, lastValidBlockHeight: 1 }),
      rpc: { getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }) },
    });

    await driver().buildSwap(q, WALLET.address, WALLET.address, feeLevel ? { feeLevel } : undefined);

    const body = swapBody(net);
    expect(body.prioritizationFeeLamports).toEqual({ priorityLevelWithMaxLamports: { maxLamports, priorityLevel } });
    expect(body.dynamicComputeUnitLimit).toBe(true);
  });

  it("derives the caps from the configured standard cap: economy never exceeds it, fast is five times it", async () => {
    const q = await quoted(JUP, "native", 5_000_000n);
    const swapTransaction = await swapOf(JUP);
    const capsFor = async (cap: number) => {
      const out: Record<string, number> = {};
      for (const level of ["economy", "standard", "fast"] as const) {
        const net = mockNetwork({
          http: () => json({ swapTransaction, lastValidBlockHeight: 1 }),
          rpc: { getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }) },
        });
        await driver({ priorityFeeMaxLamports: cap }).buildSwap(q, WALLET.address, WALLET.address, { feeLevel: level });
        out[level] = swapBody(net).prioritizationFeeLamports.priorityLevelWithMaxLamports.maxLamports;
        vi.unstubAllGlobals();
      }
      return out;
    };
    expect(await capsFor(3_000)).toEqual({ economy: 3_000, standard: 3_000, fast: 15_000 });
    expect(await capsFor(0)).toEqual({ economy: 0, standard: 0, fast: 0 });
  });
});

describe("native output (gas top-up)", () => {
  it("quotes against the wSOL mint and keeps native as the asset", async () => {
    const net = mockNetwork({ http: () => json(quoteResponse(USDC, WSOL, "5000000")) });
    const q = await driver().quote({ assetIn: USDC, assetOut: "native", amountIn: 5_000_000n, slippageBps: 100, wallet: WALLET.address });
    expect(new URL(net.httpCalls[0]!.url).searchParams.get("outputMint")).toBe(WSOL);
    expect(q.assetOut).toBe("native");
    expect(q.expectedOut).toBe(80_611_927n);
    expect(q.route).toBe("EPjF…Dt1v → SOL via Raydium CLMM");
  });

  it("asks Jupiter to unwrap into the wallet and remembers that the output is native", async () => {
    const q = await quoted(USDC, "native", 5_000_000n);
    const swapTransaction = await swapOf(USDC);
    // Jupiter's height is not used: too low, it would declare the swap expired while it can still land.
    const net = mockNetwork({
      http: () => json({ swapTransaction, lastValidBlockHeight: 7 }),
      rpc: { getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }) },
    });

    const [tx] = await driver().buildSwap(q, WALLET.address, WALLET.address);

    const body = swapBody(net);
    expect(body.wrapAndUnwrapSol).toBe(true);
    expect(body.quoteResponse.outputMint).toBe(WSOL);
    expect(tx!.payload).toMatchObject({ outAsset: "native", lastValidBlockHeight: 4242 });
  });

  it("measures the swap output, not the wSOL the wallet already held and which the unwrap sweeps in", () => {
    // The wallet's existing wSOL account (index 1) held 3 SOL of wSOL plus rent; the swap closes it.
    const meta = parsedTx({
      slot: 1,
      fee: 5000,
      signers: [WALLET.address],
      others: [addr(4)],
      pre: [sol(1), sol(3) + 2_039_280],
      post: [sol(1) + 80_611_927 + sol(3) + 2_039_280 - 5000, 0],
      preTokens: [{ accountIndex: 1, mint: WSOL_MINT, owner: WALLET.address, amount: sol(3) }],
      postTokens: [],
    }).meta;
    expect(receivedAmount(meta, WALLET.address, "native", 0, 5000n)).toBe(80_611_927n);
  });

  it("is unchanged when the wSOL account is created and closed inside the swap", () => {
    const meta = parsedTx({
      slot: 1,
      signers: [WALLET.address],
      others: [addr(4)],
      pre: [sol(1), 0],
      post: [sol(1) + 80_611_927 - 5000, 0],
      preTokens: [],
      postTokens: [],
    }).meta;
    expect(receivedAmount(meta, WALLET.address, "native", 0, 5000n)).toBe(80_611_927n);
  });
});

describe("estimateSwapFee", () => {
  const jupiter =
    (priceMicroLamports: number | null, log: { url: string; init: RequestInit }[] = []) =>
    (url: string, init: RequestInit) => {
      log.push({ url, init });
      if (url.includes("/quote")) return json(quoteResponse(WSOL, USDC, "100000000"));
      const computeBudget = priceMicroLamports === null ? undefined : { microLamports: priceMicroLamports, estimatedMicroLamports: priceMicroLamports };
      return json({ swapTransaction: "AAAA", lastValidBlockHeight: 1, prioritizationFeeLamports: 1, prioritizationType: computeBudget && { computeBudget } });
    };

  it("is the 5000-lamport signature fee plus the priority fee of a 100k-CU swap at Jupiter's price", async () => {
    const log: { url: string; init: RequestInit }[] = [];
    mockNetwork({ http: jupiter(20_000, log) });
    // 20,000 micro-lamports per CU x 100,000 CU = 2,000 lamports.
    expect(await driver().estimateSwapFee("standard")).toBe(7_000n);

    const quoteUrl = new URL(log[0]!.url);
    expect(Object.fromEntries(quoteUrl.searchParams)).toMatchObject({ inputMint: WSOL, outputMint: USDC, amount: "100000000" });
    const body = JSON.parse(String(log[1]!.init.body));
    // A placeholder wallet (never one of ours), the level's percentile, and an uncapped reading.
    expect(body).toMatchObject({
      userPublicKey: "11111111111111111111111111111111",
      dynamicComputeUnitLimit: false,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { priorityLevel: "high", maxLamports: 10_000_000 } },
    });
  });

  it("splits the estimate into base and priority fee, and falls back to the last one (marked stale) when a refresh fails", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const net = mockNetwork({ http: jupiter(20_000) });
    const d = driver();
    expect(await d.estimateSwapFeeDetail("standard")).toMatchObject({ total: 7_000n, base: 5_000n, priority: 2_000n, stale: false });
    vi.setSystemTime(Date.now() + 60_000); // past the 30 s cache
    vi.stubGlobal("fetch", async () => new Response("rate limited", { status: 429 }));
    expect(await d.estimateSwapFeeDetail("standard")).toMatchObject({ total: 7_000n, stale: true });
    vi.setSystemTime(Date.now() + 31 * 60_000); // too old to stand in for the fee now: the failure shows
    await expect(d.estimateSwapFee("standard")).rejects.toThrow();
    expect(net).toBeDefined();
  });

  it("reads the percentile of the level and rounds the priority fee up", async () => {
    const levels: string[] = [];
    mockNetwork({
      http: (url, init) => {
        if (url.endsWith("/swap")) levels.push(JSON.parse(String(init.body)).prioritizationFeeLamports.priorityLevelWithMaxLamports.priorityLevel);
        return jupiter(1)(url, init);
      },
    });
    const d = driver();
    expect(await d.estimateSwapFee("economy")).toBe(5_001n);
    expect(await d.estimateSwapFee("standard")).toBe(5_001n);
    expect(await d.estimateSwapFee("fast")).toBe(5_001n);
    expect(levels).toEqual(["medium", "high", "veryHigh"]);
  });

  it("clamps the priority part to the level's cap", async () => {
    mockNetwork({ http: jupiter(500_000) }); // 50,000 lamports at 100k CU
    const d = driver();
    expect(await d.estimateSwapFee("economy")).toBe(15_000n); // 5000 + economy cap 10k
    expect(await d.estimateSwapFee("standard")).toBe(55_000n);
    expect(await driver({ priorityFeeMaxLamports: 20_000 }).estimateSwapFee("standard")).toBe(25_000n);
  });

  it("keeps economy <= standard <= fast among fresh estimates, whatever order they were sampled in", async () => {
    const price: Record<string, number> = { medium: 500_000, high: 20_000, veryHigh: 1 }; // inverted on purpose
    mockNetwork({
      http: (url, init) => {
        if (!url.endsWith("/swap")) return json(quoteResponse(WSOL, USDC, "100000000"));
        const level = JSON.parse(String(init.body)).prioritizationFeeLamports.priorityLevelWithMaxLamports.priorityLevel as string;
        const estimatedMicroLamports = price[level]!;
        return json({
          swapTransaction: "AAAA",
          lastValidBlockHeight: 1,
          prioritizationType: { computeBudget: { microLamports: estimatedMicroLamports, estimatedMicroLamports } },
        });
      },
    });
    const d = driver();
    expect(await d.estimateSwapFee("standard")).toBe(7_000n);
    expect(await d.estimateSwapFee("economy")).toBe(7_000n); // raw 15,000, held down to the standard estimate
    expect(await d.estimateSwapFee("fast")).toBe(7_000n); // raw 5,001, lifted to the standard estimate
  });

  it("is cached for 30 seconds per level, the quote under the levels shared", async () => {
    const log: { url: string; init: RequestInit }[] = [];
    mockNetwork({ http: jupiter(20_000, log) });
    vi.useFakeTimers({ now: 1_000_000, toFake: ["Date"] });
    const d = driver();

    await d.estimateSwapFee("standard");
    expect(log).toHaveLength(2);
    vi.setSystemTime(1_029_999);
    expect(await d.estimateSwapFee("standard")).toBe(7_000n);
    expect(log).toHaveLength(2);
    // Another level within the quote's 30 s costs one /swap call, not a new quote too (Jupiter keyless: one call in 2 s).
    await d.estimateSwapFee("fast");
    expect(log).toHaveLength(3);
    vi.setSystemTime(1_030_001);
    await d.estimateSwapFee("standard");
    expect(log).toHaveLength(5);
  });

  it("callers asking at the same time share one estimate", async () => {
    const log: { url: string; init: RequestInit }[] = [];
    mockNetwork({ http: jupiter(20_000, log) });
    const d = driver();
    const fees = await Promise.all([d.estimateSwapFee("standard"), d.estimateSwapFee("standard"), d.estimateSwapFee("standard")]);
    expect(new Set(fees).size).toBe(1);
    expect(log).toHaveLength(2);
  });

  it("does not cache a failure and does not invent a number", async () => {
    let healthy = false;
    mockNetwork({ http: (url, init) => (healthy ? jupiter(20_000)(url, init) : json({ error: "boom" }, 500)) });
    const d = driver();
    await expect(d.estimateSwapFee("standard")).rejects.toThrow(/HTTP 500/);
    healthy = true;
    expect(await d.estimateSwapFee("standard")).toBe(7_000n);
    vi.unstubAllGlobals();

    mockNetwork({ http: jupiter(null) });
    await expect(driver().estimateSwapFee("standard")).rejects.toThrow(/did not report a priority fee/);
  });

  it("is just the base fee on devnet, where there is no Jupiter", async () => {
    const net = mockNetwork({ http: jupiter(20_000) });
    expect(await driver({ chain: "solana-devnet" }).estimateSwapFee("fast")).toBe(5_000n);
    expect(net.httpCalls).toHaveLength(0);
  });
});

describe("transfer fee levels", () => {
  const priceAndLimit = (txBase64: string) => {
    const wire = getTransactionDecoder().decode(getBase64Encoder().encode(txBase64));
    const message = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(wire.messageBytes));
    return { price: getTransactionMessageComputeUnitPrice(message as never), limit: getTransactionMessageComputeUnitLimit(message) };
  };
  const build = async (asset: string): Promise<PreparedTx> => {
    mockNetwork({
      rpc: {
        getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }),
        getAccountInfo: () =>
          rpcContext({
            data: {
              parsed: { type: "mint", info: { decimals: 6, supply: "1", isInitialized: true, mintAuthority: null, freezeAuthority: null } },
              program: "spl-token",
              space: 82,
            },
            executable: false,
            lamports: 1,
            owner: TOKEN_PROGRAM,
            rentEpoch: 0,
            space: 82,
          }),
      },
    });
    const [tx] = await driver().buildTransfer(WALLET.address, asset, addr(5), 1_000n);
    vi.unstubAllGlobals();
    return tx!;
  };

  it("builds a native transfer per level: none for economy, a tiny price and a small CU limit otherwise", async () => {
    const tx = await build("native");
    const payload = tx.payload as { txBase64: string; variants: { standard: string; fast: string } };
    expect(priceAndLimit(payload.txBase64)).toEqual({ price: undefined, limit: undefined });
    expect(priceAndLimit(payload.variants.standard)).toEqual({ price: 10_000n, limit: 2_000 });
    expect(priceAndLimit(payload.variants.fast)).toEqual({ price: 100_000n, limit: 2_000 });
  });

  it("gives SPL transfers a larger, still bounded CU limit", async () => {
    const payload = (await build(USDC)).payload as { txBase64: string; variants: { standard: string; fast: string } };
    expect(priceAndLimit(payload.variants.standard)).toEqual({ price: 10_000n, limit: 80_000 });
    expect(priceAndLimit(payload.variants.fast)).toEqual({ price: 100_000n, limit: 80_000 });
  });

  it("signs the variant of the requested level, standard by default", async () => {
    const tx = await build("native");
    const d = driver();
    const signedPrice = async (feeLevel?: FeeLevel) => priceAndLimit((await d.sign(tx, WALLET.secret, feeLevel ? { feeLevel } : undefined)).raw).price;

    expect(await signedPrice("economy")).toBeUndefined();
    expect(await signedPrice("standard")).toBe(10_000n);
    expect(await signedPrice(undefined)).toBe(10_000n);
    expect(await signedPrice("fast")).toBe(100_000n);
    // Different messages, different hashes: the engine persists the hash that sign() returned.
    const hashes = await Promise.all((["economy", "standard", "fast"] as const).map(async (feeLevel) => (await d.sign(tx, WALLET.secret, { feeLevel })).hash));
    expect(new Set(hashes).size).toBe(3);
  });

  it("leaves a swap alone: its priority fee was fixed by Jupiter when it was built", async () => {
    const swapTransaction = await swapOf(JUP);
    const tx: PreparedTx = { label: "swap", payload: { txBase64: swapTransaction, lastValidBlockHeight: 1, outAsset: JUP } };
    const d = driver();
    const economy = await d.sign(tx, WALLET.secret, { feeLevel: "economy" });
    const fast = await d.sign(tx, WALLET.secret, { feeLevel: "fast" });
    expect(economy.raw).toBe(fast.raw);
    expect(priceAndLimit(fast.raw)).toEqual(priceAndLimit(swapTransaction));
  });
});

describe("Jupiter request spacing", () => {
  const reply = () => json(quoteResponse(WSOL, JUP, "5"));
  const req = { assetIn: "native", assetOut: JUP, amountIn: 5n, slippageBps: 100, wallet: WALLET.address };

  it("starts requests at least the configured interval apart, even when issued together", async () => {
    const starts: number[] = [];
    mockNetwork({ http: () => (starts.push(Date.now()), reply()) });
    const d = driver({ jupiterMinIntervalMs: 80 });
    const from = Date.now();
    await Promise.all([d.quote(req), d.quote(req), d.quote(req)]);
    expect(starts).toHaveLength(3);
    // From the call, not from each other: a busy machine sees the first one late, and the second then comes sooner after it.
    expect(starts[1]! - from).toBeGreaterThanOrEqual(75);
    expect(starts[2]! - from).toBeGreaterThanOrEqual(155);
  });

  it("defaults to 2.1 s without an API key and 1.1 s with one", async () => {
    for (const [options, gap] of [
      [{}, 2_100],
      [{ jupiterApiKey: "k" }, 1_100],
    ] as const) {
      vi.useFakeTimers();
      const net = mockNetwork({ http: reply });
      const d = driver({ jupiterMinIntervalMs: undefined, ...options });
      const first = d.quote(req);
      const second = d.quote(req);
      await vi.advanceTimersByTimeAsync(gap - 1);
      expect(net.httpCalls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await Promise.all([first, second]);
      expect(net.httpCalls).toHaveLength(2);
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe("sending all of the wallet's SOL", () => {
  const BALANCE = 40_699_364n;
  /** Mainnet's answer on 2026-12-29 to the transfer of all but 5,020 lamports: refused with the base fee alone, which leaves 20. */
  const network = () =>
    mockNetwork({
      rpc: {
        getLatestBlockhash: () => rpcContext({ blockhash: addr(7), lastValidBlockHeight: 1_000 }),
        getFeeForMessage: () => rpcContext(5_000),
        simulateTransaction: ([raw]) => {
          const message = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(String(raw))).messageBytes);
          if (!("instructions" in message)) throw new Error("unknown message version");
          const data = message.instructions.map((i) => Buffer.from(i.data ?? []));
          const priority = data.some((d) => d[0] === 3 && d.length === 9) ? 20n : 0n;
          const left = BALANCE - data.find((d) => d.length === 12)!.readBigUInt64LE(4) - 5_000n - priority;
          return simulation(left === 0n || left >= 890_880n ? {} : { err: { InsufficientFundsForRent: { account_index: 0 } } });
        },
      },
    });

  it("is simulated with the fee it will be signed with, which leaves nothing on the account", async () => {
    network();
    const d = driver();
    const [tx] = await d.buildTransfer(addr(9), NATIVE, addr(10), BALANCE - 5_020n);
    expect(await d.simulate(tx!, addr(9), { feeLevel: "standard" })).toMatchObject({ ok: true });
    expect(await d.simulate(tx!, addr(9), { feeLevel: "economy" })).toMatchObject({ ok: false });
  });
});
