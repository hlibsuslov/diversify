import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64Encoder,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSolanaKey } from "../../src/chains/solana/keys.ts";
import { assertSafeCloseAccountsTx, messageFeeLamports } from "../../src/chains/solana/swap-guard.ts";
import type { PreparedTx } from "../../src/chains/types.ts";
import { addr, driver, mockNetwork, parsedTokenAccount, parsedTx, rpcContext, simulation, SYSTEM_PROGRAM, TOKEN_2022, TOKEN_PROGRAM } from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const WALLET = generateSolanaKey();
const CB = "ComputeBudget111111111111111111111111111111";
const blockhash = () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 });

type TokenAccountFixture = Parameters<typeof parsedTokenAccount>[0] & { pubkey: string };
const entry = ({ pubkey, ...opts }: TokenAccountFixture) => ({ pubkey, account: parsedTokenAccount({ ...opts, owner: opts.owner ?? WALLET.address }) });

/** getTokenAccountsByOwner answers per program, like the real RPC. */
function accountsRpc(accounts: TokenAccountFixture[]) {
  return {
    getTokenAccountsByOwner: (params: unknown[]) => {
      const program = (params[1] as { programId: string }).programId;
      return rpcContext(accounts.filter((a) => (a.program ?? TOKEN_PROGRAM) === program).map(entry));
    },
    getLatestBlockhash: blockhash,
  };
}

const empty = (n: number, extra: Partial<TokenAccountFixture> = {}): TokenAccountFixture => ({
  pubkey: addr(n),
  mint: addr(n + 100),
  owner: WALLET.address,
  ...extra,
});

const unsignedOf = (tx: PreparedTx, variant: "txBase64" | "standard" | "fast" = "txBase64") => {
  const payload = tx.payload as { txBase64: string; variants: { standard: string; fast: string } };
  return getTransactionDecoder().decode(getBase64Encoder().encode(variant === "txBase64" ? payload.txBase64 : payload.variants[variant]));
};

/** The instructions of a built transaction: program, account addresses and data. */
function instructionsOf(tx: PreparedTx, variant: "txBase64" | "standard" | "fast" = "txBase64") {
  const msg = getCompiledTransactionMessageDecoder().decode(unsignedOf(tx, variant).messageBytes);
  if (!("instructions" in msg)) throw new Error("legacy message expected");
  const keys = msg.staticAccounts.map(String);
  return msg.instructions.map((i) => ({
    program: keys[i.programAddressIndex]!,
    accounts: (i.accountIndices ?? []).map((k) => keys[k]!),
    data: [...(i.data ?? [])],
  }));
}

describe("listTokenAccounts", () => {
  it("lists both token programs and says what can be closed", async () => {
    const net = mockNetwork({
      rpc: accountsRpc([
        empty(1),
        empty(2, { amount: 5n }),
        empty(3, { program: TOKEN_2022, extensions: [{ extension: "immutableOwner" }, { extension: "transferFeeAmount", state: { withheldAmount: 0 } }] }),
        empty(4, { program: TOKEN_2022, extensions: [{ extension: "transferFeeAmount", state: { withheldAmount: 7 } }] }),
        empty(5, { closeAuthority: addr(60) }),
        empty(6, { closeAuthority: WALLET.address }),
        empty(7, { program: TOKEN_2022, extensions: [{ extension: "confidentialTransferAccount", state: {} }] }),
        empty(8, { program: TOKEN_2022, extensions: [{ extension: "transferFeeAmount", state: "garbled" }] }),
        { ...empty(9), owner: addr(61) },
      ]),
    });
    const list = await driver().listTokenAccounts(WALLET.address);

    expect(net.calls("getTokenAccountsByOwner").map((c) => (c.params[1] as { programId: string }).programId)).toEqual([TOKEN_PROGRAM, TOKEN_2022]);
    // The account whose owner field is somebody else is never listed.
    expect(list.map((a) => [a.account, a.block])).toEqual([
      [addr(1), null],
      [addr(2), "balance"],
      [addr(3), null],
      [addr(4), "withheld_fees"],
      [addr(5), "close_authority"],
      [addr(6), null],
      [addr(7), "extension"],
      [addr(8), "withheld_fees"],
    ]);
    expect(list[0]).toEqual({
      account: addr(1),
      mint: addr(101),
      program: "token",
      owner: WALLET.address,
      amount: 0n,
      isNative: false,
      closeAuthority: null,
      rentLamports: 2_039_280n,
      hasWithheldFees: false,
      block: null,
    });
    expect(list.find((a) => a.account === addr(3))).toMatchObject({ program: "token-2022", hasWithheldFees: false });
    expect(list.find((a) => a.account === addr(4))?.hasWithheldFees).toBe(true);
  });

  it("names an account's delegate: it never stops a close, and the engine's own close leaves such an account alone (ADR 0026)", async () => {
    mockNetwork({ rpc: accountsRpc([empty(1, { delegate: addr(62) }), empty(2)]) });
    const list = await driver().listTokenAccounts(WALLET.address);
    expect(list.map((a) => [a.account, a.delegate ?? null, a.block])).toEqual([
      [addr(1), addr(62), null],
      [addr(2), null, null],
    ]);
  });

  it("returns a wrapped SOL account's rent without the SOL it wraps, and skips what it can't read", async () => {
    mockNetwork({
      rpc: {
        getTokenAccountsByOwner: (params: unknown[]) =>
          rpcContext(
            (params[1] as { programId: string }).programId === TOKEN_PROGRAM
              ? [
                  entry({ ...empty(1), isNative: true, amount: 0n, lamports: 2_039_280 }),
                  entry({ ...empty(2), isNative: true, amount: 1_000_000n, lamports: 3_039_280 }),
                  { pubkey: addr(3), account: { lamports: 1, owner: TOKEN_PROGRAM, data: ["", "base64"] } },
                ]
              : [],
          ),
      },
    });
    const list = await driver().listTokenAccounts(WALLET.address);
    expect(list.map((a) => [a.account, a.isNative, a.rentLamports, a.block])).toEqual([
      [addr(1), true, 2_039_280n, null],
      [addr(2), true, 2_039_280n, "balance"],
    ]);
  });

  it("refuses an invalid wallet address", async () => {
    mockNetwork({});
    await expect(driver().listTokenAccounts("nope")).rejects.toThrow(/Invalid Solana address/);
  });
});

describe("buildCloseAccounts", () => {
  it("closes each account with the wallet as destination and authority, under the account's own token program", async () => {
    mockNetwork({ rpc: accountsRpc([empty(1), empty(2, { program: TOKEN_2022 })]) });
    const d = driver();
    const txs = await d.buildCloseAccounts(WALLET.address, [addr(1), addr(2)]);

    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({ label: "close-accounts", payload: { lastValidBlockHeight: 4242, close: { accounts: [addr(1), addr(2)] } } });
    expect(instructionsOf(txs[0]!)).toEqual([
      { program: TOKEN_PROGRAM, accounts: [addr(1), WALLET.address, WALLET.address], data: [9] },
      { program: TOKEN_2022, accounts: [addr(2), WALLET.address, WALLET.address], data: [9] },
    ]);
    // The priced variants add only the compute-budget pair (kit appends it).
    expect(instructionsOf(txs[0]!, "fast").map((i) => i.program)).toEqual([TOKEN_PROGRAM, TOKEN_2022, CB, CB]);
    expect(unsignedOf(txs[0]!).signatures).toEqual({ [WALLET.address]: null });
  });

  it("splits into as few transactions as fit, and each one fits the 1232-byte limit with both programs", async () => {
    const accounts = Array.from({ length: 45 }, (_, i) => empty(i + 1, i % 2 ? { program: TOKEN_2022 } : {}));
    mockNetwork({ rpc: accountsRpc(accounts) });
    const d = driver();
    const txs = await d.buildCloseAccounts(
      WALLET.address,
      accounts.map((a) => a.pubkey),
    );

    expect(d.closeAccountsPerTx).toBe(20);
    expect(txs.map((t) => (t.payload as { close: { accounts: string[] } }).close.accounts.length)).toEqual([20, 20, 5]);
    for (const tx of txs) {
      const payload = tx.payload as { txBase64: string; variants: { standard: string; fast: string } };
      for (const wire of [payload.txBase64, payload.variants.standard, payload.variants.fast]) {
        expect(Buffer.from(wire, "base64").length).toBeLessThanOrEqual(1232);
      }
    }
    // Every account is closed exactly once.
    const closed = txs.flatMap((t) => instructionsOf(t).map((i) => i.accounts[0]));
    expect(closed.toSorted()).toEqual(accounts.map((a) => a.pubkey).toSorted());
  });

  it("builds nothing for an account that isn't the wallet's, that holds anything, or is blocked", async () => {
    mockNetwork({
      rpc: accountsRpc([
        empty(1),
        empty(2, { amount: 1n }),
        empty(3, { program: TOKEN_2022, extensions: [{ extension: "transferFeeAmount", state: { withheldAmount: 1 } }] }),
        empty(4, { closeAuthority: addr(60) }),
        empty(5, { program: TOKEN_2022, extensions: [{ extension: "confidentialTransferAccount", state: {} }] }),
      ]),
    });
    const d = driver();
    await expect(d.buildCloseAccounts(WALLET.address, [addr(1), addr(40)])).rejects.toThrow(/not a token account of this wallet/);
    await expect(d.buildCloseAccounts(WALLET.address, [addr(1), addr(2)])).rejects.toThrow(/still holds tokens/);
    await expect(d.buildCloseAccounts(WALLET.address, [addr(3)])).rejects.toThrow(/transfer fees/);
    await expect(d.buildCloseAccounts(WALLET.address, [addr(4)])).rejects.toThrow(/close authority/);
    await expect(d.buildCloseAccounts(WALLET.address, [addr(5)])).rejects.toThrow(/extension/);
    await expect(d.buildCloseAccounts(WALLET.address, [])).rejects.toThrow(/No accounts/);
    await expect(d.buildCloseAccounts(WALLET.address, ["nope"])).rejects.toThrow(/Invalid Solana address/);
    await expect(d.buildCloseAccounts("nope", [addr(1)])).rejects.toThrow(/Invalid Solana address/);
  });

  it("closes a repeated account once", async () => {
    mockNetwork({ rpc: accountsRpc([empty(1)]) });
    const [tx] = await driver().buildCloseAccounts(WALLET.address, [addr(1), addr(1)]);
    expect(instructionsOf(tx!)).toHaveLength(1);
  });
});

describe("fees", () => {
  it("estimates the fee of the variant sign() picks, per level and per account count", async () => {
    mockNetwork({ rpc: accountsRpc(Array.from({ length: 20 }, (_, i) => empty(i + 1))) });
    const d = driver();
    for (const count of [1, 7, 20]) {
      const [tx] = await d.buildCloseAccounts(
        WALLET.address,
        Array.from({ length: count }, (_, i) => addr(i + 1)),
      );
      for (const [level, variant] of [
        ["economy", "txBase64"],
        ["standard", "standard"],
        ["fast", "fast"],
      ] as const) {
        expect(await d.estimateCloseAccountsFee(count, level), `${count} ${level}`).toBe(messageFeeLamports(unsignedOf(tx!, variant)));
      }
    }
  });
});

describe("signing", () => {
  it("signs the transaction it built, at every fee level", async () => {
    mockNetwork({ rpc: accountsRpc([empty(1), empty(2, { program: TOKEN_2022 })]) });
    const d = driver();
    const [tx] = await d.buildCloseAccounts(WALLET.address, [addr(1), addr(2)]);
    for (const feeLevel of ["economy", "standard", "fast"] as const) {
      const signed = await d.sign(tx!, WALLET.secret, { feeLevel });
      expect(signed.hash).toMatch(/^[1-9A-HJ-NP-Za-km-z]{86,88}$/);
      expect(signed.validity).toEqual({ lastValidHeight: "4242" });
    }
  });

  it("refuses a key that isn't the wallet's", async () => {
    mockNetwork({ rpc: accountsRpc([empty(1)]) });
    const [tx] = await driver().buildCloseAccounts(WALLET.address, [addr(1)]);
    await expect(driver().sign(tx!, generateSolanaKey().secret)).rejects.toThrow(/different wallet/);
  });
});

/** A transaction the way a faulty or hostile builder might shape it, for the guard and for sign(). */
async function closeLikeTx(opts: {
  instructions: (w: ReturnType<typeof address>) => Instruction[];
  feePayer?: string;
  priceMicroLamports?: bigint;
  limit?: number;
}): Promise<string> {
  const u8s = (n: bigint, bytes: number): number[] => Array.from({ length: bytes }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));
  const cb = address(CB);
  const wallet = address(opts.feePayer ?? WALLET.address);
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(wallet, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: addr(77) as Blockhash, lastValidBlockHeight: 4242n }, m),
    (m) =>
      appendTransactionMessageInstructions(
        [
          { programAddress: cb, data: Uint8Array.from([2, ...u8s(BigInt(opts.limit ?? 30_000), 4)]) },
          { programAddress: cb, data: Uint8Array.from([3, ...u8s(opts.priceMicroLamports ?? 10_000n, 8)]) },
          ...opts.instructions(wallet),
        ],
        m,
      ),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

const close = (account: string, destination: string, authority: string, program = TOKEN_PROGRAM, data = [9]): Instruction => ({
  programAddress: address(program),
  accounts: [
    { address: address(account), role: AccountRole.WRITABLE },
    { address: address(destination), role: AccountRole.WRITABLE },
    { address: address(authority), role: authority === WALLET.address ? AccountRole.READONLY_SIGNER : AccountRole.READONLY },
  ],
  data: Uint8Array.from(data),
});

describe("the safety check before signing", () => {
  const intent = (accounts: string[], over: Partial<Parameters<typeof assertSafeCloseAccountsTx>[1]> = {}) => ({
    wallet: WALLET.address,
    accounts,
    maxPriorityLamports: 12_500,
    ...over,
  });
  const decode = (base64: string) => getTransactionDecoder().decode(getBase64Encoder().encode(base64));
  const A = addr(1);
  const B = addr(2);
  const SOMEONE = addr(70);

  it("accepts the shapes we build, for both token programs", async () => {
    const tx = decode(await closeLikeTx({ instructions: (w) => [close(A, w, w), close(B, w, w, TOKEN_2022)] }));
    expect(() => assertSafeCloseAccountsTx(tx, intent([A, B]))).not.toThrow();
    // Order of the approved list doesn't matter.
    expect(() => assertSafeCloseAccountsTx(tx, intent([B, A]))).not.toThrow();
  });

  const refused: [string, (w: ReturnType<typeof address>) => Instruction[], RegExp][] = [
    ["rent sent to someone else", (w) => [close(A, SOMEONE, w)], /sends the rent or takes its authority/],
    ["another authority", (w) => [close(A, w, SOMEONE)], /sends the rent or takes its authority/],
    [
      "a multisig close (extra signer accounts)",
      (w) => [{ ...close(A, w, w), accounts: [...close(A, w, w).accounts!, { address: address(SOMEONE), role: AccountRole.READONLY_SIGNER }] }],
      /sends the rent or takes its authority|needs signatures/,
    ],
    [
      "a transfer next to the closes",
      (w) => [
        close(A, w, w),
        {
          programAddress: address(SYSTEM_PROGRAM),
          accounts: [
            { address: w, role: AccountRole.WRITABLE_SIGNER },
            { address: address(SOMEONE), role: AccountRole.WRITABLE },
          ],
          data: Uint8Array.from([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]),
        },
      ],
      /Unexpected instruction/,
    ],
    ["a token transfer", (w) => [{ ...close(A, w, w), data: Uint8Array.from([3, 1, 0, 0, 0, 0, 0, 0, 0]) }], /Unexpected instruction/],
    ["a set-authority", (w) => [{ ...close(A, w, w), data: Uint8Array.from([6, 3, 1]) }], /Unexpected instruction/],
    ["another program", (w) => [close(A, w, w, addr(80))], /Unexpected instruction/],
    ["an account that wasn't approved", (w) => [close(A, w, w), close(addr(3), w, w)], /other accounts than the approved/],
    ["fewer accounts than approved", (w) => [close(A, w, w)], /other accounts than the approved/],
    ["the same account twice", (w) => [close(A, w, w), close(A, w, w)], /twice/],
    ["no close at all", () => [], /closes no account/],
  ];
  for (const [name, instructions, message] of refused) {
    it(`refuses ${name}`, async () => {
      const tx = decode(await closeLikeTx({ instructions }));
      expect(() => assertSafeCloseAccountsTx(tx, intent([A, B]))).toThrow(message);
      // The same transaction is refused by sign() too, whatever the payload claims it is.
    });
  }

  it("refuses a fee payer other than the wallet and a priority fee above the allowance", async () => {
    const other = generateSolanaKey().address;
    const foreign = decode(await closeLikeTx({ feePayer: other, instructions: (w) => [close(A, w, w)] }));
    expect(() => assertSafeCloseAccountsTx(foreign, intent([A]))).toThrow(/not the fee payer/);
    const pricey = decode(await closeLikeTx({ priceMicroLamports: 1_000_000_000n, limit: 100_000, instructions: (w) => [close(A, w, w)] }));
    expect(() => assertSafeCloseAccountsTx(pricey, intent([A]))).toThrow(/Priority fee/);
  });

  it("sign() and simulate() refuse a payload whose transaction does something else", async () => {
    mockNetwork({ rpc: { simulateTransaction: () => simulation() } });
    const d = driver();
    const foreign = await closeLikeTx({ instructions: (w) => [close(A, SOMEONE, w)] });
    const tx: PreparedTx = { label: "close-accounts", payload: { txBase64: foreign, lastValidBlockHeight: 4242, close: { accounts: [A] } } };

    await expect(d.sign(tx, WALLET.secret)).rejects.toThrow(/Refusing to sign: .*sends the rent/);
    const sim = await d.simulate(tx, WALLET.address);
    expect(sim).toMatchObject({ ok: false, error: expect.stringMatching(/Safety check failed: .*sends the rent/) });

    // The priced variants are what gets signed, so a tampered variant is refused even when the plain one is fine.
    const good = await closeLikeTx({ instructions: (w) => [close(A, w, w)] });
    const tampered: PreparedTx = {
      label: "close-accounts",
      payload: { txBase64: good, variants: { standard: foreign, fast: good }, lastValidBlockHeight: 4242, close: { accounts: [A] } },
    };
    await expect(d.sign(tampered, WALLET.secret, { feeLevel: "standard" })).rejects.toThrow(/Refusing to sign/);
    expect((await d.sign(tampered, WALLET.secret, { feeLevel: "economy" })).hash).toBeTruthy();
  });

  it("simulates a transaction that passes", async () => {
    const net = mockNetwork({ rpc: { simulateTransaction: () => simulation({ fee: 5200 }), getFeeForMessage: () => rpcContext(5000) } });
    const tx: PreparedTx = {
      label: "close-accounts",
      payload: { txBase64: await closeLikeTx({ instructions: (w) => [close(A, w, w)] }), lastValidBlockHeight: 4242, close: { accounts: [A] } },
    };
    expect(await driver().simulate(tx, WALLET.address)).toMatchObject({ ok: true, error: null, fee: 5000n });
    expect(net.calls("simulateTransaction")).toHaveLength(1);
  });
});

describe("what a close transaction returned", () => {
  const RENT = 2_039_280;
  const FEE = 5_020;

  async function confirmed(wallet = WALLET.address) {
    mockNetwork({
      rpc: {
        ...accountsRpc([empty(1), empty(2)]),
        getBlockHeight: () => 1000,
        getSignatureStatuses: () => rpcContext([{ slot: 500, confirmations: null, err: null, status: { Ok: null }, confirmationStatus: "finalized" }]),
        getTransaction: () => ({
          ...parsedTx({
            slot: 500,
            signers: [wallet],
            others: [addr(1), addr(2)],
            pre: [1_000_000, RENT, RENT],
            post: [1_000_000 + 2 * RENT - FEE, 0, 0],
            fee: FEE,
          }),
        }),
      },
    });
    const d = driver();
    const [tx] = await d.buildCloseAccounts(WALLET.address, [addr(1), addr(2)]);
    const signed = await d.sign(tx!, WALLET.secret, { feeLevel: "standard" });
    return { d, signed };
  }

  it("is the rent that reached the wallet, with the fee it paid added back", async () => {
    const { d, signed } = await confirmed();
    expect(await d.getTxStatus(signed, { owner: WALLET.address, asset: "native" })).toMatchObject({
      state: "confirmed",
      fee: BigInt(FEE),
      amountOut: BigInt(2 * RENT),
    });
  });

  it("is null when the wallet isn't in the transaction's balances", async () => {
    const { d, signed } = await confirmed(addr(50));
    expect(await d.getTxStatus(signed, { owner: WALLET.address, asset: "native" })).toMatchObject({ state: "confirmed", amountOut: null });
  });
});
