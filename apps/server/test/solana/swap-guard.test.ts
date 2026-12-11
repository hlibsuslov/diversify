import { AccountRole, address, type Instruction } from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import { describe, expect, it } from "vitest";
import { assertSafeSwap, PROGRAMS, SwapGuardError } from "../../src/chains/solana/swap-guard.ts";
import { addr, jupiterLikeTx, WSOL } from "./helpers.ts";

const WALLET = addr(9);
const ATTACKER = addr(66);
const opts = { wallet: WALLET, maxPriorityLamports: 200_000 };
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
