import { AccountRole, address } from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DirectUnsupportedError, type PreparedTx } from "../../src/chains/types.ts";
import {
  A,
  AMOUNT_IN,
  ATTACKER,
  B,
  deliver,
  expectNothingSigned,
  FEE,
  KEY,
  makeQuote,
  okSimulation,
  OUT_BEFORE,
  OWN_ACCOUNT_RENT,
  pda,
  QUOTED_OUT,
  RECEIVED,
  routeTx,
  watchedDriver,
  WALLET_LAMPORTS,
  world,
  type World,
} from "./direct-world.ts";
import {
  addr,
  driver,
  JUP,
  mockNetwork,
  parsedTx,
  rawSystemAccount,
  rawTokenAccount,
  rpcContext,
  sig,
  tokenEntry,
  TOKEN_PROGRAM,
  USDC,
  type RouteTxOptions,
} from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** The wallet's own output account after a swap that opened it: owned by the wallet, empty, holding only its rent. */
const OWN_OUT = rawTokenAccount({ mint: JUP, owner: A, amount: 0n, lamports: OWN_ACCOUNT_RENT });
const OK_LAMPORTS = WALLET_LAMPORTS - FEE - OWN_ACCOUNT_RENT;

const refusal = (reason: RegExp) => expect.objectContaining({ name: "DirectUnsupportedError", reason: expect.stringMatching(reason) });

/** The route transaction the fake Jupiter answers with, with one thing changed. */
const hostileRoute = (w: World, over: Partial<RouteTxOptions>) => routeTx(w, over);

describe("an untrusted aggregator answer is refused before anything is signed", () => {
  type Hostile = [
    name: string,
    change: (w: World) => Promise<Partial<RouteTxOptions>> | Partial<RouteTxOptions>,
    kind: "refused" | "unsupported",
    message: RegExp,
  ];
  const cases: Hostile[] = [
    ["a substituted recipient", async () => ({ destination: await pda(ATTACKER, JUP) }), "refused", /destination .* is not the recipient's token account/],
    ["a user destination of someone else's", async () => ({ userDestination: await pda(ATTACKER, JUP) }), "refused", /user destination/],
    ["a platform fee account", () => ({ platformFee: ATTACKER }), "refused", /platform fee/],
    ["a platform fee in basis points", () => ({ platformFeeBps: 100 }), "refused", /platform fee/],
    ["more input than approved", () => ({ inAmount: AMOUNT_IN + 1n }), "refused", /instead of/],
    ["a minimum below the approved one", () => ({ quotedOut: 2_000_000n }), "refused", /minimum output/],
    ["a priority fee over the cap", () => ({ priceMicroLamports: 50_000_000_000n }), "refused", /Priority fee/],
    ["another transfer authority", () => ({ authority: ATTACKER }), "refused", /transfer authority/],
    ["another source account", async () => ({ source: await pda(ATTACKER, USDC) }), "refused", /source/],
    ["an unknown Jupiter instruction", () => ({ form: "unknown" }), "unsupported", /Unsupported Jupiter instruction/],
    ["an exact-out route", () => ({ form: "sharedExactOut" }), "unsupported", /Unsupported Jupiter instruction/],
    ["a destination behind a lookup table", (w) => ({ lookup: [w.outAta] }), "unsupported", /lookup table/],
  ];

  it.each(cases)("%s", async (_name, change, kind, message) => {
    const w = await world();
    const over = await change(w);
    w.swapTransaction = () => hostileRoute(w, over);
    const { d, sign, broadcast } = watchedDriver();

    const err = await d.buildSwap(makeQuote(), A, B).then(
      (txs) =>
        deliver(d, txs).then(
          () => null,
          (e: unknown) => e,
        ),
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(Error);
    if (kind === "unsupported") expect(err).toEqual(refusal(message));
    else {
      expect(err).not.toBeInstanceOf(DirectUnsupportedError);
      expect((err as Error).message).toMatch(message);
    }
    expectNothingSigned(w, { sign, broadcast });
  });

  it("an extra signer: refused even though the wallet is the fee payer", async () => {
    const w = await world();
    w.swapTransaction = () => hostileRoute(w, { extraSigner: ATTACKER });
    const { d, sign, broadcast } = watchedDriver();
    await expect(d.buildSwap(makeQuote(), A, B)).rejects.toThrow(/signers other than the wallet/);
    expectNothingSigned(w, { sign, broadcast });
  });

  it("a transaction Jupiter's own simulation says fails", async () => {
    const w = await world();
    w.jupiterSimulationError = { error: "boom" };
    const { d, sign, broadcast } = watchedDriver();
    await expect(d.buildSwap(makeQuote(), A, B)).rejects.toThrow(/boom/);
    expectNothingSigned(w, { sign, broadcast });
  });

  it("a route whose real arguments differ from the approved ones, hidden in front of a copy of them: refused to the owner's policy, nothing signed", async () => {
    // The program reads the arguments from the front and ignores bytes after them. Here the front asks for twice the approved input
    // and the last 19 bytes repeat the approved arguments: the guard parses forward and refuses data the arguments do not end.
    const w = await world();
    const le = (n: bigint) => Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));
    w.swapTransaction = () => hostileRoute(w, { inAmount: AMOUNT_IN * 2n, trailing: [...le(AMOUNT_IN), ...le(QUOTED_OUT), 100, 0, 0] });
    const { d, sign, broadcast } = watchedDriver();
    await expect(d.buildSwap(makeQuote(), A, B)).rejects.toThrow(/arguments do not end the data/);
    expectNothingSigned(w, { sign, broadcast });
  });
});

describe("the simulation proof", () => {
  const sim = async (over: Record<string, unknown>, solInput = false, prepare: (w: World) => void = () => undefined) => {
    const w = await world({ solInput });
    prepare(w);
    w.simulate = () => okSimulation(w, solInput, over);
    const { d, sign, broadcast } = watchedDriver();
    const txs = await d.buildSwap(makeQuote(solInput ? { assetIn: "native" } : {}), A, B);
    return { w, d, sign, broadcast, txs, result: await d.simulate(txs[0]!, A) };
  };
  const post = (inAmount: bigint, lamports: number, outAmount: bigint, extra: Record<string, unknown> = {}) => ({
    accounts: [
      rawTokenAccount({ mint: USDC, owner: A, amount: inAmount, ...extra }),
      rawSystemAccount(lamports),
      rawTokenAccount({ mint: JUP, owner: B, amount: outAmount }),
      OWN_OUT,
    ],
  });

  it("passes when the recipient gains what it should and the wallet only pays the input and the fee", async () => {
    const { result } = await sim({});
    expect(result).toMatchObject({ ok: true, error: null, amountOut: BigInt(RECEIVED) });
  });

  it("refuses when the recipient would receive less than the approved minimum, and nothing is signed", async () => {
    const { result, w, d, sign, broadcast, txs } = await sim({
      ...post(40_000_000n, OK_LAMPORTS, BigInt(OUT_BEFORE + 2_000_000)),
      postTokenBalances: [tokenEntry(1, USDC, A, 40_000_000), tokenEntry(2, JUP, B, OUT_BEFORE + 2_000_000)],
    });
    expect(result).toMatchObject({ ok: false, amountOut: 2_000_000n });
    expect(result.error).toMatch(/below the approved minimum/);
    await expect(deliver(d, txs)).rejects.toThrow(/Simulation failed/);
    expectNothingSigned(w, { sign, broadcast });
  });

  it("refuses when the wallet would give more than the approved input", async () => {
    const { result } = await sim({
      ...post(39_999_999n, OK_LAMPORTS, BigInt(OUT_BEFORE + RECEIVED)),
      postTokenBalances: [tokenEntry(1, USDC, A, 39_999_999), tokenEntry(2, JUP, B, OUT_BEFORE + RECEIVED)],
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/above the approved 10000000/);
  });

  it("proves nothing when another buy of the wallet landed between the two reads: tried again, not refused", async () => {
    const between = sim({
      ...post(30_000_000n, OK_LAMPORTS, BigInt(OUT_BEFORE + RECEIVED)),
      preTokenBalances: [tokenEntry(1, USDC, A, 40_000_000), tokenEntry(2, JUP, B, OUT_BEFORE)],
      postTokenBalances: [tokenEntry(1, USDC, A, 30_000_000), tokenEntry(2, JUP, B, OUT_BEFORE + RECEIVED)],
    });
    await expect(between).rejects.toThrow(/balance changed while/);
  });

  it("refuses when another token balance of the wallet changes", async () => {
    const { result } = await sim({
      postTokenBalances: [tokenEntry(1, USDC, A, 40_000_000), tokenEntry(2, JUP, B, OUT_BEFORE + RECEIVED), tokenEntry(4, addr(61), A, 777)],
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(new RegExp(`balance of ${addr(61)}`));
  });

  it("refuses when the wallet's SOL falls by more than the fee", async () => {
    const { result } = await sim(post(40_000_000n, OK_LAMPORTS - 1, BigInt(OUT_BEFORE + RECEIVED)));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/SOL would fall/);
  });

  it("refuses when the wallet's input account changes owner or gets a delegate", async () => {
    expect((await sim(post(40_000_000n, OK_LAMPORTS, BigInt(OUT_BEFORE + RECEIVED), { delegate: ATTACKER }))).result.error).toMatch(/owner or authorities/);
    expect((await sim(post(40_000_000n, OK_LAMPORTS, BigInt(OUT_BEFORE + RECEIVED), { owner: ATTACKER }))).result.error).toMatch(
      /owner or authorities|not its own account/,
    );
  });

  it("refuses when the recipient's account is not the right account after the swap", async () => {
    const withOut = (account: unknown) => ({
      accounts: [rawTokenAccount({ mint: USDC, owner: A, amount: 40_000_000n }), rawSystemAccount(OK_LAMPORTS), account, OWN_OUT],
    });
    const gained = BigInt(OUT_BEFORE + RECEIVED);
    expect((await sim(withOut(rawTokenAccount({ mint: JUP, owner: ATTACKER, amount: gained })))).result.error).toMatch(/right mint and owner after/);
    expect((await sim(withOut(rawTokenAccount({ mint: USDC, owner: B, amount: gained })))).result.error).toMatch(/right mint and owner after/);
    expect((await sim(withOut(rawTokenAccount({ mint: JUP, owner: B, amount: gained, state: 2 })))).result.error).toMatch(/right mint and owner after/);
    expect((await sim(withOut(rawTokenAccount({ program: addr(57), mint: JUP, owner: B, amount: gained })))).result.error).toMatch(/another program after/);
  });

  it("lets the wallet's own output account keep routing dust, but never lose tokens it already held or change hands", async () => {
    const dust = await sim({
      postTokenBalances: [tokenEntry(1, USDC, A, 40_000_000), tokenEntry(2, JUP, B, OUT_BEFORE + RECEIVED), tokenEntry(3, JUP, A, 5)],
    });
    expect(dust.result).toMatchObject({ ok: true });

    const heldBefore = (w: World) => w.raw.set(w.ownOutAta, rawTokenAccount({ mint: JUP, owner: A, amount: 1_000n, lamports: OWN_ACCOUNT_RENT }));
    const taken = await sim(
      { preTokenBalances: [tokenEntry(1, USDC, A, 50_000_000), tokenEntry(2, JUP, B, OUT_BEFORE), tokenEntry(3, JUP, A, 1_000)] },
      false,
      heldBefore,
    );
    expect(taken.result.ok).toBe(false);
    expect(taken.result.error).toMatch(/takes 1000 of .* the wallet already held|takes tokens out of the wallet/);

    const otherOwner = await sim({
      accounts: [
        rawTokenAccount({ mint: USDC, owner: A, amount: 40_000_000n }),
        rawSystemAccount(OK_LAMPORTS),
        rawTokenAccount({ mint: JUP, owner: B, amount: BigInt(OUT_BEFORE + RECEIVED) }),
        rawTokenAccount({ mint: JUP, owner: ATTACKER, amount: 0n, lamports: OWN_ACCOUNT_RENT }),
      ],
    });
    expect(otherOwner.result.error).toMatch(/own account for the output mint is not what it should be/);
  });

  it("does not count a deposit that reached the recipient between our read and the simulation as swap output", async () => {
    // Our own read saw 1,000; the simulation's snapshot already had 3,000,000 (someone sent tokens in between), and the swap adds only 150,000.
    const { result } = await sim({
      ...post(40_000_000n, OK_LAMPORTS, 3_150_000n),
      preTokenBalances: [tokenEntry(1, USDC, A, 50_000_000), tokenEntry(2, JUP, B, 3_000_000)],
      postTokenBalances: [tokenEntry(1, USDC, A, 40_000_000), tokenEntry(2, JUP, B, 3_150_000)],
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/would receive 150000/);
  });

  it("refuses when the simulation itself fails, including an expired blockhash", async () => {
    const { result } = await sim({ err: "BlockhashNotFound", accounts: null });
    expect(result).toMatchObject({ ok: false, error: "BlockhashNotFound", amountOut: null });
  });

  it("checks the transaction against the intent again, so a payload swapped after building is refused at simulation", async () => {
    const w = await world();
    const { d } = watchedDriver();
    const [tx] = await d.buildSwap(makeQuote(), A, B);
    const hostile = await hostileRoute(w, { destination: await pda(ATTACKER, JUP) });
    const swapped: PreparedTx = { ...tx!, payload: { ...(tx!.payload as object), txBase64: hostile } };
    const result = await d.simulate(swapped, A);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Safety check failed/);
    expect(w.net.calls("simulateTransaction")).toHaveLength(0);
  });

  it("stops (throws, to be retried) when the RPC cannot provide what the proof needs: nothing is signed", async () => {
    const outages: [string, (w: World) => void][] = [
      ["no account states", (w) => (w.simulate = () => okSimulation(w, false, { accounts: null }))],
      ["no token balances", (w) => (w.simulate = () => okSimulation(w, false, { preTokenBalances: null }))],
      ["getMultipleAccounts unavailable", (w) => void w.failing.add("getMultipleAccounts")],
      ["simulateTransaction unavailable", (w) => void w.failing.add("simulateTransaction")],
    ];
    for (const [name, outage] of outages) {
      const w = await world();
      const { d, sign, broadcast } = watchedDriver();
      const txs = await d.buildSwap(makeQuote(), A, B);
      outage(w);
      await expect(deliver(d, txs), name).rejects.toThrow();
      expectNothingSigned(w, { sign, broadcast });
    }
  });

  it("proves a SOL input: the wallet's SOL may fall by the input plus the fee, and the wrapped-SOL account is gone", async () => {
    const { result, txs } = await sim({}, true);
    expect(result).toMatchObject({ ok: true, amountOut: BigInt(RECEIVED) });
    expect(txs[0]!.payload).toMatchObject({ direct: { inputMint: "So11111111111111111111111111111111111111112", inputTokenProgram: TOKEN_PROGRAM } });

    const tooMuch = await sim(
      {
        accounts: [
          null,
          rawSystemAccount(OK_LAMPORTS - Number(AMOUNT_IN) - 1),
          rawTokenAccount({ mint: JUP, owner: B, amount: BigInt(OUT_BEFORE + RECEIVED) }),
          OWN_OUT,
        ],
      },
      true,
    );
    expect(tooMuch.result.error).toMatch(/SOL would fall/);
  });
});

describe("signing", () => {
  it("refuses to sign a transaction that no longer matches the approved intent, and never uses the key for it", async () => {
    const w = await world();
    const { d } = watchedDriver();
    const [tx] = await d.buildSwap(makeQuote(), A, B);
    const withTx = (txBase64: string): PreparedTx => ({ ...tx!, payload: { ...(tx!.payload as object), txBase64 } });
    await expect(d.sign(withTx(await hostileRoute(w, { destination: await pda(ATTACKER, JUP) })), KEY.secret)).rejects.toThrow(
      /Refusing to sign: .*destination/,
    );
    await expect(d.sign(withTx(await hostileRoute(w, { priceMicroLamports: 50_000_000_000n })), KEY.secret)).rejects.toThrow(/Refusing to sign: Priority fee/);
    await expect(d.sign(withTx(await hostileRoute(w, { inAmount: AMOUNT_IN * 2n })), KEY.secret)).rejects.toThrow(/Refusing to sign: .*instead of/);
    // Real arguments in front, a copy of the approved ones at the end: the program would honour the front.
    await expect(
      d.sign(
        withTx(
          await hostileRoute(w, {
            slippageBps: 10_000,
            trailing: [
              ...Array.from({ length: 8 }, (_, i) => Number((AMOUNT_IN >> BigInt(8 * i)) & 0xffn)),
              ...Array.from({ length: 8 }, (_, i) => Number((QUOTED_OUT >> BigInt(8 * i)) & 0xffn)),
              100,
              0,
              0,
            ],
          }),
        ),
        KEY.secret,
      ),
    ).rejects.toThrow(/Refusing to sign: .*do not end the data/);
    expect(w.net.calls("sendTransaction")).toHaveLength(0);
  });

  it("refuses a recipient-account transaction that was swapped for another transaction", async () => {
    const w = await world({ recipientAccount: null });
    const { d } = watchedDriver();
    const [prep] = await d.buildSwap(makeQuote(), A, B);
    const swapTx = await hostileRoute(w, {});
    await expect(d.sign({ ...prep!, payload: { ...(prep!.payload as object), txBase64: swapTx, variants: undefined } }, KEY.secret)).rejects.toThrow(
      /Refusing to sign/,
    );
  });

  it("signs the recipient-account transaction at every fee level, each within its cap", async () => {
    await world({ recipientAccount: null });
    const { d } = watchedDriver();
    const [prep] = await d.buildSwap(makeQuote(), A, B);
    for (const feeLevel of ["economy", "standard", "fast"] as const) {
      await expect(d.sign(prep!, KEY.secret, { feeLevel })).resolves.toMatchObject({ validity: { lastValidHeight: "5000" } });
    }
  });
});

describe("what landed: measuring the recipient's gain", () => {
  const status = { slot: 600, confirmations: null, err: null, status: { Ok: null }, confirmationStatus: "finalized" };
  interface Landed {
    outIndex?: number;
    preTokens?: Parameters<typeof parsedTx>[0]["preTokens"];
    postTokens?: Parameters<typeof parsedTx>[0]["postTokens"];
    raw?: string;
  }

  /** A confirmed swap as getTransaction(jsonParsed) shows it: the fee payer is A, the recipient's account sits at `outIndex`. */
  async function confirmedSwap(over: Landed = {}) {
    const w = await world();
    const [tx] = await watchedDriver().d.buildSwap(makeQuote(), A, B);
    const outIndex = over.outIndex ?? 2;
    const others = [addr(30), addr(31), addr(32)];
    others[outIndex - 1] = w.outAta;
    others[outIndex === 1 ? 1 : 0] = w.inAta;
    const landed = parsedTx({
      slot: 600,
      fee: 5200,
      signers: [A],
      others,
      pre: [WALLET_LAMPORTS, 1, 1, 1],
      post: [WALLET_LAMPORTS - 5200, 1, 1, 1],
      preTokens: over.preTokens ?? [{ accountIndex: outIndex, mint: JUP, owner: B, amount: OUT_BEFORE }],
      postTokens: over.postTokens ?? [{ accountIndex: outIndex, mint: JUP, owner: B, amount: OUT_BEFORE + RECEIVED }],
    });
    mockNetwork({ rpc: { getBlockHeight: () => 10, getSignatureStatuses: () => rpcContext([status]), getTransaction: () => landed } });
    const signed = { hash: sig(5), raw: over.raw ?? (tx!.payload as { txBase64: string }).txBase64, validity: { lastValidHeight: "5000" } };
    return { w, measure: (watch = { owner: B, asset: JUP }) => driver().getTxStatus(signed, watch) };
  }

  it("is the net change of the recipient's own account for the right mint; the payer's fee is not part of it", async () => {
    const { measure } = await confirmedSwap();
    expect(await measure()).toEqual({ state: "confirmed", fee: 5200n, height: 600n, amountOut: BigInt(RECEIVED) });
  });

  it("finds the account by index wherever it sits in the transaction", async () => {
    for (const outIndex of [1, 2, 3]) {
      const { measure } = await confirmedSwap({ outIndex });
      expect(await measure(), `index ${outIndex}`).toMatchObject({ amountOut: BigInt(RECEIVED) });
    }
  });

  it("gives the same answer from a fresh driver after a restart: it needs only the signed bytes and the confirmed meta", async () => {
    const { measure } = await confirmedSwap();
    expect(await measure()).toMatchObject({ amountOut: BigInt(RECEIVED) });
    expect(await measure()).toMatchObject({ amountOut: BigInt(RECEIVED) });
  });

  it("ignores another mint and the wallet's own accounts", async () => {
    const { measure } = await confirmedSwap({
      preTokens: [
        { accountIndex: 2, mint: JUP, owner: B, amount: OUT_BEFORE },
        { accountIndex: 1, mint: USDC, owner: B, amount: 5 },
        { accountIndex: 3, mint: JUP, owner: A, amount: 9 },
      ],
      postTokens: [
        { accountIndex: 2, mint: JUP, owner: B, amount: OUT_BEFORE + RECEIVED },
        { accountIndex: 1, mint: USDC, owner: B, amount: 500 },
        { accountIndex: 3, mint: JUP, owner: A, amount: 90 },
      ],
    });
    expect(await measure()).toMatchObject({ amountOut: BigInt(RECEIVED) });
  });

  it("returns null when the transaction carries no token balances", async () => {
    const { measure } = await confirmedSwap({ preTokens: [], postTokens: [] });
    expect(await measure()).toMatchObject({ state: "confirmed", amountOut: null });
  });

  it("returns null when two accounts of the recipient for this mint changed", async () => {
    const { measure } = await confirmedSwap({
      preTokens: [
        { accountIndex: 2, mint: JUP, owner: B, amount: OUT_BEFORE },
        { accountIndex: 3, mint: JUP, owner: B, amount: 0 },
      ],
      postTokens: [
        { accountIndex: 2, mint: JUP, owner: B, amount: OUT_BEFORE + RECEIVED },
        { accountIndex: 3, mint: JUP, owner: B, amount: 12 },
      ],
    });
    expect(await measure()).toMatchObject({ state: "confirmed", amountOut: null });
  });

  it("returns null rather than a measured zero when the account did not gain", async () => {
    const { measure } = await confirmedSwap({ postTokens: [{ accountIndex: 2, mint: JUP, owner: B, amount: OUT_BEFORE }] });
    expect(await measure()).toMatchObject({ state: "confirmed", amountOut: null });
  });

  it("returns null when something besides the Jupiter instruction names the recipient's account: a concurrent transfer in the same transaction", async () => {
    const w = await world();
    const token = address(TOKEN_PROGRAM);
    const withExtraTransfer = await hostileRoute(w, {
      after: [
        {
          programAddress: token,
          accounts: [
            { address: address(w.inAta), role: AccountRole.WRITABLE },
            { address: address(w.outAta), role: AccountRole.WRITABLE },
            { address: address(A), role: AccountRole.WRITABLE_SIGNER },
          ],
          data: Uint8Array.from([3, 5, 0, 0, 0, 0, 0, 0, 0]),
        },
      ],
    });
    const { measure } = await confirmedSwap({ raw: withExtraTransfer });
    expect(await measure()).toMatchObject({ state: "confirmed", amountOut: null });
  });

  it("measures nothing for the transaction that only creates the recipient's account", async () => {
    const w = await world({ recipientAccount: null });
    const [prep] = await watchedDriver().d.buildSwap(makeQuote(), A, B);
    expect(prep!.label).toBe("create-recipient-account");
    void w;
    const { measure } = await confirmedSwap({ raw: (prep!.payload as { txBase64: string }).txBase64 });
    expect(await measure()).toMatchObject({ state: "confirmed", amountOut: null });
  });

  it("for a native amount credited to a recipient who did not pay the fee, adds no fee back", async () => {
    await world();
    const [tx] = await watchedDriver().d.buildSwap(makeQuote(), A, B);
    const landed = parsedTx({
      slot: 600,
      fee: 5200,
      signers: [A],
      others: [B],
      pre: [WALLET_LAMPORTS, 1_000_000],
      post: [WALLET_LAMPORTS - 5200 - 80_000, 1_080_000],
    });
    mockNetwork({ rpc: { getBlockHeight: () => 10, getSignatureStatuses: () => rpcContext([status]), getTransaction: () => landed } });
    const signed = { hash: sig(6), raw: (tx!.payload as { txBase64: string }).txBase64, validity: { lastValidHeight: "5000" } };
    expect(await driver().getTxStatus(signed, { owner: B, asset: "native" })).toMatchObject({ state: "confirmed", amountOut: 80_000n });
  });

  it("reports an expired blockhash as expired, only after the safety margin, and measures nothing", async () => {
    await world();
    const [tx] = await watchedDriver().d.buildSwap(makeQuote(), A, B);
    const signed = { hash: sig(7), raw: (tx!.payload as { txBase64: string }).txBase64, validity: { lastValidHeight: "5000" } };
    mockNetwork({ rpc: { getBlockHeight: () => 5006, getSignatureStatuses: () => rpcContext([null]), isBlockhashValid: () => rpcContext(false) } });
    expect(await driver().getTxStatus(signed, { owner: B, asset: JUP })).toEqual({ state: "expired" });
    vi.unstubAllGlobals();
    mockNetwork({ rpc: { getBlockHeight: () => 5005, getSignatureStatuses: () => rpcContext([null]) } });
    expect(await driver().getTxStatus(signed, { owner: B, asset: JUP })).toEqual({ state: "pending" });
  });
});
