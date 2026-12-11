import { AccountRole, address, type Instruction } from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import { beforeAll, describe, expect, it } from "vitest";
import {
  assertSafeRecipientAccountTx,
  assertSafeSwap,
  messageFeeLamports,
  PROGRAMS,
  SwapGuardError,
  type DirectSwapIntent,
  type SwapGuardOptions,
} from "../../src/chains/solana/swap-guard.ts";
import { getTransactionDecoder, getBase64Encoder } from "@solana/kit";
import {
  addr,
  ATA_PROGRAM,
  createAtaIdempotent,
  jupiterRouteTx,
  JUP,
  SYSTEM_PROGRAM,
  TOKEN_2022,
  TOKEN_PROGRAM,
  USDC,
  WSOL,
  wsolWrap,
  type RouteTxOptions,
} from "./helpers.ts";

const A = addr(9);
const B = addr(8);
const ATTACKER = addr(66);
const AMOUNT_IN = 10_000_000n;
const MIN_OUT = 3_027_005n;
const QUOTED_OUT = 3_057_580n;

const pda = async (owner: string, mint: string, program = TOKEN_PROGRAM): Promise<string> =>
  (await findAssociatedTokenPda({ owner: address(owner), mint: address(mint), tokenProgram: address(program) }))[0];

let sourceAta: string;
let destAta: string;
let ownOutAta: string;
let attackerAta: string;
let intent: DirectSwapIntent;
beforeAll(async () => {
  sourceAta = await pda(A, USDC);
  destAta = await pda(B, JUP);
  ownOutAta = await pda(A, JUP);
  attackerAta = await pda(ATTACKER, JUP);
  intent = {
    recipient: B,
    inputMint: USDC,
    inputTokenProgram: TOKEN_PROGRAM,
    outputMint: JUP,
    outputTokenProgram: TOKEN_PROGRAM,
    amountIn: AMOUNT_IN,
    minOut: MIN_OUT,
    destinationAta: destAta,
  };
});

const opts = (over: Partial<SwapGuardOptions> = {}): SwapGuardOptions => ({ wallet: A, maxPriorityLamports: 200_000, direct: intent, ...over });
/** What Jupiter returns with destinationTokenAccount set: the wallet's own output account is opened and routed through, the recipient's is the destination. */
const route = (over: Partial<RouteTxOptions> = {}) =>
  jupiterRouteTx({
    wallet: A,
    source: sourceAta,
    destination: destAta,
    userDestination: ownOutAta,
    sourceMint: USDC,
    destinationMint: JUP,
    inAmount: AMOUNT_IN,
    quotedOut: QUOTED_OUT,
    before: [createAtaIdempotent(A, ownOutAta, A, JUP)],
    ...over,
  });

async function failure(tx: Promise<string>, options: SwapGuardOptions = opts()): Promise<SwapGuardError> {
  const err = await assertSafeSwap(await tx, options).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, "the guard should have rejected this transaction").toBeInstanceOf(SwapGuardError);
  return err as SwapGuardError;
}

describe("direct swap guard: what is accepted", () => {
  it("accepts the route form and the shared-accounts form paying the recipient's account", async () => {
    await expect(assertSafeSwap(await route(), opts())).resolves.toBeUndefined();
    await expect(assertSafeSwap(await route({ form: "shared" }), opts())).resolves.toBeUndefined();
  });

  it("accepts a user destination that is the recipient's own account too, without opening any account of the wallet", async () => {
    await expect(assertSafeSwap(await route({ userDestination: destAta, before: [] }), opts())).resolves.toBeUndefined();
  });

  it("accepts what live Jupiter returns: mints and the token program behind a lookup table, the wallet's own output account opened first", async () => {
    // Observed on api.jup.ag/swap/v1 with destinationTokenAccount: only the mints, the token program and pool accounts are in the table.
    await expect(assertSafeSwap(await route({ lookup: [JUP, TOKEN_PROGRAM, addr(71), addr(72)] }), opts())).resolves.toBeUndefined();
    await expect(assertSafeSwap(await route({ form: "shared", lookup: [JUP, USDC, TOKEN_PROGRAM, addr(71), addr(72)] }), opts())).resolves.toBeUndefined();
  });

  it("accepts a SOL input that is wrapped into the wallet's own wSOL account and closed back to the wallet", async () => {
    const wsolAta = await pda(A, WSOL);
    const wrap = wsolWrap(A, wsolAta, AMOUNT_IN);
    const solIntent: DirectSwapIntent = { ...intent, inputMint: WSOL };
    const own = createAtaIdempotent(A, ownOutAta, A, JUP);
    await expect(
      assertSafeSwap(await route({ source: wsolAta, sourceMint: WSOL, before: [...wrap.before, own], after: wrap.after }), opts({ direct: solIntent })),
    ).resolves.toBeUndefined();
    await expect(
      assertSafeSwap(await route({ source: wsolAta, sourceMint: WSOL, form: "shared", ...wrap }), opts({ direct: solIntent })),
    ).resolves.toBeUndefined();
  });

  it("accepts a Token-2022 output and input when the intent names those programs", async () => {
    const dest22 = await pda(B, JUP, TOKEN_2022);
    const source22 = await pda(A, USDC, TOKEN_2022);
    const t22: DirectSwapIntent = { ...intent, inputTokenProgram: TOKEN_2022, outputTokenProgram: TOKEN_2022, destinationAta: dest22 };
    const own22 = await pda(A, JUP, TOKEN_2022);
    await expect(
      assertSafeSwap(
        await route({
          form: "shared",
          source: source22,
          destination: dest22,
          userDestination: own22,
          before: [createAtaIdempotent(A, own22, A, JUP, TOKEN_2022)],
        }),
        opts({ direct: t22 }),
      ),
    ).resolves.toBeUndefined();
    // Under Token-2022 the wallet's SPL-token account for the mint is not its account for this output.
    expect((await failure(route({ source: source22, destination: dest22 }), opts({ direct: t22 }))).kind).toBe("unsafe");
  });

  it("allows one unit of rounding between Jupiter's quoted minimum and the one the program enforces", async () => {
    // 3,057,580 at 100 bps enforces 3,027,004; the quote's own figure is 3,027,005 (rounded up).
    await expect(assertSafeSwap(await route(), opts())).resolves.toBeUndefined();
    await expect(assertSafeSwap(await route({ quotedOut: QUOTED_OUT - 100n }), opts())).rejects.toBeInstanceOf(SwapGuardError);
  });
});

describe("direct swap guard: destination", () => {
  it("rejects a destination other than the recipient's canonical account (substituted recipient)", async () => {
    const err = await failure(route({ destination: attackerAta }));
    expect(err.kind).toBe("unsafe");
    expect(err.message).toMatch(/destination/);
  });

  it("rejects a user destination that is neither the wallet's own account nor the recipient's", async () => {
    const err = await failure(route({ userDestination: attackerAta, before: [] }));
    expect(err.kind).toBe("unsafe");
    expect(err.message).toMatch(/user destination/);
    expect((await failure(route({ userDestination: await pda(A, USDC), before: [] }))).kind).toBe("unsafe");
  });

  it("rejects the recipient's account of another mint, or under the other token program", async () => {
    expect((await failure(route({ destination: await pda(B, USDC) }))).kind).toBe("unsafe");
    expect((await failure(route({ destination: await pda(B, JUP, TOKEN_2022) }))).kind).toBe("unsafe");
  });

  it("treats a destination behind an address lookup table as an unsupported form, not as a pass", async () => {
    const err = await failure(route({ lookup: [destAta] }));
    expect(err.kind).toBe("unsupported");
    expect(err.message).toMatch(/lookup table/);
    expect((await failure(route({ form: "shared", lookup: [destAta] }))).kind).toBe("unsupported");
  });

  it("accepts lookup tables for the pool accounts of the route, which are not ours to identify", async () => {
    await expect(assertSafeSwap(await route({ lookup: [addr(71), addr(72)] }), opts())).resolves.toBeUndefined();
  });

  it("rejects an output that is not the intended mint, or a source mint that is not the input", async () => {
    expect((await failure(route({ destinationMint: USDC }))).kind).toBe("unsafe");
    expect((await failure(route({ form: "shared", sourceMint: JUP }))).kind).toBe("unsafe");
  });

  it("refuses to deliver wrapped SOL, and a destination that is not the canonical account of the intent", async () => {
    const wsolDest = await pda(B, WSOL);
    const err = await failure(
      route({ destination: wsolDest, destinationMint: WSOL }),
      opts({ direct: { ...intent, outputMint: WSOL, destinationAta: wsolDest } }),
    );
    expect(err.kind).toBe("unsupported");
    const wrong = await failure(route(), opts({ direct: { ...intent, destinationAta: attackerAta } }));
    expect(wrong.message).toMatch(/canonical/);
  });
});

describe("direct swap guard: who pays and signs", () => {
  it("rejects a source that is not the wallet's account for the input mint", async () => {
    expect((await failure(route({ source: await pda(ATTACKER, USDC) }))).kind).toBe("unsafe");
    expect((await failure(route({ source: await pda(A, JUP) }))).kind).toBe("unsafe");
  });

  it("rejects a transfer authority other than the wallet", async () => {
    expect((await failure(route({ authority: ATTACKER }))).kind).toBe("unsafe");
    expect((await failure(route({ authority: ATTACKER, form: "shared" }))).kind).toBe("unsafe");
  });

  it("rejects a second signer", async () => {
    const err = await failure(route({ extraSigner: ATTACKER }));
    expect(err.message).toMatch(/signatures other than the wallet/);
  });

  it("rejects a fee payer other than the wallet", async () => {
    const other = await jupiterRouteTx({
      wallet: ATTACKER,
      source: sourceAta,
      destination: destAta,
      sourceMint: USDC,
      destinationMint: JUP,
      inAmount: AMOUNT_IN,
      quotedOut: QUOTED_OUT,
    });
    await expect(assertSafeSwap(other, opts())).rejects.toThrow(/fee payer/);
  });
});

describe("direct swap guard: amounts, fees and the Jupiter instruction", () => {
  it("rejects a platform fee account, and a platform fee in basis points", async () => {
    expect((await failure(route({ platformFee: ATTACKER }))).message).toMatch(/platform fee/);
    expect((await failure(route({ form: "shared", platformFee: ATTACKER }))).message).toMatch(/platform fee/);
    expect((await failure(route({ platformFeeBps: 50 }))).message).toMatch(/platform fee/);
  });

  it("rejects an input amount that is not the approved one (more or less)", async () => {
    expect((await failure(route({ inAmount: AMOUNT_IN + 1n }))).message).toMatch(/instead of/);
    expect((await failure(route({ inAmount: AMOUNT_IN - 1n }))).message).toMatch(/instead of/);
  });

  it("rejects a quoted output whose enforced minimum is below the approved minimum", async () => {
    const err = await failure(route({ quotedOut: 1_000n }));
    expect(err.message).toMatch(/minimum output/);
    expect((await failure(route({ slippageBps: 5_000 }))).message).toMatch(/minimum output/);
    expect((await failure(route({ slippageBps: 10_001 }))).message).toMatch(/out of range/);
  });

  it("rejects a priority fee above what was asked for", async () => {
    expect((await failure(route({ priceMicroLamports: 50_000_000_000n }))).message).toMatch(/Priority fee/);
  });

  it("rejects Jupiter instructions it does not know: exact-out, token-ledger and unrecognised discriminators", async () => {
    for (const form of ["sharedExactOut", "routeWithTokenLedger", "unknown"] as const) {
      const err = await failure(route({ form }));
      expect(err.kind, form).toBe("unsupported");
    }
  });

  it("rejects a transaction with no Jupiter route, or with two", async () => {
    const none = await jupiterRouteTx({
      wallet: A,
      source: sourceAta,
      destination: destAta,
      destinationMint: JUP,
      inAmount: AMOUNT_IN,
      quotedOut: QUOTED_OUT,
      form: "unknown",
    });
    expect((await failure(Promise.resolve(none))).kind).toBe("unsupported");
    expect((await failure(route({ twice: true }))).message).toMatch(/exactly one/);
  });

  it("rejects an unknown compute-budget instruction", async () => {
    const unknown: Instruction = { programAddress: address(PROGRAMS.computeBudget), data: Uint8Array.from([0, 1, 0, 0, 0, 0, 0, 0, 0]) };
    expect((await failure(route({ before: [unknown] }))).kind).toBe("unsupported");
  });
});

/**
 * Anchor deserializes the arguments from the start of the data and ignores what follows them, so the guard has to parse the
 * route plan forward, exactly as the program does, and insist that the arguments end the data.
 */
describe("direct swap guard: the arguments are parsed the way the program reads them", () => {
  const le = (n: bigint, bytes = 8) => Array.from({ length: bytes }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));
  const approvedArgs = [...le(AMOUNT_IN), ...le(QUOTED_OUT), ...le(100n, 2), 0];
  const step = (tag: number, payload: number[] = [], percent = 100, input = 0, output = 1) => [tag, ...payload, percent, input, output];
  const plan = (...steps: number[][]) => [...le(BigInt(steps.length), 4), ...steps.flat()];

  it("refuses real arguments that the program would read from the front, followed by a copy of the approved ones", async () => {
    // The program honours the front: slippage 100% (an enforced minimum of 0). The last 19 bytes, which an end-anchored reader
    // would take for the arguments, are the approved ones.
    const hostile = await failure(route({ slippageBps: 10_000, trailing: approvedArgs }));
    expect(hostile.kind).toBe("unsupported");
    expect(hostile.message).toMatch(/end the data/);
    expect((await failure(route({ inAmount: AMOUNT_IN * 2n, trailing: approvedArgs }))).message).toMatch(/end the data/);
    expect((await failure(route({ form: "shared", slippageBps: 10_000, trailing: approvedArgs }))).message).toMatch(/end the data/);
  });

  it("refuses any byte after the arguments, and a route plan that does not account for the bytes in front of them", async () => {
    expect((await failure(route({ trailing: [0] }))).kind).toBe("unsupported");
    expect((await failure(route({ trailing: Array.from({ length: 19 }, (_, i) => i + 1) }))).kind).toBe("unsupported");
    // A step missing its payload byte (Whirlpool carries a_to_b): everything after it shifts by one.
    expect((await failure(route({ routePlan: plan(step(17, [])) }))).message).toMatch(/end the data/);
    // A step count that claims more steps than the data holds.
    expect((await failure(route({ routePlan: [3, 0, 0, 0, ...step(0)] }))).kind).toBe("unsupported");
    expect((await failure(route({ routePlan: [255, 255, 255, 255] }))).kind).toBe("unsupported");
  });

  it("refuses data too short to hold a route plan and the arguments", async () => {
    expect((await failure(route({ routePlan: [1, 0] }))).kind).toBe("unsupported");
    expect((await failure(route({ routePlan: [] }))).kind).toBe("unsupported");
  });

  it("treats a swap variant it cannot size as an unsupported form, not as a pass", async () => {
    for (const tag of [229, 230, 255]) {
      const err = await failure(route({ routePlan: plan(step(tag)) }));
      expect(err.kind, String(tag)).toBe("unsupported");
      expect(err.message).toMatch(/variant/);
    }
    // Variants whose payload has no fixed size here: the candidate lists and the RFQ bytes.
    for (const tag of [111, 120, 146, 183]) expect((await failure(route({ routePlan: plan(step(tag, [0, 0, 0, 0])) }))).kind, String(tag)).toBe("unsupported");
    expect((await failure(route({ form: "shared", routePlan: plan(step(229)) }))).kind).toBe("unsupported");
  });

  it("walks a plan of several steps with payloads of every size", async () => {
    const slices = [...le(2n, 4), 0, 3, 6, 2]; // RemainingAccountsInfo: two (accounts_type, length) slices
    const steps = [
      step(0), // Saber: no payload
      step(17, [1]), // Whirlpool { a_to_b }
      step(207, le(7n, 16), 50, 1, 2), // ScorchV2 { swap_id: u128 }
      step(29, [...le(1n), ...le(2n)]), // Symmetry { from_token_id, to_token_id }
      step(47, [0, 1, ...slices]), // WhirlpoolSwapV2 { a_to_b, Some(remaining_accounts_info) }
      step(47, [1, 0]), // WhirlpoolSwapV2 { a_to_b, None }
      step(75, slices), // MeteoraDlmmSwapV2 { remaining_accounts_info }
      step(43, [1, 2, ...le(3n, 4), ...le(4n, 4)]), // SanctumS
      step(227, new Array<number>(60).fill(0)), // HumidiFiRouterToken
      step(228), // the last variant the program knew when the table was taken
    ];
    await expect(assertSafeSwap(await route({ routePlan: plan(...steps) }), opts())).resolves.toBeUndefined();
    await expect(assertSafeSwap(await route({ form: "shared", routePlan: plan(...steps) }), opts())).resolves.toBeUndefined();
    // One byte short in any payload is caught, because the arguments then no longer end the data.
    expect((await failure(route({ routePlan: plan(step(207, le(7n, 15))) }))).kind).toBe("unsupported");
    expect((await failure(route({ routePlan: plan(step(47, [0, 1, ...le(2n, 4), 0, 3, 6])) }))).kind).toBe("unsupported");
  });

  it("still reads the arguments themselves: the approved ones pass after a long plan, other values do not", async () => {
    const long = plan(...Array.from({ length: 6 }, (_, i) => step(i === 3 ? 17 : 0, i === 3 ? [0] : [], 100, i, i + 1)));
    await expect(assertSafeSwap(await route({ routePlan: long }), opts())).resolves.toBeUndefined();
    expect((await failure(route({ routePlan: long, inAmount: AMOUNT_IN + 1n }))).message).toMatch(/instead of/);
    expect((await failure(route({ routePlan: long, slippageBps: 5_000 }))).message).toMatch(/minimum output/);
    expect((await failure(route({ routePlan: long, platformFeeBps: 1 }))).message).toMatch(/platform fee/);
  });
});

describe("direct swap guard: everything else the transaction could do", () => {
  const w = (a: string, role = AccountRole.WRITABLE) => ({ address: address(a), role });
  const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
  const u64 = (n: bigint) => Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));

  it("rejects creating a token account for the recipient, or for anyone, inside the swap", async () => {
    const createFor = (owner: string, ata: string, mint = JUP): Instruction => ({
      programAddress: address(ATA_PROGRAM),
      accounts: [
        w(A, AccountRole.WRITABLE_SIGNER),
        w(ata),
        w(owner, AccountRole.READONLY),
        w(mint, AccountRole.READONLY),
        w(SYSTEM_PROGRAM, AccountRole.READONLY),
        w(TOKEN_PROGRAM, AccountRole.READONLY),
      ],
      data: Uint8Array.from([1]),
    });
    expect((await failure(route({ before: [createFor(B, destAta)] }))).message).toMatch(/someone else/);
    expect((await failure(route({ before: [createFor(ATTACKER, attackerAta)] }))).message).toMatch(/someone else/);
    // The wallet's own account for the output mint is the one it may open (Jupiter routes the output through it); no other mint's.
    await expect(assertSafeSwap(await route({ before: [createFor(A, ownOutAta)] }), opts())).resolves.toBeUndefined();
    expect((await failure(route({ before: [createFor(A, await pda(A, USDC), USDC)] }))).message).toMatch(/other than the wallet/);
    expect((await failure(route({ before: [createFor(A, await pda(A, JUP, TOKEN_2022))] }))).message).toMatch(/other than the wallet/);
  });

  it("rejects token transfers, approvals, authority changes and closes", async () => {
    for (const op of [3, 4, 6, 7, 12, 13]) {
      const ix: Instruction = {
        programAddress: address(PROGRAMS.token),
        accounts: [w(sourceAta), w(destAta), w(A, AccountRole.WRITABLE_SIGNER)],
        data: Uint8Array.from([op, ...u64(1n)]),
      };
      expect((await failure(route({ after: [ix] }))).message, `op ${op}`).toMatch(/Unexpected token instruction/);
    }
    const close: Instruction = {
      programAddress: address(PROGRAMS.token),
      accounts: [w(sourceAta), w(A, AccountRole.WRITABLE_SIGNER), w(A, AccountRole.WRITABLE_SIGNER)],
      data: Uint8Array.from([9]),
    };
    expect((await failure(route({ after: [close] }))).message).toMatch(/Close of an account/);
    const toAttacker: Instruction = {
      programAddress: address(PROGRAMS.token),
      accounts: [w(sourceAta), w(ATTACKER), w(A, AccountRole.WRITABLE_SIGNER)],
      data: Uint8Array.from([9]),
    };
    expect((await failure(route({ after: [toAttacker] }))).message).toMatch(/someone else/);
  });

  it("rejects any SOL transfer when the input is not SOL, and a wrapped-SOL transfer above the input", async () => {
    const ix = (to: string, amount: bigint): Instruction => ({
      programAddress: address(SYSTEM_PROGRAM),
      accounts: [w(A, AccountRole.WRITABLE_SIGNER), w(to)],
      data: Uint8Array.from([...u32(2), ...u64(amount)]),
    });
    const wsolAta = await pda(A, WSOL);
    expect((await failure(route({ after: [ix(wsolAta, 1n)] }))).message).toMatch(/larger than the amount|wrapped-SOL/);
    expect((await failure(route({ after: [ix(ATTACKER, 1n)] }))).message).toMatch(/wrapped-SOL account/);

    const solIntent: DirectSwapIntent = { ...intent, inputMint: WSOL };
    const wrap = wsolWrap(A, wsolAta, AMOUNT_IN + 1n);
    expect((await failure(route({ source: wsolAta, sourceMint: WSOL, form: "shared", ...wrap }), opts({ direct: solIntent }))).message).toMatch(
      /larger than the amount/,
    );
  });

  it("rejects closing a wrapped-SOL account into someone else, and syncing or closing any other account", async () => {
    const wsolAta = await pda(A, WSOL);
    const solIntent: DirectSwapIntent = { ...intent, inputMint: WSOL };
    const base = { source: wsolAta, sourceMint: WSOL, form: "shared" as const };
    const wrap = wsolWrap(A, wsolAta, AMOUNT_IN);
    const closeTo = (dest: string): Instruction => ({
      programAddress: address(PROGRAMS.token),
      accounts: [w(wsolAta), w(dest), w(A, AccountRole.WRITABLE_SIGNER)],
      data: Uint8Array.from([9]),
    });
    expect((await failure(route({ ...base, before: wrap.before, after: [closeTo(ATTACKER)] }), opts({ direct: solIntent }))).message).toMatch(/someone else/);
    const closeOther: Instruction = {
      programAddress: address(PROGRAMS.token),
      accounts: [w(await pda(A, USDC)), w(A, AccountRole.WRITABLE_SIGNER), w(A, AccountRole.WRITABLE_SIGNER)],
      data: Uint8Array.from([9]),
    };
    expect((await failure(route({ ...base, before: wrap.before, after: [closeOther] }), opts({ direct: solIntent }))).message).toMatch(/Close of an account/);
    const syncOther: Instruction = { programAddress: address(PROGRAMS.token), accounts: [w(destAta)], data: Uint8Array.from([17]) };
    expect((await failure(route({ ...base, before: [...wrap.before, syncOther], after: wrap.after }), opts({ direct: solIntent }))).message).toMatch(
      /Sync of an account/,
    );
  });

  it("rejects programs outside the allowlist", async () => {
    const unknown: Instruction = { programAddress: address(addr(55)), accounts: [w(A, AccountRole.WRITABLE_SIGNER)], data: Uint8Array.from([1]) };
    expect((await failure(route({ before: [unknown] }))).message).toMatch(/Unexpected program/);
  });
});

describe("recipient account transaction guard", () => {
  const intentFor = async (over: Partial<Parameters<typeof assertSafeRecipientAccountTx>[1]> = {}) => ({
    wallet: A,
    recipient: B,
    mint: JUP,
    tokenProgram: TOKEN_PROGRAM,
    ata: destAta,
    maxPriorityLamports: 8_000,
    ...over,
  });
  const createIx = (over: { owner?: string; ata?: string; data?: number[]; payer?: string } = {}): Instruction => ({
    programAddress: address(ATA_PROGRAM),
    accounts: [
      w(over.payer ?? A, AccountRole.WRITABLE_SIGNER),
      w(over.ata ?? destAta),
      w(over.owner ?? B, AccountRole.READONLY),
      w(JUP, AccountRole.READONLY),
      w(SYSTEM_PROGRAM, AccountRole.READONLY),
      w(TOKEN_PROGRAM, AccountRole.READONLY),
    ],
    data: Uint8Array.from(over.data ?? [1]),
  });
  const w = (a: string, role = AccountRole.WRITABLE) => ({ address: address(a), role });
  const messageOf = async (instructions: Instruction[], payer = A, price = 0n) => {
    const kit = await import("@solana/kit");
    const cb = kit.address(PROGRAMS.computeBudget);
    const all: Instruction[] = [
      ...(price > 0n
        ? [
            { programAddress: cb, data: Uint8Array.from([2, 128, 56, 1, 0]) } as Instruction,
            { programAddress: cb, data: Uint8Array.from([3, ...Array.from({ length: 8 }, (_, i) => Number((price >> BigInt(8 * i)) & 0xffn))]) } as Instruction,
          ]
        : []),
      ...instructions,
    ];
    const message = kit.pipe(
      kit.createTransactionMessage({ version: 0 }),
      (m) => kit.setTransactionMessageFeePayer(kit.address(payer), m),
      (m) => kit.setTransactionMessageLifetimeUsingBlockhash({ blockhash: addr(77) as import("@solana/kit").Blockhash, lastValidBlockHeight: 1n }, m),
      (m) => kit.appendTransactionMessageInstructions(all, m),
    );
    return getTransactionDecoder().decode(getBase64Encoder().encode(kit.getBase64EncodedWireTransaction(kit.compileTransaction(message))));
  };

  it("accepts exactly one idempotent creation of the recipient's canonical account", async () => {
    await expect(assertSafeRecipientAccountTx(await messageOf([createIx()]), await intentFor())).resolves.toBeUndefined();
    await expect(assertSafeRecipientAccountTx(await messageOf([createIx()], A, 100_000n), await intentFor())).resolves.toBeUndefined();
  });

  it("rejects the plain (non-idempotent) form, another owner, another address, and a second instruction", async () => {
    const check = async (tx: Awaited<ReturnType<typeof messageOf>>, over = {}) =>
      expect(assertSafeRecipientAccountTx(tx, await intentFor(over))).rejects.toBeInstanceOf(SwapGuardError);
    await check(await messageOf([createIx({ data: [0] })]));
    await check(await messageOf([createIx({ data: [] })]));
    await check(await messageOf([createIx({ owner: ATTACKER })]));
    await check(await messageOf([createIx({ ata: attackerAta })]));
    await check(await messageOf([createIx(), createIx()]));
    await check(
      await messageOf([
        createIx(),
        {
          programAddress: address(SYSTEM_PROGRAM),
          accounts: [w(A, AccountRole.WRITABLE_SIGNER), w(ATTACKER)],
          data: Uint8Array.from([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]),
        },
      ]),
    );
    await check(await messageOf([createIx()], A), { recipient: ATTACKER });
    await check(await messageOf([createIx()], A), { ata: attackerAta });
  });

  it("rejects another fee payer and a priority fee above the cap", async () => {
    await expect(assertSafeRecipientAccountTx(await messageOf([createIx({ payer: ATTACKER })], ATTACKER), await intentFor())).rejects.toThrow(/fee payer/);
    await expect(assertSafeRecipientAccountTx(await messageOf([createIx()], A, 10_000_000n), await intentFor())).rejects.toThrow(/Priority fee/);
  });
});

describe("messageFeeLamports", () => {
  it("is the base fee per signature plus the priority fee rounded up", async () => {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(await route({ priceMicroLamports: 1_000_000n, computeUnits: 100_000 })));
    expect(messageFeeLamports(tx)).toBe(5000n + 100_000n);
    const tx2 = getTransactionDecoder().decode(getBase64Encoder().encode(await route({ priceMicroLamports: 1n, computeUnits: 10 })));
    expect(messageFeeLamports(tx2)).toBe(5001n);
  });
});
