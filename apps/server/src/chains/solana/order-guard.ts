import { findAssociatedTokenPda } from "@solana-program/token";
import { address, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, type Transaction } from "@solana/kit";
import { z } from "zod";
import { WSOL_MINT, lamportDelta, tokenBalanceDeltas, type BalanceMeta } from "./balances.ts";
import { PROGRAMS, SwapGuardError } from "./swap-guard.ts";

/**
 * The guard for transactions that Jupiter's Swap API V2 builds for /order and lands through /execute. A separate, explicit allowlist
 * from swap-guard.ts, because these transactions are shaped differently: the wallet is a signer but not the fee payer, a second
 * party (the market maker) signs after it, and the instruction that moves the wallet's funds belongs to the Order Engine program.
 *
 * What is accepted is what was observed in live /order responses (December 2026, keyless, for USDC, SOL, TSLAx, ORCLx, ASMLx, WIF and
 * the Ondo tokens TSLAon, ASMLon, AAPLon) and is described by the program owner's published source:
 *   - jup-ag/rfq-webhook-toolkit, idls/order_engine.json and order-engine-sdk/src/fill.rs (what the market-maker side validates
 *     of a fill: compute budget, idempotent associated-account creation, one `fill`);
 *   - order-engine-sdk/src/flash_fill.rs (the maker-side legs of an Ondo mint or redeem: a Jupiter Lend flash loan, a secp256k1
 *     attestation and the Ondo Global Markets mint/redeem, which are the only other programs allowed).
 * The router is `jupiterz`. OKX, DFlow and Metis (as /order's router) are refused by the caller before a transaction is requested:
 * their instruction layouts are not described by anything published by the vendors (OKX and DFlow have on-chain IDLs, but how their
 * commission and platform-fee accounts are paid is not specified), and Metis never answered /order keyless.
 *
 * The rules, for the wallet W that signs:
 *   1. W is a signer, appears once, and does not pay the fee (a gasless fill: the maker pays it).
 *   2. Only these instructions exist: compute budget (limit, price), associated-token `create idempotent` for W's own accounts of the
 *      input or output mint, exactly one Order Engine `fill`, and the maker-side flash-loan/Ondo/secp256k1 legs.
 *   3. The fill's taker is W; its taker token accounts are W's canonical associated accounts of the right mints and token programs
 *      (or absent for native SOL on that side, and then the mint is wrapped SOL); the maker is another signer; the input amount is
 *      exactly the approved amount; the output amount is at least the approved minimum; it expires soon.
 *   4. The maker-side legs never name W or W's token accounts, so W's signature is not an authority in any of them.
 * What the transaction does with W's money is then shown by simulating exactly these bytes (proveOrderSwap).
 */

export const ORDER_PROGRAMS = {
  orderEngine: "61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH",
  flashLoan: "jupgfSgfuAXv4B6R2Uxu85Z1qdzgju79s6MfZekN6XS",
  ondoGm: "XzTT4XB8m7sLD2xi6snefSasaswsKCxx5Tifjondogm",
  secp256k1: "KeccakSecp256k11111111111111111111111111111",
} as const;

/** The only router whose transactions this guard understands. */
export const VERIFIED_ORDER_ROUTERS: readonly string[] = ["jupiterz"];
/** Routers /order is asked to leave out, so a quote that cannot be executed never wins the comparison. */
export const EXCLUDED_ORDER_ROUTERS: readonly string[] = ["metis", "dflow", "okx"];

const FILL_DISCRIMINATOR = [168, 96, 183, 163, 92, 10, 40, 160];
/** Instruction arguments per order_engine.json: input_amount u64, output_amount u64, expire_at i64. */
const FILL_ARGS_BYTES = 24;
/** The deployed program's data carries five more bytes than the published IDL: the fee in bps (as in the order's feeBps) and four zero bytes. */
const FILL_TAIL_BYTES = 5;
const FILL_MIN_ACCOUNTS = 11;
const ATA_CREATE_IDEMPOTENT = 1;
const CB_SET_LIMIT = 2;
const CB_SET_PRICE = 3;
/** Anchor discriminators of the maker-side instructions, from flash_fill.rs (flashloan borrow/payback; Ondo mint/redeem for USDC and Portfolio Tokens). */
const FLASH_DISCRIMINATORS: readonly (readonly number[])[] = [
  [103, 19, 78, 24, 240, 9, 135, 63],
  [213, 47, 153, 137, 84, 243, 94, 232],
];
const ONDO_DISCRIMINATORS: readonly (readonly number[])[] = [
  [128, 28, 133, 173, 71, 142, 185, 206],
  [150, 9, 215, 220, 255, 157, 74, 78],
  [107, 162, 212, 214, 182, 25, 85, 101],
  [178, 7, 83, 92, 186, 88, 70, 225],
];
/** A quote is signed within this many seconds of its expiry at most, and not when it is about to run out. */
export const ORDER_MAX_TTL_SEC = 300;
export const ORDER_MIN_TTL_SEC = 10;
/**
 * Rent the wallet may pay for each token account the transaction opens for it. A ceiling, not today's rent: a Token-2022 account with
 * extensions was a little over 0.0021 SOL when this was set and is 790,525 lamports (179 bytes) on 2026-12-24; the rent only falls on
 * the published schedule, and the simulation shows what is really taken.
 */
export const ORDER_RENT_ALLOWANCE_PER_ACCOUNT = 3_000_000n;

/** What the owner's engine approved for one order, serialisable (amounts as decimal strings) so it is checked again at simulation and signing. */
export const OrderIntent = z.object({
  wallet: z.string(),
  inputMint: z.string(),
  inputNative: z.boolean(),
  inputTokenProgram: z.string(),
  outputMint: z.string(),
  outputNative: z.boolean(),
  outputTokenProgram: z.string(),
  amountIn: z.string().regex(/^\d+$/),
  minOut: z.string().regex(/^\d+$/),
});
export type OrderIntent = z.infer<typeof OrderIntent>;

export interface VerifiedOrder {
  /** Output amount the Order Engine instruction pays the wallet. */
  amountOut: bigint;
  /** Unix seconds until which the maker honours the fill. */
  expireAt: number;
  feePayer: string;
  maker: string;
  /** Token accounts the transaction opens for the wallet (the wallet pays their rent). */
  opensAccounts: number;
  /** Basis points stated in the fill's trailing bytes. */
  feeBps: number;
}

export interface AddressLookup {
  lookupTableAddress: string;
  writableIndexes: readonly number[];
  readonlyIndexes: readonly number[];
}

export interface OrderGuardContext {
  /** Addresses the message loads from its lookup tables, in message order (all writable ones, then all readonly ones). */
  loaded: readonly string[];
  /** Unix seconds. */
  nowSec: number;
  /** How long the fill must still be good for (default ORDER_MIN_TTL_SEC): a quote needs time to be signed and sent, signing only needs it alive. */
  minTtlSec?: number;
}

const unsupported = (why: string) => new SwapGuardError(why, "unsupported");

function decode(tx: Pick<Transaction, "messageBytes">) {
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (!("instructions" in msg)) throw unsupported(`Unsupported transaction message version ${String(msg.version)}`);
  return msg;
}

/** A v0 message names its lookup tables; a legacy one has none. */
const lookupsOf = (msg: ReturnType<typeof decode>) => ("addressTableLookups" in msg ? (msg.addressTableLookups ?? []) : []);

/** The lookup tables a transaction's message loads accounts from. Empty for a message without any. */
export function messageLookups(tx: Pick<Transaction, "messageBytes">): AddressLookup[] {
  const msg = decode(tx);
  return lookupsOf(msg).map((l) => ({
    lookupTableAddress: String(l.lookupTableAddress),
    writableIndexes: [...l.writableIndexes],
    readonlyIndexes: [...l.readonlyIndexes],
  }));
}

/** The addresses a message loads, from the contents of its tables: every table's writable entries first, then every table's readonly ones. */
export function loadedAddresses(lookups: readonly AddressLookup[], tables: ReadonlyMap<string, readonly string[]>): string[] {
  const pick = (kind: "writableIndexes" | "readonlyIndexes") =>
    lookups.flatMap((l) =>
      l[kind].map((index) => {
        const entry = tables.get(l.lookupTableAddress)?.[index];
        if (entry === undefined) throw unsupported(`The lookup table ${l.lookupTableAddress} has no entry ${index}`);
        return entry;
      }),
    );
  return [...pick("writableIndexes"), ...pick("readonlyIndexes")];
}

const startsWith = (data: Uint8Array, prefix: readonly number[]) => prefix.every((byte, i) => data[i] === byte);
const u64At = (data: Uint8Array, offset: number): bigint => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(offset, true);
const i64At = (data: Uint8Array, offset: number): bigint => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigInt64(offset, true);

async function ata(owner: string, mint: string, tokenProgram: string): Promise<string> {
  const [pda] = await findAssociatedTokenPda({ owner: address(owner), mint: address(mint), tokenProgram: address(tokenProgram) });
  return pda;
}

/**
 * Throws SwapGuardError ("unsupported" for a form this guard doesn't know, "unsafe" when the transaction contradicts the intent)
 * unless `tx` is an order the wallet may sign. Pure: everything it reads is in its arguments, so signing can repeat the check offline.
 */
export async function assertSafeOrderTransaction(tx: Pick<Transaction, "messageBytes">, intent: OrderIntent, ctx: OrderGuardContext): Promise<VerifiedOrder> {
  const msg = decode(tx);
  const wallet = intent.wallet;
  const amountIn = BigInt(intent.amountIn);
  const minOut = BigInt(intent.minOut);
  const staticKeys = msg.staticAccounts.map(String);
  const lookups = lookupsOf(msg);
  const expectedLoaded = lookups.reduce((n, l) => n + l.writableIndexes.length + l.readonlyIndexes.length, 0);
  if (ctx.loaded.length !== expectedLoaded) throw unsupported("The lookup tables were not resolved for this message");
  const keys = [...staticKeys, ...ctx.loaded];

  // 1. The wallet signs, once, and someone else pays the fee.
  const signers = staticKeys.slice(0, msg.header.numSignerAccounts);
  const walletSlot = staticKeys.indexOf(wallet);
  if (walletSlot < 0 || walletSlot >= signers.length || staticKeys.lastIndexOf(wallet) !== walletSlot || ctx.loaded.includes(wallet))
    throw new SwapGuardError("The wallet is not one of the transaction's signers");
  const feePayer = staticKeys[0]!;
  if (feePayer === wallet) throw unsupported("The wallet pays the network fee: only fills the market maker pays for are accepted");
  if (signers.length > 3) throw unsupported("The transaction needs more signers than a market-maker fill has");

  const [inputAta, outputAta] = await Promise.all([
    ata(wallet, intent.inputMint, intent.inputTokenProgram),
    ata(wallet, intent.outputMint, intent.outputTokenProgram),
  ]);
  const walletAccounts = new Set([wallet, inputAta, outputAta]);
  const at = (accounts: readonly number[], position: number): string => {
    const index = accounts[position];
    const key = index === undefined ? undefined : keys[index];
    if (key === undefined) throw unsupported(`An instruction names an account that the message does not have (position ${position})`);
    return key;
  };

  let fill: { amountOut: bigint; expireAt: number; maker: string; feeBps: number } | null = null;
  let opensAccounts = 0;
  for (const ins of msg.instructions) {
    const program = keys[ins.programAddressIndex];
    const data = Uint8Array.from(ins.data ?? []);
    const accounts = ins.accountIndices ?? [];
    switch (program) {
      case PROGRAMS.computeBudget:
        if (data[0] !== CB_SET_LIMIT && data[0] !== CB_SET_PRICE) throw unsupported(`Unexpected compute-budget instruction ${data[0] ?? "?"}`);
        break;
      case PROGRAMS.ata: {
        if (data.length !== 1 || data[0] !== ATA_CREATE_IDEMPOTENT || accounts.length !== 6) throw unsupported("Unexpected associated-token instruction");
        const [funder, account, owner, mint, , tokenProgram] = [0, 1, 2, 3, 4, 5].map((i) => at(accounts, i));
        if (owner !== wallet) throw new SwapGuardError("Token account created for someone else");
        if (!signers.includes(funder!)) throw new SwapGuardError("The token account is paid for by an account that does not sign");
        if (mint !== intent.inputMint && mint !== intent.outputMint)
          throw new SwapGuardError("The swap creates a token account for a mint other than the swap's");
        if (tokenProgram !== PROGRAMS.token && tokenProgram !== PROGRAMS.token2022)
          throw new SwapGuardError("Token account created under an unknown token program");
        if (account !== (await ata(wallet, mint!, tokenProgram!))) throw new SwapGuardError("The swap creates a token account other than the wallet's own");
        if (funder === wallet) opensAccounts++;
        break;
      }
      case ORDER_PROGRAMS.orderEngine: {
        if (fill) throw new SwapGuardError("More than one fill instruction");
        if (!startsWith(data, FILL_DISCRIMINATOR)) throw unsupported("Unsupported Order Engine instruction");
        if (data.length !== 8 + FILL_ARGS_BYTES && data.length !== 8 + FILL_ARGS_BYTES + FILL_TAIL_BYTES)
          throw unsupported(`The fill's data has an unexpected length (${data.length})`);
        const tail = data.subarray(8 + FILL_ARGS_BYTES);
        if (tail.length > 0 && tail.subarray(1).some((byte) => byte !== 0)) throw unsupported("The fill carries data this guard does not know");
        if (accounts.length < FILL_MIN_ACCOUNTS) throw unsupported("The fill has fewer accounts than the Order Engine's");
        const [taker, maker, takerIn, makerIn, takerOut, makerOut, inputMint, inputProgram, outputMint, outputProgram, system] = Array.from(
          { length: 11 },
          (_, i) => at(accounts, i),
        );
        if (taker !== wallet) throw new SwapGuardError("The fill's taker is not the wallet");
        if (walletAccounts.has(makerIn!) || walletAccounts.has(makerOut!)) throw new SwapGuardError("The fill's maker accounts are the wallet's");
        if (maker === wallet || !signers.includes(maker!)) throw new SwapGuardError("The fill's maker is not another signer of the transaction");
        if (inputMint !== intent.inputMint || outputMint !== intent.outputMint) throw new SwapGuardError("The fill swaps other mints than the approved ones");
        if (inputProgram !== intent.inputTokenProgram || outputProgram !== intent.outputTokenProgram)
          throw new SwapGuardError("The fill names other token programs than the mints' own");
        if (system !== PROGRAMS.system) throw new SwapGuardError("The fill's system program is not the system program");
        // An absent optional account is encoded as the program's own id: that is how native SOL is paid, and only wrapped SOL may be.
        const absent = ORDER_PROGRAMS.orderEngine;
        if (intent.inputNative ? takerIn !== absent : takerIn !== inputAta)
          throw new SwapGuardError("The fill's input is not taken from the wallet's own account for the input mint");
        if (intent.outputNative ? takerOut !== absent : takerOut !== outputAta)
          throw new SwapGuardError("The fill's output is not paid to the wallet's own account for the output mint");
        if ((intent.inputNative && intent.inputMint !== WSOL_MINT) || (intent.outputNative && intent.outputMint !== WSOL_MINT))
          throw new SwapGuardError("Native SOL is paid for a mint other than wrapped SOL");
        for (const extra of accounts.slice(FILL_MIN_ACCOUNTS)) {
          if (walletAccounts.has(keys[extra] ?? "")) throw new SwapGuardError("The fill names the wallet's accounts among its extra accounts");
        }
        const inputAmount = u64At(data, 8);
        const outputAmount = u64At(data, 16);
        if (inputAmount !== amountIn) throw new SwapGuardError(`The fill takes ${inputAmount} instead of ${amountIn}`);
        if (outputAmount < minOut) throw new SwapGuardError(`The fill pays ${outputAmount}, below the approved minimum ${minOut}`);
        const expireAt = Number(i64At(data, 16 + 8));
        if (expireAt < ctx.nowSec + (ctx.minTtlSec ?? ORDER_MIN_TTL_SEC)) throw unsupported("The fill is about to expire");
        if (expireAt > ctx.nowSec + ORDER_MAX_TTL_SEC) throw unsupported("The fill is valid for longer than a quote should be");
        fill = { amountOut: outputAmount, expireAt, maker: maker!, feeBps: tail[0] ?? 0 };
        break;
      }
      case ORDER_PROGRAMS.secp256k1:
        break;
      case ORDER_PROGRAMS.flashLoan:
      case ORDER_PROGRAMS.ondoGm: {
        const known = program === ORDER_PROGRAMS.flashLoan ? FLASH_DISCRIMINATORS : ONDO_DISCRIMINATORS;
        if (!known.some((d) => startsWith(data, d))) throw unsupported(`Unknown instruction of ${program}`);
        // The wallet's signature must not be an authority here: it appears in none of these instructions.
        if (accounts.some((index) => walletAccounts.has(keys[index] ?? ""))) throw new SwapGuardError(`${program} names the wallet or its token accounts`);
        break;
      }
      default:
        throw unsupported(`Unexpected program ${program ?? "?"}`);
    }
  }
  if (!fill) throw unsupported("There is no fill instruction");
  return { amountOut: fill.amountOut, expireAt: fill.expireAt, feePayer, maker: fill.maker, opensAccounts, feeBps: fill.feeBps };
}

export function decodeOrderTransaction(txBase64: string) {
  return getTransactionDecoder().decode(getBase64Encoder().encode(txBase64));
}

export interface OrderProofInput {
  wallet: string;
  /** The wallet's index in the simulated transaction's account list. */
  walletIndex: number;
  intent: OrderIntent;
  /** The simulation's own balances (a snapshot consistent with its result). */
  balances: BalanceMeta;
  /** Accounts the wallet pays rent for (VerifiedOrder.opensAccounts). */
  opensAccounts: number;
}

export type OrderProof = { ok: true; amountOut: bigint } | { ok: false; error: string; amountOut: bigint | null };

/**
 * What the simulation of the exact bytes must show: the wallet gives at most the approved input, receives at least the approved
 * minimum of the output, and nothing else of its own changes beyond the rent of the accounts opened for it. The wallet pays no network fee.
 */
export function proveOrderSwap(input: OrderProofInput): OrderProof {
  const { wallet, intent } = input;
  const amountIn = BigInt(intent.amountIn);
  const minOut = BigInt(intent.minOut);
  const refuse = (error: string, amountOut: bigint | null = null): OrderProof => ({ ok: false, error, amountOut });
  if (!input.balances.preTokenBalances || !input.balances.postTokenBalances)
    return refuse("The simulation returned no token balances; the swap cannot be proven");

  let inputDelta = 0n;
  let outputDelta = 0n;
  for (const row of tokenBalanceDeltas(input.balances, wallet)) {
    if (!intent.inputNative && row.mint === intent.inputMint) inputDelta += row.delta;
    else if (!intent.outputNative && row.mint === intent.outputMint) outputDelta += row.delta;
    else if (row.delta !== 0n) return refuse(`The swap changes the wallet's balance of ${row.mint}`);
  }
  const lamports = lamportDelta(input.balances, input.walletIndex);
  if (lamports === null) return refuse("The simulation returned no balance for the wallet");

  if (-inputDelta > amountIn) return refuse(`The wallet's ${intent.inputMint} balance falls by ${-inputDelta}, above the approved ${amountIn}`);
  const rent = ORDER_RENT_ALLOWANCE_PER_ACCOUNT * BigInt(input.opensAccounts);
  const spentNative = (intent.inputNative ? amountIn : 0n) + rent;
  const gainedNative = intent.outputNative ? minOut : 0n;
  if (lamports < gainedNative - spentNative)
    return refuse(`The wallet's SOL would change by ${lamports}, outside what the swap allows (at least ${gainedNative - spentNative})`);

  const amountOut = intent.outputNative ? lamports : outputDelta;
  if (amountOut < minOut) return refuse(`The wallet would receive ${amountOut}, below the approved minimum ${minOut}`, amountOut > 0n ? amountOut : 0n);
  return { ok: true, amountOut };
}
