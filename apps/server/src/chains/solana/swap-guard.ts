import { findAssociatedTokenPda } from "@solana-program/token";
import { address, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { WSOL_MINT } from "./balances.ts";

/**
 * Checks a swap transaction returned by Jupiter before the wallet signs it. A compromised or spoofed aggregator
 * response must not be able to slip in a transfer, approval, authority change or account close that moves the
 * wallet's funds elsewhere: only the instruction shapes a Jupiter swap actually uses are accepted (verified against
 * live /swap responses), and every account that could receive value has to be the wallet itself.
 */
export const PROGRAMS = {
  computeBudget: "ComputeBudget111111111111111111111111111111",
  system: "11111111111111111111111111111111",
  token: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  token2022: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  ata: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  memo: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  jupiter: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
} as const;

const SYSTEM_TRANSFER = 2;
const TOKEN_CLOSE_ACCOUNT = 9;
const TOKEN_SYNC_NATIVE = 17;
const ATA_CREATE = 0;
const ATA_CREATE_IDEMPOTENT = 1;
const CB_SET_LIMIT = 2;
const CB_SET_PRICE = 3;

export class SwapGuardError extends Error {}

export interface SwapGuardOptions {
  wallet: string;
  /** Highest priority fee (lamports) this swap may pay; Jupiter was asked for at most this. */
  maxPriorityLamports: number;
}

/** Throws SwapGuardError when the transaction does anything a plain Jupiter swap for `wallet` would not. */
export async function assertSafeSwap(txBase64: string, opts: SwapGuardOptions): Promise<void> {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(txBase64));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (!("instructions" in msg)) throw new SwapGuardError(`Unsupported transaction message version ${String(msg.version)}`);
  const keys = msg.staticAccounts.map(String);
  const wallet = opts.wallet;
  if (keys[0] !== wallet) throw new SwapGuardError("The wallet is not the fee payer");

  // Accounts referenced through lookup tables have indices past the static keys; for the checks below an account we
  // must identify (a recipient, an owner) has to be static, otherwise its identity can't be verified here.
  const at = (index: number | undefined): string | null => (index !== undefined && index < keys.length ? keys[index]! : null);
  const [wsolAta] = await findAssociatedTokenPda({ owner: address(wallet), mint: address(WSOL_MINT), tokenProgram: address(PROGRAMS.token) });

  let limit = 200_000n;
  let microLamports = 0n;

  for (const ins of msg.instructions) {
    const program = keys[ins.programAddressIndex];
    const data = ins.data ?? new Uint8Array();
    const acc = ins.accountIndices ?? [];
    switch (program) {
      case PROGRAMS.computeBudget:
        if (data[0] === CB_SET_LIMIT) limit = BigInt(readU32(data, 1));
        else if (data[0] === CB_SET_PRICE) microLamports = readU64(data, 1);
        break;
      case PROGRAMS.jupiter:
      case PROGRAMS.memo:
        break; // the aggregator program itself is trusted; it only moves what the user authority allows for the route
      case PROGRAMS.ata: {
        if (data.length > 0 && data[0] !== ATA_CREATE && data[0] !== ATA_CREATE_IDEMPOTENT) throw new SwapGuardError("Unexpected associated-token instruction");
        if (at(acc[0]) !== wallet || at(acc[2]) !== wallet) throw new SwapGuardError("Token account created for someone else");
        break;
      }
      case PROGRAMS.system: {
        if (readU32(data, 0) !== SYSTEM_TRANSFER) throw new SwapGuardError("Unexpected system instruction");
        if (at(acc[0]) !== wallet || at(acc[1]) !== wsolAta) throw new SwapGuardError("SOL transfer to an account other than the wallet's wrapped-SOL account");
        break;
      }
      case PROGRAMS.token:
      case PROGRAMS.token2022: {
        if (data[0] === TOKEN_SYNC_NATIVE) break;
        if (data[0] === TOKEN_CLOSE_ACCOUNT) {
          if (at(acc[1]) !== wallet || at(acc[2]) !== wallet) throw new SwapGuardError("Account close sends the balance to someone else");
          break;
        }
        throw new SwapGuardError(`Unexpected token instruction ${data[0] ?? "?"} (transfer/approve/authority changes are not allowed)`);
      }
      default:
        throw new SwapGuardError(`Unexpected program ${program ?? "?"}`);
    }
  }

  const priorityLamports = (microLamports * limit) / 1_000_000n;
  // Small headroom: Jupiter rounds the compute-unit price, and the limit it sizes by simulation varies a little.
  if (priorityLamports > BigInt(Math.ceil(opts.maxPriorityLamports * 1.25)) + 10_000n) {
    throw new SwapGuardError(`Priority fee ${priorityLamports} lamports is above the ${opts.maxPriorityLamports} allowed`);
  }
}

function readU32(data: ArrayLike<number>, offset: number): number {
  if (data.length < offset + 4) return -1;
  return data[offset]! | (data[offset + 1]! << 8) | (data[offset + 2]! << 16) | (data[offset + 3]! * 0x1000000);
}

function readU64(data: ArrayLike<number>, offset: number): bigint {
  if (data.length < offset + 8) return 0n;
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(data[offset + i]!);
  return v;
}
