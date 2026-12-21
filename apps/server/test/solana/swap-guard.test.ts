import { AccountRole, address, type Instruction } from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import { describe, expect, it } from "vitest";
import { assertSafeSwap, PROGRAMS, SwapGuardError } from "../../src/chains/solana/swap-guard.ts";
import { addr, jupiterLikeTx, jupiterRouteTx, JUP, TOKEN_2022, USDC, WSOL, wsolWrap, type RouteTxOptions } from "./helpers.ts";

const WALLET = addr(9);
const ATTACKER = addr(66);
const opts = {
  wallet: WALLET,
  maxPriorityLamports: 200_000,
  plain: { inputMint: WSOL, outputMint: JUP, amountIn: 10_000_000n, minOut: 3_027_005n },
};
const u32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return [...b];
};
const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return [...b];
};
const w = (a: string, role = AccountRole.WRITABLE) => ({ address: address(a), role });

async function wsolAta(owner: string): Promise<string> {
  const [ata] = await findAssociatedTokenPda({ owner: address(owner), mint: address(WSOL), tokenProgram: address(PROGRAMS.token) });
  return ata;
}

const rejects = async (extra: Instruction[], price?: bigint) =>
  expect(assertSafeSwap(await jupiterLikeTx(WALLET, extra, price), opts)).rejects.toBeInstanceOf(SwapGuardError);

describe("a plain swap spends what was asked and nothing else", () => {
  const ata = async (owner: string, mint: string, program: string = PROGRAMS.token) =>
    (await findAssociatedTokenPda({ owner: address(owner), mint: address(mint), tokenProgram: address(program) }))[0];
  const IN = 10_000_000n;
  const plain = { inputMint: USDC, outputMint: JUP, amountIn: IN, minOut: 3_027_005n };
  const tx = async (over: Partial<RouteTxOptions> = {}) =>
    jupiterRouteTx({
      wallet: WALLET,
      source: await ata(WALLET, USDC),
      destination: PROGRAMS.jupiter, // absent: the output stays on the wallet's own account
      userDestination: await ata(WALLET, JUP),
      sourceMint: USDC,
      destinationMint: JUP,
      inAmount: IN,
      quotedOut: 3_057_580n,
      ...over,
    });
  const check = async (over: Partial<RouteTxOptions> = {}, intent = plain) => assertSafeSwap(await tx(over), { ...opts, plain: intent });

  it("accepts both route forms, a Token-2022 output and wrapped SOL in", async () => {
    await expect(check()).resolves.toBeUndefined();
    await expect(check({ form: "shared", destination: await ata(WALLET, JUP) })).resolves.toBeUndefined();
    await expect(check({ userDestination: await ata(WALLET, JUP, TOKEN_2022) })).resolves.toBeUndefined();
    const wsol = await ata(WALLET, WSOL);
    await expect(check({ source: wsol, sourceMint: WSOL, ...wsolWrap(WALLET, wsol, IN) }, { ...plain, inputMint: WSOL })).resolves.toBeUndefined();
  });

  it.each([
    ["more of the input than asked", async () => ({ inAmount: IN * 100n })],
    ["a floor below the approved minimum", async () => ({ slippageBps: 9_000 })],
    ["another token of the wallet's as the input", async () => ({ source: await ata(WALLET, JUP) })],
    ["an output account of someone else's", async () => ({ userDestination: await ata(ATTACKER, JUP) })],
    ["a destination of someone else's", async () => ({ destination: await ata(ATTACKER, JUP) })],
    ["a shared route paying someone else", async () => ({ form: "shared" as const, destination: await ata(ATTACKER, JUP) })],
    ["a platform fee", async () => ({ platformFee: addr(50), platformFeeBps: 200 })],
    ["a second swap", async () => ({ twice: true })],
    ["an instruction that can't be read", async () => ({ form: "unknown" as const })],
    ["bytes after the arguments", async () => ({ trailing: [0] })],
  ])("refuses %s", async (_name, over) => {
    await expect(check(await over())).rejects.toBeInstanceOf(SwapGuardError);
  });

  it("refuses to wrap more SOL than the swap's input, or any when the input is a token", async () => {
    const wsol = await ata(WALLET, WSOL);
    const wrap = wsolWrap(WALLET, wsol, IN + 1n);
    await expect(check({ source: wsol, sourceMint: WSOL, ...wrap }, { ...plain, inputMint: WSOL })).rejects.toThrow(/SOL transfer larger/);
    await expect(check(wsolWrap(WALLET, wsol, 1n))).rejects.toThrow(/SOL transfer larger/);
  });
});

describe("Jupiter swap guard", () => {
  it("accepts a plain swap, SOL wrapping into the wallet's own wSOL account, and an unwrap back to the wallet", async () => {
    const ata = await wsolAta(WALLET);
    const extra: Instruction[] = [
      {
        programAddress: address(PROGRAMS.ata),
        accounts: [w(WALLET, AccountRole.WRITABLE_SIGNER), w(ata), w(WALLET, AccountRole.READONLY), w(WSOL, AccountRole.READONLY)],
        data: Uint8Array.from([1]),
      },
      {
        programAddress: address(PROGRAMS.system),
        accounts: [w(WALLET, AccountRole.WRITABLE_SIGNER), w(ata)],
        data: Uint8Array.from([...u32(2), ...u64(5_000_000n)]),
      },
      { programAddress: address(PROGRAMS.token), accounts: [w(ata)], data: Uint8Array.from([17]) },
      {
        programAddress: address(PROGRAMS.token),
        accounts: [w(ata), w(WALLET, AccountRole.WRITABLE_SIGNER), w(WALLET, AccountRole.WRITABLE_SIGNER)],
        data: Uint8Array.from([9]),
      },
    ];
    await expect(assertSafeSwap(await jupiterLikeTx(WALLET, extra), opts)).resolves.toBeUndefined();
  });

  it("rejects a SOL transfer to anyone else", async () => {
    await rejects([
      {
        programAddress: address(PROGRAMS.system),
        accounts: [w(WALLET, AccountRole.WRITABLE_SIGNER), w(ATTACKER)],
        data: Uint8Array.from([...u32(2), ...u64(1n)]),
      },
    ]);
  });

  it("rejects token transfers, approvals and authority changes", async () => {
    for (const op of [3, 4, 6, 12, 13]) {
      await rejects([
        {
          programAddress: address(PROGRAMS.token),
          accounts: [w(addr(40)), w(ATTACKER), w(WALLET, AccountRole.WRITABLE_SIGNER)],
          data: Uint8Array.from([op, ...u64(1n)]),
        },
      ]);
    }
  });

  it("rejects closing a token account into someone else's wallet", async () => {
    await rejects([
      { programAddress: address(PROGRAMS.token), accounts: [w(addr(40)), w(ATTACKER), w(WALLET, AccountRole.WRITABLE_SIGNER)], data: Uint8Array.from([9]) },
    ]);
  });

  it("rejects a token account created for another owner", async () => {
    await rejects([
      {
        programAddress: address(PROGRAMS.ata),
        accounts: [w(WALLET, AccountRole.WRITABLE_SIGNER), w(addr(41)), w(ATTACKER, AccountRole.READONLY), w(WSOL, AccountRole.READONLY)],
        data: Uint8Array.from([1]),
      },
    ]);
  });

  it("rejects unknown programs", async () => {
    await rejects([{ programAddress: address(addr(55)), accounts: [w(WALLET, AccountRole.WRITABLE_SIGNER)], data: Uint8Array.from([1]) }]);
  });

  it("rejects a priority fee far above what was asked for", async () => {
    // 200k compute units at 10 SOL-lamport-per-CU-ish price: way past the 200k-lamport cap.
    await rejects([], 50_000_000_000n);
  });
});
