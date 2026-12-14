import { readFileSync } from "node:fs";
import { findAssociatedTokenPda } from "@solana-program/token";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  getBase64Encoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
  type Instruction,
  type Transaction,
} from "@solana/kit";
import { loadedAddresses, messageLookups, ORDER_PROGRAMS, type OrderIntent } from "../../src/chains/solana/order-guard.ts";
import { PROGRAMS } from "../../src/chains/solana/swap-guard.ts";
import { addr, TOKEN_2022, TOKEN_PROGRAM, USDC, WSOL } from "./helpers.ts";

/** Recorded answers of GET api.jup.ag/swap/v2/order (see the fixture's `source`): the transactions are real, unsigned and long expired. */
export interface RecordedOrder {
  name: string;
  description: string;
  inputNative: boolean;
  outputNative: boolean;
  inputTokenProgram: string;
  outputTokenProgram: string;
  order: {
    inputMint: string;
    outputMint: string;
    inAmount: string;
    outAmount: string;
    otherAmountThreshold: string;
    router: string;
    requestId: string;
    transaction: string;
    taker: string;
    feeBps: number;
    expireAt: string;
    signatureFeePayer: string;
    priceImpactPct: string;
  } & Record<string, unknown>;
}
export const recorded = JSON.parse(readFileSync(new URL("./fixtures/jupiter-order.json", import.meta.url), "utf8")) as {
  taker: string;
  tables: Record<string, { owner: string; addresses: string[] }>;
  cases: RecordedOrder[];
};
export const tablesMap = new Map(Object.entries(recorded.tables).map(([k, v]) => [k, v.addresses]));

export function decodeTx(base64: string): Transaction {
  return getTransactionDecoder().decode(getBase64Encoder().encode(base64));
}

/** The intent that approves exactly what a recorded order does. */
export function intentOf(c: RecordedOrder, over: Partial<OrderIntent> = {}): OrderIntent {
  return {
    wallet: recorded.taker,
    inputMint: c.order.inputMint,
    inputNative: c.inputNative,
    inputTokenProgram: c.inputTokenProgram,
    outputMint: c.order.outputMint,
    outputNative: c.outputNative,
    outputTokenProgram: c.outputTokenProgram,
    amountIn: c.order.inAmount,
    minOut: c.order.outAmount,
    ...over,
  };
}

/** A context a recorded order is judged in: some time before its fill expires. */
export function ctxOf(c: RecordedOrder, tx: Pick<Transaction, "messageBytes">, secondsLeft = 40) {
  return { loaded: loadedAddresses(messageLookups(tx), tablesMap), nowSec: Number(c.order.expireAt) - secondsLeft };
}

/** Re-encodes a transaction's message after `change` edited a mutable copy of it (the guard reads only the message). */
export function reencode(tx: Pick<Transaction, "messageBytes">, change: (msg: MutableMessage) => void): Pick<Transaction, "messageBytes"> {
  const decoded = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as MutableMessage;
  const msg: MutableMessage = {
    ...decoded,
    staticAccounts: [...decoded.staticAccounts],
    instructions: decoded.instructions.map((i) => ({ ...i, accountIndices: [...(i.accountIndices ?? [])], data: Uint8Array.from(i.data ?? []) })),
    header: { ...decoded.header },
  };
  change(msg);
  return { messageBytes: getCompiledTransactionMessageEncoder().encode(msg as never) as Transaction["messageBytes"] };
}
export interface MutableMessage {
  version: number | "legacy";
  header: { numSignerAccounts: number; numReadonlySignerAccounts: number; numReadonlyNonSignerAccounts: number };
  staticAccounts: string[];
  instructions: { programAddressIndex: number; accountIndices: number[]; data: Uint8Array }[];
  lifetimeToken: string;
  addressTableLookups?: unknown[];
}

const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return [...b];
};
const u32 = (n: number) => [...new Uint8Array(new Uint32Array([n]).buffer)];

export async function ataOf(owner: string, mint: string, program: string): Promise<string> {
  const [pda] = await findAssociatedTokenPda({ owner: address(owner), mint: address(mint), tokenProgram: address(program) });
  return pda;
}

export interface OrderTxOptions {
  wallet: string;
  maker?: string;
  /** Pays the fee. Default: the maker. */
  feePayer?: string;
  /** Pays for the account the transaction opens for the wallet (omit: none is opened). */
  ataFunder?: string;
  inputMint?: string;
  outputMint?: string;
  inputProgram?: string;
  outputProgram?: string;
  inputNative?: boolean;
  outputNative?: boolean;
  amountIn?: bigint;
  amountOut?: bigint;
  expireAt?: number;
  tail?: number[] | null;
  extra?: Instruction[];
  /** Replaces the fill's accounts, by position. */
  fillAccounts?: Record<number, string>;
  /** The fill's maker is a plain account that does not sign (default: it signs). */
  makerSilent?: boolean;
}

/** A transaction shaped like the recorded USDC → token fills of the Order Engine, for a wallet whose key a test holds. */
export async function orderLikeTx(
  o: OrderTxOptions,
): Promise<{ tx: Transaction; base64: string; intent: OrderIntent; keys: { inputAta: string; outputAta: string; maker: string } }> {
  const maker = o.maker ?? addr(201);
  const feePayer = o.feePayer ?? maker;
  const inputMint = o.inputMint ?? USDC;
  const outputMint = o.outputMint ?? addr(150);
  const inputProgram = o.inputProgram ?? TOKEN_PROGRAM;
  const outputProgram = o.outputProgram ?? TOKEN_2022;
  const amountIn = o.amountIn ?? 10_000_000n;
  const amountOut = o.amountOut ?? 2_811_025n;
  const expireAt = o.expireAt ?? 1_900_000_060;
  const inputAta = await ataOf(o.wallet, inputMint, inputProgram);
  const outputAta = await ataOf(o.wallet, outputMint, outputProgram);
  const makerIn = addr(202);
  const makerOut = addr(203);
  const orderEngine = ORDER_PROGRAMS.orderEngine;
  const w = (a: string, role: AccountRole) => ({ address: address(a), role });
  const fillAccounts = [
    o.wallet,
    maker,
    o.inputNative ? orderEngine : inputAta,
    makerIn,
    o.outputNative ? orderEngine : outputAta,
    makerOut,
    inputMint,
    inputProgram,
    outputMint,
    outputProgram,
    PROGRAMS.system,
  ].map((a, i) => o.fillAccounts?.[i] ?? a);
  const roles = [
    AccountRole.WRITABLE_SIGNER,
    o.makerSilent ? AccountRole.WRITABLE : AccountRole.WRITABLE_SIGNER,
    // An absent optional account is the program's own id, and a program can't be writable in its own instruction.
    o.inputNative ? AccountRole.READONLY : AccountRole.WRITABLE,
    AccountRole.WRITABLE,
    o.outputNative ? AccountRole.READONLY : AccountRole.WRITABLE,
    AccountRole.WRITABLE,
    AccountRole.READONLY,
    AccountRole.READONLY,
    AccountRole.READONLY,
    AccountRole.READONLY,
    AccountRole.READONLY,
  ];
  const tail = o.tail === undefined ? [10, 0, 0, 0, 0] : (o.tail ?? []);
  const instructions: Instruction[] = [
    { programAddress: address(PROGRAMS.computeBudget), data: Uint8Array.from([2, ...u32(60_000)]) },
    { programAddress: address(PROGRAMS.computeBudget), data: Uint8Array.from([3, ...u64(200_000n)]) },
    ...(o.ataFunder
      ? [
          {
            programAddress: address(PROGRAMS.ata),
            accounts: [
              w(o.ataFunder, AccountRole.WRITABLE_SIGNER),
              w(outputAta, AccountRole.WRITABLE),
              w(o.wallet, AccountRole.READONLY),
              w(outputMint, AccountRole.READONLY),
              w(PROGRAMS.system, AccountRole.READONLY),
              w(outputProgram, AccountRole.READONLY),
            ],
            data: Uint8Array.from([1]),
          } satisfies Instruction,
        ]
      : []),
    {
      programAddress: address(orderEngine),
      accounts: fillAccounts.map((a, i) => w(a, roles[i]!)),
      data: Uint8Array.from([168, 96, 183, 163, 92, 10, 40, 160, ...u64(amountIn), ...u64(amountOut), ...u64(BigInt(expireAt)), ...tail]),
    },
    ...(o.extra ?? []),
  ];
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(feePayer), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: addr(77) as Blockhash, lastValidBlockHeight: 4242n }, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const tx = compileTransaction(message);
  const intent: OrderIntent = {
    wallet: o.wallet,
    inputMint,
    inputNative: o.inputNative ?? false,
    inputTokenProgram: inputProgram,
    outputMint,
    outputNative: o.outputNative ?? false,
    outputTokenProgram: outputProgram,
    amountIn: amountIn.toString(),
    minOut: amountOut.toString(),
  };
  return { tx, base64: getBase64EncodedWireTransaction(tx), intent, keys: { inputAta, outputAta, maker } };
}

export { USDC, WSOL };
