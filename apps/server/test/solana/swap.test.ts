import { ed25519 } from "@noble/curves/ed25519.js";
import { getBase58Decoder, getBase64Encoder, getTransactionDecoder } from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SwapQuote, SwapQuoteRequest } from "../../src/chains/types.ts";
import { generateSolanaKey } from "../../src/chains/solana/keys.ts";
import { addr, driver, JUP, json, mockNetwork, rpcContext, RpcError, simulation, tokenEntry, USDC, WSOL } from "./helpers.ts";
import { jupiterLikeTx } from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// Shape of a real api.jup.ag/swap/v1/quote response (SOL -> JUP), trimmed to a two-hop route.
const JUPITER_QUOTE = {
  inputMint: WSOL,
  inAmount: "10000000",
  outputMint: JUP,
  outAmount: "3057580",
  otherAmountThreshold: "3027005",
  swapMode: "ExactIn",
  slippageBps: 100,
  platformFee: null,
  priceImpactPct: "0.0136239010734408",
  routePlan: [
    {
      swapInfo: { ammKey: addr(20), label: "Meteora DLMM", inputMint: WSOL, outputMint: USDC, inAmount: "10000000", outAmount: "620010" },
      percent: 100,
      bps: null,
    },
    { swapInfo: { ammKey: addr(21), label: "Raydium", inputMint: USDC, outputMint: JUP, inAmount: "620010", outAmount: "3057580" }, percent: 100, bps: null },
    { swapInfo: { ammKey: addr(22), label: "Meteora DLMM", inputMint: JUP, outputMint: JUP, inAmount: "1", outAmount: "1" }, percent: 100, bps: null },
  ],
  contextSlot: 479544708,
  timeTaken: 0.0004,
  mostReliableAmmsQuoteReport: { info: { [addr(30)]: "3050000" } },
  transactionVersion: 0,
};
const WALLET = generateSolanaKey();
const REQUEST: SwapQuoteRequest = { assetIn: "native", assetOut: JUP, amountIn: 10_000_000n, slippageBps: 100, wallet: WALLET.address };
const quoteReply = () => json(JUPITER_QUOTE);

describe("quote", () => {
  it("maps a Jupiter quote and keeps the raw response as the payload", async () => {
    const net = mockNetwork({ http: quoteReply });
    const q = await driver().quote(REQUEST);

    expect(q).toMatchObject({
      dex: "jupiter",
      assetIn: "native",
      assetOut: JUP,
      amountIn: 10_000_000n,
      expectedOut: 3_057_580n,
      minOut: 3_027_005n,
      liquidityUsd: null,
      gasEstimate: null,
    });
    // priceImpactPct is a fraction of 1: 0.0136 means 1.36%, i.e. 136 bps.
    expect(q.priceImpactBps).toBe(136);
    expect(q.route).toBe("SOL → JUPy…DvCN via Meteora DLMM, Raydium");
    expect(q.payload).toEqual(JUPITER_QUOTE);
    expect(Math.abs(q.quotedAt - Date.now())).toBeLessThan(1000);
    expect(() => JSON.stringify(q, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).not.toThrow();

    const url = new URL(net.httpCalls[0]!.url);
    expect(`${url.origin}${url.pathname}`).toBe("https://api.jup.ag/swap/v1/quote");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      inputMint: WSOL,
      outputMint: JUP,
      amount: "10000000",
      slippageBps: "100",
      restrictIntermediateTokens: "true",
    });
  });

  it("leaves out the venues that just failed, by the labels its own quotes carry", async () => {
    const net = mockNetwork({ http: quoteReply });
    const q = await driver().quote({ ...REQUEST, excludeVenues: ["Meteora DLMM Pro", "BisonFi", "jupiter-order"] });
    expect(new URL(net.httpCalls[0]!.url).searchParams.get("excludeDexes")).toBe("Meteora DLMM Pro,BisonFi");
    expect(q.venues).toEqual(["Meteora DLMM", "Raydium"]);
  });

  it("uses wSOL for native on either side", async () => {
    mockNetwork({
      http: () => json({ ...JUPITER_QUOTE, inputMint: JUP, outputMint: WSOL, inAmount: "5", routePlan: JUPITER_QUOTE.routePlan.slice(0, 1) }),
    });
    const q = await driver().quote({ ...REQUEST, assetIn: JUP, assetOut: "native", amountIn: 5n });
    expect(q.route).toBe("JUPy…DvCN → SOL via Meteora DLMM");
  });

  it("sends the API key only when configured, and honours a custom base URL", async () => {
    const without = mockNetwork({ http: quoteReply });
    await driver().quote(REQUEST);
    expect(new Headers(without.httpCalls[0]!.init.headers).has("x-api-key")).toBe(false);
    vi.unstubAllGlobals();

    const withKey = mockNetwork({ http: quoteReply });
    await driver({ jupiterApiKey: "k-123", jupiterBaseUrl: "https://jup.example/swap/v1/" }).quote(REQUEST);
    expect(new Headers(withKey.httpCalls[0]!.init.headers).get("x-api-key")).toBe("k-123");
    expect(withKey.httpCalls[0]!.url.startsWith("https://jup.example/swap/v1/quote?")).toBe(true);
    expect(withKey.httpCalls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses to quote on devnet", async () => {
    const net = mockNetwork({ http: quoteReply });
    await expect(driver({ chain: "solana-devnet" }).quote(REQUEST)).rejects.toThrow("Jupiter supports mainnet only");
    expect(net.httpCalls).toHaveLength(0);
  });

  it("rejects bad requests before any network call", async () => {
    const net = mockNetwork({ http: quoteReply });
    const d = driver();
    await expect(d.quote({ ...REQUEST, assetOut: "native" })).rejects.toThrow(/same asset/);
    await expect(d.quote({ ...REQUEST, assetIn: "native", assetOut: WSOL })).rejects.toThrow(/same asset/);
    await expect(d.quote({ ...REQUEST, amountIn: 0n })).rejects.toThrow(/positive/);
    await expect(d.quote({ ...REQUEST, slippageBps: 10_001 })).rejects.toThrow(/slippageBps/);
    await expect(d.quote({ ...REQUEST, assetOut: "0xabc" })).rejects.toThrow(/Invalid Solana address/);
    expect(net.httpCalls).toHaveLength(0);
  });

  it("surfaces Jupiter errors clearly", async () => {
    mockNetwork({ http: () => json({ error: "No routes found", errorCode: "NO_ROUTES_FOUND" }, 400) });
    await expect(driver().quote(REQUEST)).rejects.toThrow("Jupiter quote failed (HTTP 400): No routes found");
    vi.unstubAllGlobals();

    mockNetwork({ http: () => new Response("slow down", { status: 429 }) });
    await expect(driver().quote(REQUEST)).rejects.toThrow(/rate limit/);
    vi.unstubAllGlobals();

    mockNetwork({ http: () => json({ unexpected: true }) });
    await expect(driver().quote(REQUEST)).rejects.toThrow(/unexpected shape/);
  });

  it("rejects a response that is not the swap that was asked for", async () => {
    mockNetwork({ http: () => json({ ...JUPITER_QUOTE, outputMint: WSOL }) });
    await expect(driver().quote(REQUEST)).rejects.toThrow(/different swap/);
    vi.unstubAllGlobals();
    mockNetwork({ http: () => json({ ...JUPITER_QUOTE, inAmount: "9999999" }) });
    await expect(driver().quote(REQUEST)).rejects.toThrow(/different swap/);
  });

  it("rejects a quote whose minimum output is lower than the requested slippage allows", async () => {
    // 3,057,580 at 100 bps of slippage may not be floored below 3,027,004; a spoofed response with a floor of 1 would let the swap pay out nothing.
    mockNetwork({ http: () => json({ ...JUPITER_QUOTE, otherAmountThreshold: "1" }) });
    await expect(driver().quote(REQUEST)).rejects.toThrow(/minimum output of 1, below the 3027004/);
    vi.unstubAllGlobals();
    mockNetwork({ http: () => json({ ...JUPITER_QUOTE, otherAmountThreshold: "3027003" }) });
    await expect(driver().quote(REQUEST)).rejects.toThrow(/below the 3027004/);
    vi.unstubAllGlobals();
    // The floor of the real response (rounded up) and anything above it pass; a tighter slippage asks for a higher floor.
    mockNetwork({ http: () => json({ ...JUPITER_QUOTE, otherAmountThreshold: "3027004" }) });
    await expect(driver().quote(REQUEST)).resolves.toMatchObject({ minOut: 3_027_004n });
    vi.unstubAllGlobals();
    mockNetwork({ http: quoteReply });
    await expect(driver().quote({ ...REQUEST, slippageBps: 50 })).rejects.toThrow(/50 bps/);
  });

  it("reports unknown price impact as null", async () => {
    mockNetwork({ http: () => json({ ...JUPITER_QUOTE, priceImpactPct: "n/a" }) });
    expect((await driver().quote(REQUEST)).priceImpactBps).toBeNull();
  });
});

describe("buildSwap", () => {
  /** The transaction Jupiter would return for the quote. */
  async function unsignedFor(wallet: string): Promise<string> {
    return jupiterLikeTx(wallet);
  }

  async function quoted(): Promise<SwapQuote> {
    mockNetwork({ http: quoteReply });
    const q = await driver().quote(REQUEST);
    vi.unstubAllGlobals();
    return q;
  }

  it("posts the quote and the public key, and returns one unsigned transaction", async () => {
    const q = await quoted();
    const swapTransaction = await unsignedFor(WALLET.address);
    const net = mockNetwork({
      http: () => json({ swapTransaction, lastValidBlockHeight: 479_999_000, prioritizationFeeLamports: 9999, simulationError: null }),
      rpc: { getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }) },
    });

    const txs = await driver().buildSwap(q, WALLET.address, WALLET.address);

    // A swap to the wallet itself: no direct-delivery intent, no destination account, and the tx states who it pays.
    expect(txs).toEqual([
      {
        label: "swap",
        payload: { txBase64: swapTransaction, lastValidBlockHeight: 4242, outAsset: JUP, spend: { mint: "native", amount: "10000000", atMost: true } },
        recipient: WALLET.address,
      },
    ]);
    const call = net.httpCalls[0]!;
    expect(call.url).toBe("https://api.jup.ag/swap/v1/swap");
    expect(call.init.method).toBe("POST");
    const body = JSON.parse(String(call.init.body));
    expect(body).toEqual({
      quoteResponse: JUPITER_QUOTE,
      userPublicKey: WALLET.address,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 200_000, priorityLevel: "high" } },
    });
    // Nothing secret goes over the wire: the body holds the public key only.
    expect(String(call.init.body)).not.toContain(getBase58Decoder().decode(WALLET.secret));
  });

  it("caps the priority fee at the configured maximum", async () => {
    const q = await quoted();
    const swapTransaction = await unsignedFor(WALLET.address);
    const net = mockNetwork({
      http: () => json({ swapTransaction, lastValidBlockHeight: 1 }),
      rpc: { getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }) },
    });
    await driver({ priorityFeeMaxLamports: 12_345 }).buildSwap(q, WALLET.address, WALLET.address);
    const body = JSON.parse(String(net.httpCalls[0]!.init.body));
    expect(body.prioritizationFeeLamports.priorityLevelWithMaxLamports.maxLamports).toBe(12_345);
  });

  it("treats a recipient other than the wallet as a direct-delivery request, never as a swap to the wallet (see direct.test.ts)", async () => {
    // With no RPC to answer the mint lookups nothing is built, and Jupiter is never asked.
    const q = await quoted();
    const net = mockNetwork({ http: () => json({}) });
    await expect(driver().buildSwap(q, WALLET.address, addr(8))).rejects.toThrow();
    expect(net.httpCalls).toHaveLength(0);
  });

  it("refuses a quote older than 30 seconds", async () => {
    const q = await quoted();
    const net = mockNetwork({ http: () => json({}) });
    vi.useFakeTimers({ now: q.quotedAt + 30_001, toFake: ["Date"] });
    await expect(driver().buildSwap(q, WALLET.address, WALLET.address)).rejects.toThrow(/older than 30 seconds/);
    vi.setSystemTime(q.quotedAt + 29_000);
    net.httpCalls.length = 0;
    await expect(driver().buildSwap(q, WALLET.address, WALLET.address)).rejects.not.toThrow(/older than 30 seconds/);
  });

  it("refuses a payload that does not belong to the quote", async () => {
    const q = await quoted();
    mockNetwork({ http: () => json({}) });
    await expect(driver().buildSwap({ ...q, amountIn: 1n }, WALLET.address, WALLET.address)).rejects.toThrow(/does not match/);
    await expect(driver().buildSwap({ ...q, payload: { nope: 1 } }, WALLET.address, WALLET.address)).rejects.toThrow(/does not match/);
  });

  it("refuses to build on devnet", async () => {
    const q = await quoted();
    await expect(driver({ chain: "solana-devnet" }).buildSwap(q, WALLET.address, WALLET.address)).rejects.toThrow("Jupiter supports mainnet only");
  });

  it("refuses a transaction that Jupiter itself could not simulate, or that needs foreign signers or another fee payer", async () => {
    const q = await quoted();
    const own = await unsignedFor(WALLET.address);
    const foreign = await unsignedFor(addr(60));

    mockNetwork({ http: () => json({ swapTransaction: own, lastValidBlockHeight: 1, simulationError: { errorCode: "X", error: "boom" } }) });
    await expect(driver().buildSwap(q, WALLET.address, WALLET.address)).rejects.toThrow(/boom/);
    vi.unstubAllGlobals();

    mockNetwork({ http: () => json({ swapTransaction: foreign, lastValidBlockHeight: 1 }) });
    await expect(driver().buildSwap(q, WALLET.address, WALLET.address)).rejects.toThrow(/signers other than the wallet/);
    vi.unstubAllGlobals();

    mockNetwork({ http: () => json({ swapTransaction: own }) });
    await expect(driver().buildSwap(q, WALLET.address, WALLET.address)).rejects.toThrow(/unexpected shape/);
  });
});

describe("sign / broadcast", () => {
  async function transfer(wallet: string) {
    mockNetwork({ rpc: { getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }) } });
    const [tx] = await driver().buildTransfer(wallet, "native", addr(5), 1_000n);
    vi.unstubAllGlobals();
    return tx!;
  }

  it("signs locally with the wallet key: the signature verifies and the hash is the base58 signature", async () => {
    const tx = await transfer(WALLET.address);
    const signed = await driver().sign(tx, WALLET.secret);

    const wire = getTransactionDecoder().decode(getBase64Encoder().encode(signed.raw));
    const signature = wire.signatures[WALLET.address as keyof typeof wire.signatures]!;
    expect(signature).toHaveLength(64);
    expect(getBase58Decoder().decode(signature)).toBe(signed.hash);
    expect(ed25519.verify(signature, Uint8Array.from(wire.messageBytes), ed25519.getPublicKey(WALLET.secret.slice(0, 32)))).toBe(true);
    expect(signed.validity).toEqual({ lastValidHeight: "4242" });
    // The signed blob carries the signature only, never the secret.
    expect(Buffer.from(signed.raw, "base64").includes(Buffer.from(WALLET.secret.slice(0, 32)))).toBe(false);
  });

  it("is deterministic: signing twice gives the same hash", async () => {
    const tx = await transfer(WALLET.address);
    const d = driver();
    expect((await d.sign(tx, WALLET.secret)).hash).toBe((await d.sign(tx, WALLET.secret)).hash);
  });

  it("refuses a key that is not the transaction's wallet, a corrupt key and a foreign payload", async () => {
    const tx = await transfer(WALLET.address);
    await expect(driver().sign(tx, generateSolanaKey().secret)).rejects.toThrow(/different wallet/);
    const corrupt = WALLET.secret.slice();
    corrupt[50] = corrupt[50]! ^ 1;
    await expect(driver().sign(tx, corrupt)).rejects.toThrow();
    await expect(driver().sign({ label: "x", payload: { to: "0x" } }, WALLET.secret)).rejects.toThrow(/no Solana payload/);
  });

  it("broadcasts base64 with preflight on and no RPC retries", async () => {
    const tx = await transfer(WALLET.address);
    const signed = await driver().sign(tx, WALLET.secret);
    const net = mockNetwork({ rpc: { sendTransaction: () => signed.hash } });
    await driver().broadcast(signed);
    expect(net.calls("sendTransaction")[0]!.params).toEqual([
      signed.raw,
      { encoding: "base64", skipPreflight: false, maxRetries: 0, preflightCommitment: "confirmed" },
    ]);
  });

  it("a resend of bytes a node already took skips preflight: the same bytes, not checked again", async () => {
    const signed = await driver().sign(await transfer(WALLET.address), WALLET.secret);
    const net = mockNetwork({ rpc: { sendTransaction: () => signed.hash } });
    await driver().broadcast(signed, { resend: true });
    expect(net.calls("sendTransaction")[0]!.params).toEqual([signed.raw, expect.objectContaining({ skipPreflight: true })]);
  });

  it("asks to be sent again at every look of the engine (1.5 s apart at least), and every send is the same signed bytes", async () => {
    const tx = await transfer(WALLET.address);
    const signed = await driver().sign(tx, WALLET.secret);
    const net = mockNetwork({ rpc: { sendTransaction: () => signed.hash } });
    const d = driver();
    expect(d.rebroadcastMs).toBe(1_500);
    await d.broadcast(signed);
    await d.broadcast(signed);
    const [first, second] = net.calls("sendTransaction");
    expect(second!.params).toEqual(first!.params);
    expect(first!.params[0]).toBe(signed.raw);
  });

  it("treats an already processed transaction as success and rethrows real failures", async () => {
    const tx = await transfer(WALLET.address);
    const signed = await driver().sign(tx, WALLET.secret);

    mockNetwork({
      rpc: {
        sendTransaction: () =>
          new RpcError(-32002, "Transaction simulation failed: This transaction has already been processed", {
            accounts: null,
            err: "AlreadyProcessed",
            logs: [],
            unitsConsumed: 0,
          }),
      },
    });
    await expect(driver().broadcast(signed)).resolves.toBeUndefined();
    vi.unstubAllGlobals();

    mockNetwork({
      rpc: {
        sendTransaction: () =>
          new RpcError(-32002, "Transaction simulation failed: Blockhash not found", { accounts: null, err: "BlockhashNotFound", logs: [], unitsConsumed: 0 }),
      },
    });
    await expect(driver().broadcast(signed)).rejects.toThrow();
  });
});

describe("the simulation proves what a swap to the wallet itself takes", () => {
  const LAMPORTS = 1_000_000_000;
  const W = WALLET.address;
  /** Builds the plain swap of `assetIn` for real, then simulates it with the balances given. */
  async function simulated(assetIn: string, balances: Record<string, unknown>, assetOut = JUP) {
    const mint = assetIn === "native" ? WSOL : assetIn;
    mockNetwork({ http: () => json({ ...JUPITER_QUOTE, inputMint: mint, outputMint: assetOut }) });
    const q = await driver().quote({ ...REQUEST, assetIn, assetOut });
    vi.unstubAllGlobals();
    const swapTransaction = await jupiterLikeTx(W, [], 1_000n, { inputMint: mint, outputMint: assetOut, inAmount: 10_000_000n, quotedOut: 3_057_580n });
    mockNetwork({
      http: () => json({ swapTransaction, lastValidBlockHeight: 1 }),
      rpc: {
        getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }),
        getFeeForMessage: () => rpcContext(5_000),
        simulateTransaction: () => simulation(balances),
        // The rent of a 179-byte account at the rate these balances were recorded at (6,960 lamports a byte): what the allowance is made of.
        getMinimumBalanceForRentExemption: () => 2_136_720,
      },
    });
    const [tx] = await driver().buildSwap(q, W, W);
    return driver().simulate(tx!, W);
  }
  const usdcSwap = (spent: bigint, over: Record<string, unknown> = {}) => ({
    preBalances: [LAMPORTS],
    postBalances: [LAMPORTS - 5_000 - 2_039_280],
    preTokenBalances: [tokenEntry(1, USDC, W, 50_000_000n)],
    postTokenBalances: [tokenEntry(1, USDC, W, 50_000_000n - spent), tokenEntry(2, JUP, W, 3_050_000n)],
    ...over,
  });

  it("passes when the wallet gives the input, or a little less, and the rent of its new account", async () => {
    expect(await simulated(USDC, usdcSwap(10_000_000n))).toMatchObject({ ok: true, amountOut: 3_050_000n });
    expect(await simulated(USDC, usdcSwap(9_999_000n))).toMatchObject({ ok: true });
  });

  it("refuses more of the input, another token, more SOL than fee and rent, and an answer without balances", async () => {
    expect(await simulated(USDC, usdcSwap(10_000_001n))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^Safety check failed: .*more than the 10000000/),
    });
    const other = usdcSwap(10_000_000n);
    other.preTokenBalances.push(tokenEntry(3, addr(50), W, 5n));
    other.postTokenBalances.push(tokenEntry(3, addr(50), W, 4n));
    expect(await simulated(USDC, other)).toMatchObject({ ok: false, error: expect.stringMatching(/another token/) });
    expect(await simulated(USDC, usdcSwap(10_000_000n, { postBalances: [LAMPORTS - 6_000_000] }))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/lamports of SOL/),
    });
    expect(await simulated(USDC, usdcSwap(10_000_000n, { preTokenBalances: null }))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/did not return/),
    });
  });

  it("counts wrapped SOL as SOL: closing the wallet's own wSOL account is no loss, taking it is", async () => {
    const held = (after: number) => ({
      preBalances: [LAMPORTS],
      postBalances: [after],
      preTokenBalances: [tokenEntry(1, WSOL, W, 70_000_000n)],
      postTokenBalances: [tokenEntry(2, JUP, W, 3_050_000n)],
    });
    expect(await simulated("native", held(LAMPORTS - 10_000_000 - 5_000 + 70_000_000))).toMatchObject({ ok: true });
    expect(await simulated("native", held(LAMPORTS - 10_000_000 - 5_000))).toMatchObject({ ok: false, error: expect.stringMatching(/lamports of SOL/) });
  });

  it("measures a buy of wrapped SOL in the SOL it pays, and still shows a short one", async () => {
    const buy = (lamports: number) =>
      usdcSwap(10_000_000n, { postBalances: [LAMPORTS - 5_000 + lamports], postTokenBalances: [tokenEntry(1, USDC, W, 40_000_000n)] });
    expect(await simulated(USDC, buy(3_050_000), WSOL)).toMatchObject({ ok: true, amountOut: 3_050_000n });
    expect(await simulated(USDC, buy(1_000), WSOL)).toMatchObject({ ok: true, amountOut: 1_000n });
  });
});
