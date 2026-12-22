import { getBase58Decoder, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DirectUnsupportedError, type PreparedTx } from "../../src/chains/types.ts";
import {
  A,
  ATTACKER,
  B,
  deliver,
  exampleRent,
  expectNothingSigned,
  makeQuote,
  messageBytesOf,
  pda,
  routeTx,
  verifySignature,
  watchedDriver,
  world,
} from "./direct-world.ts";
import {
  addr,
  ATA_PROGRAM,
  JUP,
  JUPITER_PROGRAM,
  parsedMint,
  parsedTokenAccount,
  prefundedSystemAccount,
  TOKEN_2022,
  TOKEN_PROGRAM,
  USDC,
  WSOL,
} from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const refusal = (reason: RegExp) => expect.objectContaining({ name: "DirectUnsupportedError", reason: expect.stringMatching(reason) });

describe("direct delivery: the recipient's account exists (SPL)", () => {
  it("asks Jupiter to pay the recipient's canonical account and returns one swap carrying the approved intent", async () => {
    const w = await world();
    const { d } = watchedDriver();
    const txs = await d.buildSwap(makeQuote(), A, B);

    expect(txs).toHaveLength(1);
    // The tx states who it pays, so the engine can refuse a swap that does not pay the address it chose.
    expect(txs[0]).toMatchObject({ label: "swap", recipient: B });
    expect(txs[0]!.requoteAfter).toBeUndefined();
    expect(txs[0]!.costs).toBeUndefined();
    expect(txs[0]!.payload).toMatchObject({
      outAsset: JUP,
      direct: {
        recipient: B,
        destinationAta: w.outAta,
        inputMint: USDC,
        outputMint: JUP,
        amountIn: "10000000",
        minOut: "3027005",
        inputTokenProgram: TOKEN_PROGRAM,
        outputTokenProgram: TOKEN_PROGRAM,
      },
    });
    const body = w.swapBodies()[0]!;
    expect(body).toMatchObject({ userPublicKey: A, destinationTokenAccount: w.outAta, wrapAndUnwrapSol: true });
    expect(body).not.toHaveProperty("nativeDestinationAccount");
    // The mint's program and the account's state came from our RPC, not from the aggregator.
    expect(w.net.calls("getAccountInfo").map((c) => c.params[0])).toEqual([JUP, USDC, w.outAta]);
    expect(w.net.calls("sendTransaction")).toHaveLength(0);
    // Everything in the payload survives being stored as JSON between building and signing.
    expect(() => JSON.stringify(txs)).not.toThrow();
  });

  it("proves delivery by simulating the exact bytes with the three accounts that matter, and reports the amount at the recipient", async () => {
    const w = await world();
    const { d } = watchedDriver();
    const [tx] = await d.buildSwap(makeQuote(), A, B);
    const sim = await d.simulate(tx!, A);

    expect(sim).toMatchObject({ ok: true, error: null, fee: 5200n, amountOut: BigInt(3_100_000) });
    const [txBase64, config] = w.net.calls("simulateTransaction")[0]!.params as [
      string,
      { accounts: { addresses: string[]; encoding: string }; sigVerify: boolean; replaceRecentBlockhash: boolean },
    ];
    expect(txBase64).toBe((tx!.payload as { txBase64: string }).txBase64);
    expect(config.accounts).toEqual({ addresses: [w.inAta, A, w.outAta, w.ownOutAta], encoding: "base64" });
    expect(config).toMatchObject({ sigVerify: false, replaceRecentBlockhash: true });
    expect(w.net.calls("getMultipleAccounts")[0]!.params[0]).toEqual([w.inAta, A, w.outAta, w.ownOutAta]);
  });

  it("signs exactly the validated message and broadcasts it; the signature covers those bytes", async () => {
    const w = await world();
    const { d, sign, broadcast } = watchedDriver();
    const txs = await d.buildSwap(makeQuote(), A, B);
    const built = (txs[0]!.payload as { txBase64: string }).txBase64;

    await deliver(d, txs);

    expect(sign).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledTimes(1);
    const signed = await sign.mock.results[0]!.value;
    expect(verifySignature(signed.raw, A)).toBe(true);
    expect(Buffer.from(messageBytesOf(signed.raw)).equals(Buffer.from(messageBytesOf(built)))).toBe(true);
    expect(getBase58Decoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(signed.raw)).signatures[A as never]!)).toBe(signed.hash);
    expect(w.sent).toEqual([signed.raw]);
  });

  it("works from a payload that was stored as JSON and restored after a restart", async () => {
    const w = await world();
    const built = watchedDriver().d;
    const stored = JSON.parse(JSON.stringify(await built.buildSwap(makeQuote(), A, B))) as PreparedTx[];
    const { d, sign } = watchedDriver();
    await deliver(d, stored);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(w.sent).toHaveLength(1);
  });

  it("a recipient equal to the wallet keeps the old behaviour: no account lookups, no destination", async () => {
    const w = await world();
    // With no destinationTokenAccount in the request Jupiter names none.
    w.swapTransaction = () => routeTx(w, { destination: JUPITER_PROGRAM });
    const { d } = watchedDriver();
    const [tx] = await d.buildSwap(makeQuote(), A, A);
    expect(w.net.calls("getAccountInfo")).toHaveLength(0);
    expect(w.swapBodies()[0]).not.toHaveProperty("destinationTokenAccount");
    expect((tx!.payload as { direct?: unknown }).direct).toBeUndefined();
  });
});

describe("direct delivery: the recipient's account is missing", () => {
  it("returns only a creation transaction with the rent, flagged requoteAfter, and asks Jupiter for nothing", async () => {
    const w = await world({ recipientAccount: null });
    const { d, sign } = watchedDriver();
    const txs = await d.buildSwap(makeQuote(), A, B);

    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({ label: "create-recipient-account", requoteAfter: true, costs: { rentNative: String(exampleRent(165)) } });
    expect(txs[0]!.costs!.rentNative).toBe("2039280");
    expect(txs[0]!.recipient).toBeUndefined(); // not a swap: it pays nobody
    expect(w.swapBodies()).toHaveLength(0);
    expect(w.net.httpCalls).toHaveLength(0);
    // The rent is asked of the RPC for the account's real size.
    expect(w.net.calls("getMinimumBalanceForRentExemption")[0]!.params[0]).toBe(165);

    // It is the wallet's own, narrow transaction: one idempotent ATA creation naming the recipient as owner.
    const msg = getCompiledTransactionMessageDecoder().decode(
      getTransactionDecoder().decode(getBase64Encoder().encode((txs[0]!.payload as { txBase64: string }).txBase64)).messageBytes,
    );
    if (!("instructions" in msg)) throw new Error("unexpected message version");
    const keys = msg.staticAccounts.map(String);
    const create = msg.instructions.find((i) => keys[i.programAddressIndex] === ATA_PROGRAM)!;
    expect([...create.data!]).toEqual([1]);
    expect(create.accountIndices!.map((i) => keys[i])).toEqual([A, w.outAta, B, JUP, "11111111111111111111111111111111", TOKEN_PROGRAM]);

    const sim = await d.simulate(txs[0]!, A);
    expect(sim.ok).toBe(true);
    expect(sim.amountOut).toBeNull();
    await deliver(d, txs);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("then, once the account exists and the engine has re-quoted, builds the swap to it", async () => {
    const w = await world({ recipientAccount: null });
    const { d } = watchedDriver();
    const [prep] = await d.buildSwap(makeQuote(), A, B);
    expect(prep!.requoteAfter).toBe(true);

    // The creation lands: the account now exists, empty.
    w.parsed.set(w.outAta, parsedTokenAccount({ mint: JUP, owner: B, amount: 0n }));
    const [swap] = await d.buildSwap(makeQuote({ quotedAt: Date.now() }), A, B);
    expect(swap).toMatchObject({ label: "swap" });
    expect(swap!.requoteAfter).toBeUndefined();
    expect(w.swapBodies()).toHaveLength(1);
  });

  it("treats an address that only holds lamports (someone pre-funded it) as missing: the creation still works there", async () => {
    const w = await world({ recipientAccount: prefundedSystemAccount() });
    const [tx] = await watchedDriver().d.buildSwap(makeQuote(), A, B);
    expect(tx).toMatchObject({ label: "create-recipient-account", requoteAfter: true });
    expect(w.swapBodies()).toHaveLength(0);
  });

  it("is safe to run twice or concurrently: the same idempotent instruction, and an account created meanwhile turns the next step into the swap", async () => {
    const w = await world({ recipientAccount: null });
    const { d } = watchedDriver();
    const [first, second] = await Promise.all([d.buildSwap(makeQuote(), A, B), d.buildSwap(makeQuote(), A, B)]);
    const instructionOf = (tx: PreparedTx) => {
      const { txBase64 } = tx.payload as { txBase64: string };
      const msg = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(txBase64)).messageBytes);
      return "instructions" in msg ? msg.instructions.map((i) => [...(i.data ?? [])]) : [];
    };
    expect(instructionOf(first![0]!)).toEqual(instructionOf(second![0]!));

    // Another party creates the account before ours is sent: our creation still simulates and signs (it is a no-op on chain),
    // and the following build goes straight to the swap.
    w.parsed.set(w.outAta, parsedTokenAccount({ mint: JUP, owner: B, amount: 0n }));
    expect((await d.simulate(first![0]!, A)).ok).toBe(true);
    expect(await d.buildSwap(makeQuote(), A, B)).toMatchObject([{ label: "swap" }]);
  });

  it("works for Token-2022 with harmless extensions, sized for the extra bytes of the associated account", async () => {
    const harmless = parsedMint({
      program: TOKEN_2022,
      extensions: [
        { extension: "metadataPointer", state: {} },
        { extension: "tokenMetadata", state: { name: "x", symbol: "X" } },
      ],
    });
    const w = await world({ recipientAccount: null, outMint: harmless, outProgram: TOKEN_2022 });
    const [tx] = await watchedDriver().d.buildSwap(makeQuote(), A, B);
    expect(tx).toMatchObject({ label: "create-recipient-account", requoteAfter: true, costs: { rentNative: String(exampleRent(170)) } });
    expect(w.net.calls("getMinimumBalanceForRentExemption")[0]!.params[0]).toBe(170);
    expect((tx!.payload as { prep: unknown }).prep).toMatchObject({ recipient: B, mint: JUP, tokenProgram: TOKEN_2022, ata: await pda(B, JUP, TOKEN_2022) });
  });
});

describe("direct delivery: what the recipient's account must be", () => {
  const cases: [string, unknown, RegExp][] = [
    ["owned by someone else", parsedTokenAccount({ mint: JUP, owner: ATTACKER }), /owned by someone else/],
    ["of another mint", parsedTokenAccount({ mint: USDC, owner: B }), /different mint/],
    ["frozen", parsedTokenAccount({ mint: JUP, owner: B, state: "frozen" }), /frozen/],
    ["not initialized", parsedTokenAccount({ mint: JUP, owner: B, state: "uninitialized" }), /uninitialized/],
    ["held by the other token program", parsedTokenAccount({ mint: JUP, owner: B, program: TOKEN_2022 }), /held by program/],
    ["held by an unrelated program", { ...parsedTokenAccount({ mint: JUP, owner: B }), owner: addr(55) }, /held by program/],
    [
      "not a token account at all",
      { data: ["AAAA", "base64"], executable: false, lamports: 1, owner: TOKEN_PROGRAM, rentEpoch: 0, space: 4 },
      /could not be read/,
    ],
  ];
  it.each(cases)("refuses an account that is %s", async (_name, account, reason) => {
    const w = await world({ recipientAccount: account });
    const { d, sign, broadcast } = watchedDriver();
    await expect(d.buildSwap(makeQuote(), A, B)).rejects.toThrow(DirectUnsupportedError);
    await expect(d.buildSwap(makeQuote(), A, B)).rejects.toEqual(refusal(reason));
    expect(w.swapBodies()).toHaveLength(0);
    expectNothingSigned(w, { sign, broadcast });
  });

  it("refuses a Token-2022 account carrying an extension that is not known to be harmless, and takes immutable owner", async () => {
    const t22 = parsedMint({ program: TOKEN_2022 });
    // The canonical address under Token-2022 differs from the SPL one: the lookup must use the mint's real program.
    const ata22 = await pda(B, JUP, TOKEN_2022);
    expect(ata22).not.toBe(await pda(B, JUP));
    const w = await world({
      outMint: t22,
      outProgram: TOKEN_2022,
      recipientAccount: parsedTokenAccount({ program: TOKEN_2022, mint: JUP, owner: B, extensions: [{ extension: "memoTransfer" }] }),
    });
    await expect(watchedDriver().d.buildSwap(makeQuote(), A, B)).rejects.toEqual(refusal(/memoTransfer/));

    w.parsed.set(ata22, parsedTokenAccount({ program: TOKEN_2022, mint: JUP, owner: B, extensions: [{ extension: "immutableOwner" }] }));
    const [tx] = await watchedDriver().d.buildSwap(makeQuote(), A, B);
    expect(tx).toMatchObject({ label: "swap", payload: { direct: { destinationAta: ata22, outputTokenProgram: TOKEN_2022 } } });
    expect(w.swapBodies()[0]).toMatchObject({ destinationTokenAccount: ata22 });
  });
});

describe("direct delivery: Token-2022 mints", () => {
  const ext = (extension: string, state: unknown = {}) => parsedMint({ program: TOKEN_2022, extensions: [{ extension, state }] });
  const unsupported: [string, unknown, RegExp][] = [
    [
      "a transfer fee",
      ext("transferFeeConfig", { newerTransferFee: { transferFeeBasisPoints: 0 }, olderTransferFee: { transferFeeBasisPoints: 0 } }),
      /transfer fee/,
    ],
    ["a transfer hook", ext("transferHook", { programId: addr(44) }), /transfer hook/],
    ["non-transferable", ext("nonTransferable"), /non-transferable/],
    ["confidential transfers", ext("confidentialTransferMint"), /confidential/],
    ["a permanent delegate", ext("permanentDelegate", { delegate: addr(45) }), /permanent delegate/],
    ["new accounts that start frozen", ext("defaultAccountState", { accountState: "frozen" }), /start frozen/],
    ["a pausable mint", ext("pausableConfig"), /paused/],
    ["interest-bearing display amounts", ext("interestBearingConfig"), /interest-bearing/],
    ["an extension nobody has heard of", ext("quantumBlockchain"), /unknown Token-2022 mint extension "quantumBlockchain"/],
    [
      "a harmless extension next to a transfer fee",
      parsedMint({
        program: TOKEN_2022,
        extensions: [
          { extension: "metadataPointer", state: {} },
          { extension: "transferFeeConfig", state: {} },
        ],
      }),
      /transfer fee/,
    ],
  ];
  it.each(unsupported)("refuses a mint with %s", async (_name, mint, reason) => {
    const w = await world({ outMint: mint });
    const { d, sign, broadcast } = watchedDriver();
    await expect(d.buildSwap(makeQuote(), A, B)).rejects.toEqual(refusal(reason));
    expect(w.swapBodies()).toHaveLength(0);
    // No account is created either: nothing is spent on a route that cannot be delivered.
    expect(w.net.calls("getMinimumBalanceForRentExemption")).toHaveLength(0);
    expectNothingSigned(w, { sign, broadcast });
  });

  it("accepts metadata, group and mint-close extensions and a default state of initialized", async () => {
    for (const extension of [
      { extension: "metadataPointer" },
      { extension: "tokenMetadata" },
      { extension: "groupPointer" },
      { extension: "mintCloseAuthority" },
      { extension: "defaultAccountState", state: { accountState: "initialized" } },
    ]) {
      const mint = parsedMint({ program: TOKEN_2022, extensions: [extension] });
      await world({
        outMint: mint,
        outProgram: TOKEN_2022,
        recipientAccount: parsedTokenAccount({ program: TOKEN_2022, mint: JUP, owner: B, extensions: [{ extension: "immutableOwner" }] }),
      });
      const [tx] = await watchedDriver().d.buildSwap(makeQuote(), A, B);
      expect(tx, extension.extension).toMatchObject({ label: "swap" });
    }
  });

  it("refuses an output that is not a token mint, and an input that is not one", async () => {
    const notMint = { ...parsedMint(), owner: addr(56) };
    let w = await world({ outMint: notMint });
    await expect(watchedDriver().d.buildSwap(makeQuote(), A, B)).rejects.toEqual(refusal(/not an SPL token mint/));
    w = await world();
    w.parsed.delete(USDC);
    await expect(watchedDriver().d.buildSwap(makeQuote(), A, B)).rejects.toEqual(refusal(/input is not an SPL token mint/));
  });
});

describe("direct delivery: native SOL and wrapped SOL", () => {
  it.each([
    ["native", "native"],
    ["the wSOL mint", WSOL],
  ])("refuses %s as the output before touching the network", async (_name, assetOut) => {
    const w = await world();
    const { d, sign, broadcast } = watchedDriver();
    await expect(d.buildSwap(makeQuote({ assetOut }), A, B)).rejects.toEqual(refusal(/native SOL delivery unverified/));
    expect(w.net.rpcCalls).toHaveLength(0);
    expect(w.net.httpCalls).toHaveLength(0);
    expectNothingSigned(w, { sign, broadcast });
  });

  it("still sells into native SOL for the wallet itself (old behaviour)", async () => {
    const w = await world();
    const own = await pda(A, WSOL);
    w.swapTransaction = () => routeTx(w, { destination: own, userDestination: own, destinationMint: WSOL, lookup: undefined, before: [] });
    const [tx] = await watchedDriver().d.buildSwap(makeQuote({ assetOut: "native" }), A, A);
    expect(tx).toMatchObject({ label: "swap", payload: { outAsset: "native" } });
    expect(w.swapBodies()[0]).not.toHaveProperty("destinationTokenAccount");
  });
});

describe("direct delivery: where it cannot run", () => {
  it("says the route is unavailable on devnet, which has no Jupiter", async () => {
    const w = await world();
    const { d, sign, broadcast } = watchedDriver({ chain: "solana-devnet" });
    await expect(d.buildSwap(makeQuote(), A, B)).rejects.toEqual(refusal(/route unavailable/));
    expect(w.net.rpcCalls).toHaveLength(0);
    expectNothingSigned(w, { sign, broadcast });
  });

  it("refuses an expired quote before any network call", async () => {
    const w = await world();
    const { d, sign, broadcast } = watchedDriver();
    await expect(d.buildSwap(makeQuote({ quotedAt: Date.now() - 31_000 }), A, B)).rejects.toThrow(/older than 30 seconds/);
    expect(w.net.rpcCalls).toHaveLength(0);
    expect(w.net.httpCalls).toHaveLength(0);
    expectNothingSigned(w, { sign, broadcast });
  });

  it("refuses a quote whose payload does not belong to it, or that is not exact-input", async () => {
    await world();
    const { d } = watchedDriver();
    await expect(d.buildSwap(makeQuote({}, { inAmount: "9" }), A, B)).rejects.toThrow(/does not match/);
    await expect(d.buildSwap(makeQuote({}, { otherAmountThreshold: "1" }), A, B)).rejects.toThrow(/does not match/);
    await expect(d.buildSwap(makeQuote({}, { swapMode: "ExactOut" }), A, B)).rejects.toEqual(refusal(/exact-input/));
  });

  it("does not hide an RPC outage as an unsupported route: it throws, nothing is built", async () => {
    const w = await world();
    w.failing.add("getAccountInfo");
    await expect(watchedDriver().d.buildSwap(makeQuote(), A, B)).rejects.not.toBeInstanceOf(DirectUnsupportedError);
    expect(w.swapBodies()).toHaveLength(0);
  });
});
