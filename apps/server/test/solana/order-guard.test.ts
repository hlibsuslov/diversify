import {
  AccountRole,
  address,
  createTransactionMessage,
  compileTransaction,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  appendTransactionMessageInstructions,
  pipe,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  assertSafeOrderTransaction,
  loadedAddresses,
  messageLookups,
  ORDER_PROGRAMS,
  proveOrderSwap,
  type OrderIntent,
} from "../../src/chains/solana/order-guard.ts";
import { PROGRAMS, SwapGuardError } from "../../src/chains/solana/swap-guard.ts";
import { addr, TOKEN_2022, TOKEN_PROGRAM, USDC, WSOL } from "./helpers.ts";
import { ataOf, ctxOf, decodeTx, intentOf, orderLikeTx, recorded, reencode, tablesMap, type MutableMessage } from "./order-helpers.ts";

const WALLET = addr(9);
const ATTACKER = addr(66);
const NOW = 1_900_000_000;
const ctx = { loaded: [] as string[], nowSec: NOW };

const rejects = async (promise: Promise<unknown>, kind?: "unsafe" | "unsupported", text?: RegExp) => {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(SwapGuardError);
  if (kind) expect((err as SwapGuardError).kind).toBe(kind);
  if (text) expect((err as SwapGuardError).message).toMatch(text);
};

describe("order guard against recorded Jupiter /swap/v2/order answers", () => {
  it("has recordings of a native output, a native input, a Token-2022 output with a new account and an Ondo flash fill", () => {
    expect(recorded.cases.map((c) => c.name)).toEqual(["usdc-sol", "sol-usdc", "usdc-tslax", "ondo-asml"]);
    expect(recorded.cases.every((c) => c.order.router === "jupiterz")).toBe(true);
  });

  it.each(recorded.cases.map((c) => [c.name, c] as const))("accepts %s and reports exactly what the order says", async (_name, c) => {
    const tx = decodeTx(c.order.transaction);
    const verified = await assertSafeOrderTransaction(tx, intentOf(c), ctxOf(c, tx));
    expect(verified.amountOut).toBe(BigInt(c.order.outAmount));
    expect(verified.feePayer).toBe(c.order.signatureFeePayer);
    expect(verified.feeBps).toBe(c.order.feeBps);
    expect(verified.expireAt).toBe(Number(c.order.expireAt));
    expect(verified.maker).toBe(c.order.signatureFeePayer);
  });

  it("counts the accounts the wallet pays rent for", async () => {
    const counts: Record<string, number> = {};
    for (const c of recorded.cases) {
      const tx = decodeTx(c.order.transaction);
      counts[c.name] = (await assertSafeOrderTransaction(tx, intentOf(c), ctxOf(c, tx))).opensAccounts;
    }
    // An idempotent create is counted whether or not the account exists already: it is rent the wallet may pay.
    expect(counts).toEqual({ "usdc-sol": 0, "sol-usdc": 1, "usdc-tslax": 1, "ondo-asml": 1 });
  });

  it.each(recorded.cases.map((c) => [c.name, c] as const))("rejects %s when it is judged against another wallet, amount, minimum or mint", async (_name, c) => {
    const tx = decodeTx(c.order.transaction);
    const context = ctxOf(c, tx);
    await rejects(assertSafeOrderTransaction(tx, intentOf(c, { wallet: ATTACKER }), context), "unsafe");
    await rejects(assertSafeOrderTransaction(tx, intentOf(c, { amountIn: (BigInt(c.order.inAmount) - 1n).toString() }), context), "unsafe", /instead of/);
    await rejects(
      assertSafeOrderTransaction(tx, intentOf(c, { minOut: (BigInt(c.order.outAmount) + 1n).toString() }), context),
      "unsafe",
      /below the approved minimum/,
    );
    await rejects(assertSafeOrderTransaction(tx, intentOf(c, { outputMint: addr(1) }), context), "unsafe");
  });

  it("rejects a fill that is about to expire, or that stays valid for longer than a quote should", async () => {
    const c = recorded.cases[0]!;
    const tx = decodeTx(c.order.transaction);
    await rejects(assertSafeOrderTransaction(tx, intentOf(c), ctxOf(c, tx, 5)), "unsupported", /about to expire/);
    await rejects(assertSafeOrderTransaction(tx, intentOf(c), ctxOf(c, tx, 4000)), "unsupported", /longer than a quote/);
    await expect(assertSafeOrderTransaction(tx, intentOf(c), { ...ctxOf(c, tx, 5), minTtlSec: 2 })).resolves.toBeDefined();
  });

  it("rejects the wallet's output going to someone else's token account (the account swapped in the message)", async () => {
    const c = recorded.cases[1]!; // SOL → USDC: the fill pays the wallet's own USDC account
    const tx = decodeTx(c.order.transaction);
    const wallet = recorded.taker;
    const own = await ataOf(wallet, c.order.outputMint, c.outputTokenProgram);
    const swapped = reencode(tx, (m) => {
      const at = m.staticAccounts.indexOf(own);
      expect(at).toBeGreaterThan(0);
      m.staticAccounts[at] = ATTACKER;
    });
    await rejects(assertSafeOrderTransaction(swapped, intentOf(c), ctxOf(c, tx)), "unsafe", /other than the wallet's own|not paid to the wallet's own account/);
  });

  it("rejects a changed amount or minimum in the instruction data", async () => {
    const c = recorded.cases[2]!;
    const tx = decodeTx(c.order.transaction);
    const patch = (offset: number, value: bigint) =>
      reencode(tx, (m) => {
        const fill = m.instructions.find((i) => m.staticAccounts[i.programAddressIndex] === ORDER_PROGRAMS.orderEngine)!;
        new DataView(fill.data.buffer).setBigUint64(offset, value, true);
      });
    await rejects(assertSafeOrderTransaction(patch(8, 20_000_000n), intentOf(c), ctxOf(c, tx)), "unsafe", /takes 20000000 instead of 10000000/);
    await rejects(assertSafeOrderTransaction(patch(16, 1n), intentOf(c), ctxOf(c, tx)), "unsafe", /below the approved minimum/);
  });

  it("rejects an extra token transfer, system transfer or unknown program added to a recorded order", async () => {
    const c = recorded.cases[2]!;
    const tx = decodeTx(c.order.transaction);
    const context = ctxOf(c, tx);
    for (const program of [PROGRAMS.token, PROGRAMS.token2022, PROGRAMS.system]) {
      const extra = reencode(tx, (m) => {
        const index = m.staticAccounts.indexOf(program);
        expect(index).toBeGreaterThan(0);
        m.instructions.push({ programAddressIndex: index, accountIndices: [1, 2, 0], data: Uint8Array.from([3, 1, 0, 0, 0, 0, 0, 0, 0]) });
      });
      await rejects(assertSafeOrderTransaction(extra, intentOf(c), context), "unsupported", /Unexpected program/);
    }
  });

  it("rejects a maker-side instruction that names the wallet, and one it does not know", async () => {
    const c = recorded.cases[3]!;
    const tx = decodeTx(c.order.transaction);
    const context = ctxOf(c, tx);
    const lookups = messageLookups(tx);
    expect(lookups).toHaveLength(1);
    const withWallet = reencode(tx, (m) => {
      const ondo = m.instructions.find((i) => m.staticAccounts[i.programAddressIndex] === ORDER_PROGRAMS.ondoGm)!;
      ondo.accountIndices.push(m.staticAccounts.indexOf(recorded.taker));
    });
    await rejects(assertSafeOrderTransaction(withWallet, intentOf(c), context), "unsafe", /names the wallet/);
    const unknown = reencode(tx, (m) => {
      const flash = m.instructions.find((i) => m.staticAccounts[i.programAddressIndex] === ORDER_PROGRAMS.flashLoan)!;
      flash.data[0] = flash.data[0]! ^ 0xff;
    });
    await rejects(assertSafeOrderTransaction(unknown, intentOf(c), context), "unsupported", /Unknown instruction/);
  });

  it("needs the lookup tables resolved: a missing table entry or a list of the wrong length is refused", async () => {
    const c = recorded.cases[3]!;
    const tx = decodeTx(c.order.transaction);
    expect(() => loadedAddresses(messageLookups(tx), new Map())).toThrow(SwapGuardError);
    await rejects(assertSafeOrderTransaction(tx, intentOf(c), { loaded: [], nowSec: Number(c.order.expireAt) - 40 }), "unsupported", /not resolved/);
    const loaded = loadedAddresses(messageLookups(tx), tablesMap);
    await rejects(
      assertSafeOrderTransaction(tx, intentOf(c), { loaded: [...loaded.slice(0, -1), recorded.taker], nowSec: Number(c.order.expireAt) - 40 }),
      "unsafe",
      /not one of the transaction's signers/,
    );
  });
});

describe("order guard structure", () => {
  const base = { wallet: WALLET };
  const check = async (o: Parameters<typeof orderLikeTx>[0], over: Partial<OrderIntent> = {}, context = ctx) => {
    const { tx, intent } = await orderLikeTx(o);
    return assertSafeOrderTransaction(tx, { ...intent, ...over }, context);
  };

  it("accepts a fill built for the wallet, with a new output account the wallet pays for", async () => {
    const verified = await check({ ...base, ataFunder: WALLET });
    expect(verified).toMatchObject({ amountOut: 2_811_025n, opensAccounts: 1, feeBps: 10, maker: addr(201), feePayer: addr(201) });
    expect((await check({ ...base, ataFunder: addr(205) })).opensAccounts).toBe(0);
    expect((await check({ ...base, tail: null })).feeBps).toBe(0);
  });

  it("accepts native SOL on either side, for wrapped SOL only", async () => {
    await expect(check({ ...base, inputMint: WSOL, inputProgram: TOKEN_PROGRAM, inputNative: true })).resolves.toBeDefined();
    await expect(check({ ...base, outputMint: WSOL, outputProgram: TOKEN_PROGRAM, outputNative: true })).resolves.toBeDefined();
    await rejects(check({ ...base, inputNative: true }), "unsafe", /other than wrapped SOL/);
    await rejects(check({ ...base, outputNative: true }), "unsafe", /other than wrapped SOL/);
    // The fill takes the wallet's token account when the intent is native, or the program id when it is not.
    const { intent } = await orderLikeTx({ ...base, inputMint: WSOL, inputProgram: TOKEN_PROGRAM, inputNative: true });
    const { tx } = await orderLikeTx({ ...base, inputMint: WSOL, inputProgram: TOKEN_PROGRAM });
    await rejects(assertSafeOrderTransaction(tx, intent, ctx), "unsafe", /input is not taken from the wallet's own account/);
  });

  it("rejects the wallet paying the fee, the wallet not signing, and too many signers", async () => {
    await rejects(check({ ...base, feePayer: WALLET }), "unsupported", /wallet pays the network fee/);
    await rejects(check({ ...base }, { wallet: addr(10) }), "unsafe", /not one of the transaction's signers/);
    await rejects(
      check({
        ...base,
        ataFunder: addr(205),
        extra: [
          {
            programAddress: address(PROGRAMS.computeBudget),
            accounts: [
              { address: address(addr(206)), role: AccountRole.READONLY_SIGNER },
              { address: address(addr(207)), role: AccountRole.READONLY_SIGNER },
            ],
            data: Uint8Array.from([2, 0, 0, 0, 0]),
          },
        ],
      }),
      "unsupported",
      /more signers/,
    );
  });

  it("rejects a maker that is the wallet or does not sign, a taker that is not the wallet, and the wallet's accounts as the maker's", async () => {
    await rejects(check({ ...base, maker: WALLET, feePayer: addr(201) }), "unsafe", /maker is not another signer/);
    await rejects(check({ ...base, fillAccounts: { 1: addr(210) }, makerSilent: true }), "unsafe", /maker is not another signer/);
    await rejects(check({ ...base, fillAccounts: { 0: ATTACKER } }), "unsafe");
    const { keys } = await orderLikeTx(base);
    await rejects(check({ ...base, fillAccounts: { 3: keys.inputAta } }), "unsafe", /maker accounts are the wallet's/);
    await rejects(check({ ...base, fillAccounts: { 5: keys.outputAta } }), "unsafe", /maker accounts are the wallet's/);
  });

  it("rejects other mints, token programs or a system program in the fill", async () => {
    await rejects(check({ ...base, fillAccounts: { 6: addr(1) } }), "unsafe", /other mints/);
    await rejects(check({ ...base, fillAccounts: { 7: TOKEN_2022 } }), "unsafe", /other token programs/);
    await rejects(check({ ...base, fillAccounts: { 9: TOKEN_PROGRAM } }), "unsafe", /other token programs/);
    await rejects(check({ ...base, fillAccounts: { 10: addr(2) } }), "unsafe", /system program/);
  });

  it("rejects extra accounts of the fill that are the wallet's", async () => {
    // The fill's extra accounts come after its eleventh: the wallet's output account as a twelfth is refused, the maker's is not.
    const { tx, intent, keys } = await orderLikeTx(base);
    const widened = reencode(tx, (m) => {
      const fill = m.instructions.find((i) => m.staticAccounts[i.programAddressIndex] === ORDER_PROGRAMS.orderEngine)!;
      fill.accountIndices.push(m.staticAccounts.indexOf(keys.outputAta));
    });
    await rejects(assertSafeOrderTransaction(widened, intent, ctx), "unsafe", /extra accounts/);
    const harmless = reencode(tx, (m) => {
      const fill = m.instructions.find((i) => m.staticAccounts[i.programAddressIndex] === ORDER_PROGRAMS.orderEngine)!;
      fill.accountIndices.push(m.staticAccounts.indexOf(keys.maker));
    });
    await expect(assertSafeOrderTransaction(harmless, intent, ctx)).resolves.toBeDefined();
  });

  it("rejects fills this guard does not know: another discriminator, an unexpected data length, unknown trailing data, too few accounts, two fills", async () => {
    const { tx, intent } = await orderLikeTx(base);
    const fillOf = (m: MutableMessage) => m.instructions.find((i) => m.staticAccounts[i.programAddressIndex] === ORDER_PROGRAMS.orderEngine)!;
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => (fillOf(m).data[0] = 1)),
        intent,
        ctx,
      ),
      "unsupported",
      /Unsupported Order Engine instruction/,
    );
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => (fillOf(m).data = fillOf(m).data.subarray(0, 33))),
        intent,
        ctx,
      ),
      "unsupported",
      /unexpected length/,
    );
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => (fillOf(m).data[35] = 1)),
        intent,
        ctx,
      ),
      "unsupported",
      /data this guard does not know/,
    );
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => fillOf(m).accountIndices.pop()),
        intent,
        ctx,
      ),
      "unsupported",
      /fewer accounts/,
    );
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => m.instructions.push({ ...fillOf(m) })),
        intent,
        ctx,
      ),
      "unsafe",
      /More than one fill/,
    );
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => (m.instructions = m.instructions.filter((i) => i !== fillOf(m)))),
        intent,
        ctx,
      ),
      "unsupported",
      /no fill instruction/,
    );
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => fillOf(m).accountIndices.splice(2, 1, 99)),
        intent,
        ctx,
      ),
      "unsupported",
      /does not have/,
    );
  });

  it("rejects instructions other than the ones a fill carries", async () => {
    const { tx, intent } = await orderLikeTx({ ...base, ataFunder: WALLET });
    const first = (m: MutableMessage, program: string) => m.instructions.find((i) => m.staticAccounts[i.programAddressIndex] === program)!;
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => (first(m, PROGRAMS.computeBudget).data[0] = 1)),
        intent,
        ctx,
      ),
      "unsupported",
      /compute-budget/,
    );
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => (first(m, PROGRAMS.ata).data = Uint8Array.from([0]))),
        intent,
        ctx,
      ),
      "unsupported",
      /associated-token/,
    );
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => first(m, PROGRAMS.ata).accountIndices.pop()),
        intent,
        ctx,
      ),
      "unsupported",
      /associated-token/,
    );
  });

  it("rejects an associated account that is created for someone else, paid by a non-signer, for another mint or program, or at another address", async () => {
    const { tx, intent, keys } = await orderLikeTx({ ...base, ataFunder: WALLET });
    const create = (m: MutableMessage) => m.instructions.find((i) => m.staticAccounts[i.programAddressIndex] === PROGRAMS.ata)!;
    const swapKey = (m: MutableMessage, position: number, key: string) => {
      // A new static account at the end of the readonly group, named by the instruction in place of the original.
      m.staticAccounts.push(key);
      m.header.numReadonlyNonSignerAccounts++;
      create(m).accountIndices[position] = m.staticAccounts.length - 1;
    };
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => swapKey(m, 2, ATTACKER)),
        intent,
        ctx,
      ),
      "unsafe",
      /created for someone else/,
    );
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => swapKey(m, 0, addr(211))),
        intent,
        ctx,
      ),
      "unsafe",
      /does not sign/,
    );
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => swapKey(m, 3, addr(212))),
        intent,
        ctx,
      ),
      "unsafe",
      /mint other than the swap's/,
    );
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => swapKey(m, 5, addr(213))),
        intent,
        ctx,
      ),
      "unsafe",
      /unknown token program/,
    );
    await rejects(
      assertSafeOrderTransaction(
        reencode(tx, (m) => swapKey(m, 1, addr(214))),
        intent,
        ctx,
      ),
      "unsafe",
      /other than the wallet's own/,
    );
    expect(keys.outputAta).not.toBe(ATTACKER);
  });

  it("accepts the secp256k1 attestation of an Ondo fill and rejects any other program", async () => {
    const secp: Instruction = { programAddress: address(ORDER_PROGRAMS.secp256k1), data: Uint8Array.from([1, 0]) };
    await expect(check({ ...base, extra: [secp] })).resolves.toBeDefined();
    const stranger: Instruction = { programAddress: address(addr(220)), data: Uint8Array.from([1]) };
    await rejects(check({ ...base, extra: [stranger] }), "unsupported", /Unexpected program/);
  });

  it("refuses a message that is not v0 or legacy-readable", async () => {
    const message = pipe(
      createTransactionMessage({ version: "legacy" }),
      (m) => setTransactionMessageFeePayer(address(addr(201)), m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: addr(77) as Blockhash, lastValidBlockHeight: 4242n }, m),
      (m) => appendTransactionMessageInstructions([{ programAddress: address(PROGRAMS.computeBudget), data: Uint8Array.from([2, 0, 0, 0, 0]) }], m),
    );
    const tx = compileTransaction(message);
    expect(messageLookups(tx)).toEqual([]);
    await rejects(assertSafeOrderTransaction(tx, { ...(await orderLikeTx(base)).intent }, ctx), "unsafe");
  });
});

describe("proving an order from its simulation", () => {
  const intent = (over: Partial<OrderIntent> = {}): OrderIntent => ({
    wallet: WALLET,
    inputMint: USDC,
    inputNative: false,
    inputTokenProgram: TOKEN_PROGRAM,
    outputMint: addr(150),
    outputNative: false,
    outputTokenProgram: TOKEN_2022,
    amountIn: "10000000",
    minOut: "2800000",
    ...over,
  });
  const tok = (accountIndex: number, mint: string, amount: bigint, owner = WALLET) => ({
    accountIndex,
    mint,
    owner,
    uiTokenAmount: { amount: amount.toString() },
  });
  const prove = (
    i: OrderIntent,
    parts: { pre?: bigint[]; post?: bigint[]; preTokens?: ReturnType<typeof tok>[] | null; postTokens?: ReturnType<typeof tok>[] | null; opens?: number },
  ) =>
    proveOrderSwap({
      wallet: WALLET,
      walletIndex: 1,
      intent: i,
      opensAccounts: parts.opens ?? 0,
      balances: {
        preBalances: parts.pre ?? [0n, 5_000_000_000n],
        postBalances: parts.post ?? [0n, 5_000_000_000n],
        preTokenBalances: parts.preTokens === undefined ? [tok(2, USDC, 20_000_000n)] : parts.preTokens,
        postTokenBalances: parts.postTokens === undefined ? [tok(2, USDC, 10_000_000n), tok(3, addr(150), 2_811_025n)] : parts.postTokens,
      },
    });

  it("accepts the approved input out and at least the minimum in, with the amount received", () => {
    expect(prove(intent(), {})).toEqual({ ok: true, amountOut: 2_811_025n });
  });

  it("accepts a native input within the rent allowance, and a native output that arrives in full", () => {
    const native = intent({ inputMint: WSOL, inputNative: true, inputTokenProgram: TOKEN_PROGRAM });
    expect(prove(native, { post: [0n, 4_990_000_000n], preTokens: [], postTokens: [tok(3, addr(150), 2_811_025n)] })).toMatchObject({ ok: true });
    const out = intent({ outputMint: WSOL, outputNative: true, outputTokenProgram: TOKEN_PROGRAM, minOut: "2800000" });
    expect(prove(out, { post: [0n, 5_002_811_025n], postTokens: [tok(2, USDC, 10_000_000n)] })).toEqual({ ok: true, amountOut: 2_811_025n });
  });

  it("refuses anything that takes more than approved, pays less than the minimum or changes other balances", () => {
    expect(prove(intent(), { postTokens: [tok(2, USDC, 9_000_000n), tok(3, addr(150), 2_811_025n)] })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/falls by 11000000/),
    });
    expect(prove(intent(), { postTokens: [tok(2, USDC, 10_000_000n), tok(3, addr(150), 100n)] })).toMatchObject({
      ok: false,
      amountOut: 100n,
      error: expect.stringMatching(/below the approved minimum/),
    });
    expect(prove(intent(), { postTokens: [tok(2, USDC, 10_000_000n), tok(3, addr(150), 2_811_025n), tok(4, addr(151), 5n)] })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/changes the wallet's balance/),
    });
    expect(prove(intent(), { post: [0n, 4_000_000_000n] })).toMatchObject({ ok: false, error: expect.stringMatching(/SOL would change/) });
    // The wallet's rent for the accounts opened for it is allowed, and only that.
    expect(prove(intent(), { post: [0n, 4_997_000_000n], opens: 1 })).toMatchObject({ ok: true });
    expect(prove(intent(), { post: [0n, 4_996_999_999n], opens: 1 })).toMatchObject({ ok: false });
  });

  it("refuses a simulation that returned too little to prove anything", () => {
    expect(prove(intent(), { postTokens: null })).toMatchObject({ ok: false, error: expect.stringMatching(/no token balances/) });
    expect(
      proveOrderSwap({
        wallet: WALLET,
        walletIndex: 5,
        intent: intent(),
        opensAccounts: 0,
        balances: { preBalances: [0n], postBalances: [0n], preTokenBalances: [], postTokenBalances: [] },
      }),
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/no balance for the wallet/),
    });
  });
});
