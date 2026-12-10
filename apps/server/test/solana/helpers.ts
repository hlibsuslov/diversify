import { getBase58Decoder } from "@solana/kit";
import { vi } from "vitest";
import { SolanaDriver, type SolanaDriverOptions } from "../../src/chains/solana/driver.ts";

export const RPC_URL = "http://rpc.test";
export const WSOL = "So11111111111111111111111111111111111111112";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** Deterministic valid addresses and signatures: 32 / 64 bytes, all set to `n`. */
export const addr = (n: number): string => getBase58Decoder().decode(new Uint8Array(32).fill(n));
export const sig = (n: number): string =>
  getBase58Decoder().decode(Uint8Array.from({ length: 64 }, (_, i) => (i === 0 ? n & 255 : i === 1 ? (n >> 8) & 255 : 7)));

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export interface RpcCall {
  method: string;
  params: unknown[];
}
type RpcHandler = (params: unknown[]) => unknown;
type HttpHandler = (url: string, init: RequestInit) => Response | Promise<Response> | undefined;

/**
 * Replaces global fetch. Requests to RPC_URL are JSON-RPC and dispatched by method to `rpc`; anything
 * else goes to `http` (Jupiter). A method with no handler answers with a JSON-RPC error, so a test
 * fails loudly if the driver makes a call it did not expect. `result` may also be an `RpcError`.
 */
export class RpcError {
  code: number;
  message: string;
  data?: unknown;
  constructor(code: number, message: string, data?: unknown) {
    this.code = code;
    this.message = message;
    this.data = data;
  }
}

export function mockNetwork(handlers: { rpc?: Record<string, RpcHandler>; http?: HttpHandler }) {
  const rpcCalls: RpcCall[] = [];
  const httpCalls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    if (url === RPC_URL) {
      const body = JSON.parse(String(init.body)) as { id: number; method: string; params?: unknown[] };
      const params = body.params ?? [];
      rpcCalls.push({ method: body.method, params });
      const handler = handlers.rpc?.[body.method];
      if (!handler) return json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: `unexpected RPC call ${body.method}` } });
      const result = handler(params);
      if (result instanceof RpcError) {
        return json({ jsonrpc: "2.0", id: body.id, error: { code: result.code, message: result.message, data: result.data } });
      }
      return json({ jsonrpc: "2.0", id: body.id, result });
    }
    httpCalls.push({ url, init });
    const response = await handlers.http?.(url, init);
    return response ?? json({ error: `unexpected request ${url}` }, 500);
  });
  vi.stubGlobal("fetch", fn);
  return { rpcCalls, httpCalls, calls: (method: string) => rpcCalls.filter((c) => c.method === method) };
}

export function driver(overrides: Partial<SolanaDriverOptions> = {}): SolanaDriver {
  return new SolanaDriver({ chain: "solana", rpcUrl: RPC_URL, commitment: "confirmed", jupiterMinIntervalMs: 0, ...overrides });
}

export const rpcContext = <T>(value: T) => ({ context: { slot: 1 }, value });

interface BalanceFixture {
  accountIndex: number;
  mint: string;
  owner: string;
  amount: bigint | number;
}
const tokenBalance = (b: BalanceFixture) => ({
  accountIndex: b.accountIndex,
  mint: b.mint,
  owner: b.owner,
  programId: TOKEN_PROGRAM,
  uiTokenAmount: { amount: String(b.amount), decimals: 6, uiAmount: Number(b.amount) / 1e6, uiAmountString: String(Number(b.amount) / 1e6) },
});

export interface TxFixture {
  slot: number;
  blockTime?: number | null;
  /** Signers first (fee payer = first), then the other account keys. */
  signers: string[];
  others: string[];
  pre: number[];
  post: number[];
  preTokens?: BalanceFixture[];
  postTokens?: BalanceFixture[];
  err?: unknown;
  fee?: number;
}

/** A getTransaction(jsonParsed) result with the fields the driver reads. */
export function parsedTx(f: TxFixture) {
  const keys = [...f.signers.map((pubkey) => ({ pubkey, signer: true })), ...f.others.map((pubkey) => ({ pubkey, signer: false }))];
  return {
    slot: f.slot,
    blockTime: f.blockTime === undefined ? 1_700_000_000 : f.blockTime,
    version: 0,
    meta: {
      err: f.err ?? null,
      status: f.err ? { Err: f.err } : { Ok: null },
      fee: f.fee ?? 5000,
      preBalances: f.pre,
      postBalances: f.post,
      preTokenBalances: (f.preTokens ?? []).map(tokenBalance),
      postTokenBalances: (f.postTokens ?? []).map(tokenBalance),
      innerInstructions: [],
      logMessages: [],
      rewards: [],
      loadedAddresses: { readonly: [], writable: [] },
    },
    transaction: {
      signatures: [sig(f.slot)],
      message: {
        recentBlockhash: addr(99),
        accountKeys: keys.map((k) => ({ ...k, writable: true, source: "transaction" })),
        instructions: [],
      },
    },
  };
}

export const sigInfo = (signature: string, slot: number, err: unknown = null) => ({
  signature,
  slot,
  err,
  memo: null,
  blockTime: 1_700_000_000,
  confirmationStatus: "finalized",
});

/**
 * An unsigned transaction shaped like a Jupiter swap: compute budget, then one Jupiter-program instruction with the
 * wallet as signer. `extra` instructions are appended (used to prove the swap guard rejects anything else).
 */
export async function jupiterLikeTx(wallet: string, extra: import("@solana/kit").Instruction[] = [], priceMicroLamports = 1_000n): Promise<string> {
  const kit = await import("@solana/kit");
  const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
  const u64 = (n: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, n, true); return b; };
  const cb = kit.address("ComputeBudget111111111111111111111111111111");
  const instructions: import("@solana/kit").Instruction[] = [
    { programAddress: cb, data: Uint8Array.from([2, ...u32(200_000)]) },
    { programAddress: cb, data: Uint8Array.from([3, ...u64(priceMicroLamports)]) },
    {
      programAddress: kit.address("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"),
      accounts: [{ address: kit.address(wallet), role: kit.AccountRole.WRITABLE_SIGNER }],
      data: Uint8Array.from([229, 23, 203, 151]),
    },
    ...extra,
  ];
  const message = kit.pipe(
    kit.createTransactionMessage({ version: 0 }),
    (m) => kit.setTransactionMessageFeePayer(kit.address(wallet), m),
    (m) => kit.setTransactionMessageLifetimeUsingBlockhash({ blockhash: addr(77) as import("@solana/kit").Blockhash, lastValidBlockHeight: 4242n }, m),
    (m) => kit.appendTransactionMessageInstructions(instructions, m),
  );
  return kit.getBase64EncodedWireTransaction(kit.compileTransaction(message));
}
