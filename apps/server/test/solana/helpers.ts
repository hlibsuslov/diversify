import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getAddressEncoder,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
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

const OTHER_URL = "https://archive.example/";
/** A driver with two endpoints: each answers as the network that its own setup (a mockNetwork call) made. */
export function twoEndpoints(first: () => unknown, second: () => unknown): SolanaDriver {
  const answers = [first, second].map((setup) => {
    setup();
    return globalThis.fetch;
  });
  vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) => answers[String(url).startsWith(OTHER_URL) ? 1 : 0]!(RPC_URL, init));
  return driver({ fallbackRpcUrls: [OTHER_URL] });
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
  const u32 = (n: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, true);
    return b;
  };
  const u64 = (n: bigint) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, n, true);
    return b;
  };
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

// ── direct delivery fixtures ─────────────────────────────────────────────────

export const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const JUPITER_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

const u8s = (n: bigint, bytes: number): number[] => Array.from({ length: bytes }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));

/** getAccountInfo(jsonParsed) value of a mint. */
export function parsedMint(opts: { program?: string; extensions?: { extension: string; state?: unknown }[]; decimals?: number } = {}) {
  const program = opts.program ?? TOKEN_PROGRAM;
  return {
    data: {
      parsed: {
        type: "mint",
        info: {
          decimals: opts.decimals ?? 6,
          supply: "1000000000",
          isInitialized: true,
          mintAuthority: null,
          freezeAuthority: null,
          ...(opts.extensions ? { extensions: opts.extensions } : {}),
        },
      },
      program: program === TOKEN_PROGRAM ? "spl-token" : "spl-token-2022",
      space: 82,
    },
    executable: false,
    lamports: 1_461_600,
    owner: program,
    rentEpoch: 0,
    space: 82,
  };
}

/** getAccountInfo(jsonParsed) value of a token account. */
export function parsedTokenAccount(opts: {
  program?: string;
  mint: string;
  owner: string;
  state?: string;
  amount?: bigint;
  extensions?: { extension: string; state?: unknown }[];
  isNative?: boolean;
  closeAuthority?: string;
  lamports?: number;
}) {
  const program = opts.program ?? TOKEN_PROGRAM;
  return {
    data: {
      parsed: {
        type: "account",
        info: {
          isNative: opts.isNative ?? false,
          mint: opts.mint,
          owner: opts.owner,
          state: opts.state ?? "initialized",
          tokenAmount: { amount: String(opts.amount ?? 0n), decimals: 6, uiAmount: 0, uiAmountString: "0" },
          ...(opts.closeAuthority ? { closeAuthority: opts.closeAuthority } : {}),
          ...(opts.extensions ? { extensions: opts.extensions } : {}),
        },
      },
      program: program === TOKEN_PROGRAM ? "spl-token" : "spl-token-2022",
      space: program === TOKEN_PROGRAM ? 165 : 170,
    },
    executable: false,
    lamports: opts.lamports ?? 2_039_280,
    owner: program,
    rentEpoch: 0,
    space: program === TOKEN_PROGRAM ? 165 : 170,
  };
}

/** What getMultipleAccounts / the simulation return (base64) for a token account. */
export function rawTokenAccount(opts: {
  program?: string;
  mint: string;
  owner: string;
  amount?: bigint;
  state?: number;
  delegate?: string;
  lamports?: number;
}) {
  const data = new Uint8Array(165);
  data.set(getAddressEncoder().encode(address(opts.mint)), 0);
  data.set(getAddressEncoder().encode(address(opts.owner)), 32);
  data.set(u8s(opts.amount ?? 0n, 8), 64);
  if (opts.delegate) {
    data.set([1, 0, 0, 0], 72);
    data.set(getAddressEncoder().encode(address(opts.delegate)), 76);
  }
  data[108] = opts.state ?? 1;
  return {
    lamports: opts.lamports ?? 2_039_280,
    owner: opts.program ?? TOKEN_PROGRAM,
    data: [Buffer.from(data).toString("base64"), "base64"] as [string, string],
    executable: false,
    rentEpoch: 0,
    space: 165,
  };
}

export const rawSystemAccount = (lamports: number) => ({
  lamports,
  owner: SYSTEM_PROGRAM,
  data: ["", "base64"] as [string, string],
  executable: false,
  rentEpoch: 0,
  space: 0,
});

/** getAccountInfo(jsonParsed) of an address that holds lamports only (someone pre-funded the associated-account address). */
export const prefundedSystemAccount = (lamports = 890_880) => ({
  data: ["", "base64"],
  executable: false,
  lamports,
  owner: SYSTEM_PROGRAM,
  rentEpoch: 0,
  space: 0,
});

const DISCRIMINATORS = {
  route: [229, 23, 203, 151, 122, 227, 173, 42],
  shared: [193, 32, 155, 51, 65, 214, 156, 129],
  sharedExactOut: [176, 209, 105, 168, 154, 125, 69, 62],
  routeWithTokenLedger: [150, 86, 71, 116, 167, 93, 14, 104],
  unknown: [1, 2, 3, 4, 5, 6, 7, 8],
} as const;

export interface RouteTxOptions {
  wallet: string;
  form?: keyof typeof DISCRIMINATORS;
  authority?: string;
  source: string;
  /** The recipient's token account (`destinationTokenAccount`). */
  destination: string;
  /** `route` only: the user's own destination account (default: the recipient's). Live responses put the wallet's own account for the output mint here. */
  userDestination?: string;
  sourceMint?: string;
  destinationMint: string;
  /** Absent (the program id) by default. */
  platformFee?: string;
  inAmount: bigint;
  quotedOut: bigint;
  slippageBps?: number;
  platformFeeBps?: number;
  priceMicroLamports?: bigint;
  computeUnits?: number;
  before?: Instruction[];
  after?: Instruction[];
  /** An account that has to sign too (a second signer). */
  extraSigner?: string;
  /** Emit the route instruction twice. */
  twice?: boolean;
  /** Addresses moved into an address lookup table. */
  lookup?: string[];
  /** Bytes appended after the arguments (the program would ignore them). */
  trailing?: number[];
  /** The Borsh bytes of the route plan (u32 step count, then the steps); default: one Saber step, 100%, input 0 to output 1. */
  routePlan?: number[];
}

/** A transaction shaped like what Jupiter's /swap returns for the Metis `route` / `sharedAccountsRoute` instructions. */
export async function jupiterRouteTx(o: RouteTxOptions): Promise<string> {
  const form = o.form ?? "route";
  const shared = form === "shared" || form === "sharedExactOut";
  const jup = address(JUPITER_PROGRAM);
  const absent = JUPITER_PROGRAM;
  const authority = o.authority ?? o.wallet;
  // The program id stands in for an absent optional account, and a program can never be writable.
  const role = (a: string, writable: boolean) => ({
    address: address(a),
    role: writable && a !== JUPITER_PROGRAM ? AccountRole.WRITABLE : AccountRole.READONLY,
  });
  const authorityMeta = { address: address(authority), role: authority === o.wallet ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY };
  const accounts = shared
    ? [
        role(TOKEN_PROGRAM, false),
        role(addr(73), false),
        authorityMeta,
        role(o.source, true),
        role(addr(74), true),
        role(o.destination, true),
        role(o.destination, true),
        role(o.sourceMint ?? addr(1), false),
        role(o.destinationMint, false),
        role(o.platformFee ?? absent, false),
        role(absent, false),
        role(addr(76), false),
        role(JUPITER_PROGRAM, false),
      ]
    : [
        role(TOKEN_PROGRAM, false),
        authorityMeta,
        role(o.source, true),
        role(o.userDestination ?? o.destination, true),
        role(o.destination, true),
        role(o.destinationMint, false),
        role(o.platformFee ?? absent, true),
        role(addr(76), false),
        role(JUPITER_PROGRAM, false),
      ];
  const routePlan = o.routePlan ?? [1, 0, 0, 0, 0, 100, 0, 1]; // one step: Swap::Saber, 100%, input 0 -> output 1
  const data = Uint8Array.from([
    ...DISCRIMINATORS[form],
    ...(shared ? [0] : []),
    ...routePlan,
    ...u8s(o.inAmount, 8),
    ...u8s(o.quotedOut, 8),
    ...u8s(BigInt(o.slippageBps ?? 100), 2),
    o.platformFeeBps ?? 0,
    ...(o.trailing ?? []),
  ]);
  const route: Instruction = { programAddress: jup, accounts: [...accounts, role(addr(71), true), role(addr(72), false)], data };

  const cb = address("ComputeBudget111111111111111111111111111111");
  const instructions: Instruction[] = [
    { programAddress: cb, data: Uint8Array.from([2, ...u8s(BigInt(o.computeUnits ?? 200_000), 4)]) },
    { programAddress: cb, data: Uint8Array.from([3, ...u8s(o.priceMicroLamports ?? 1_000n, 8)]) },
    ...(o.before ?? []),
    route,
    ...(o.twice ? [route] : []),
    ...(o.extraSigner
      ? [
          {
            programAddress: address(MEMO_PROGRAM),
            accounts: [{ address: address(o.extraSigner), role: AccountRole.READONLY_SIGNER }],
            data: new Uint8Array(),
          } as Instruction,
        ]
      : []),
    ...(o.after ?? []),
  ];
  let message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(o.wallet), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: addr(77) as Blockhash, lastValidBlockHeight: 4242n }, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  if (o.lookup)
    message = compressTransactionMessageUsingAddressLookupTables(message, { [address(addr(90))]: o.lookup.map((a) => address(a)) }) as typeof message;
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

/** The instructions Jupiter adds around a swap whose input is native SOL: open the wallet's wSOL account, fund and sync it, close it afterwards. */
export function wsolWrap(wallet: string, wsolAta: string, lamports: bigint): { before: Instruction[]; after: Instruction[] } {
  const w = (a: string, writable = true, signer = false) => ({
    address: address(a),
    role: signer ? AccountRole.WRITABLE_SIGNER : writable ? AccountRole.WRITABLE : AccountRole.READONLY,
  });
  return {
    before: [
      {
        programAddress: address(ATA_PROGRAM),
        accounts: [w(wallet, true, true), w(wsolAta), w(wallet, false), w(WSOL, false), w(SYSTEM_PROGRAM, false), w(TOKEN_PROGRAM, false)],
        data: Uint8Array.from([1]),
      },
      { programAddress: address(SYSTEM_PROGRAM), accounts: [w(wallet, true, true), w(wsolAta)], data: Uint8Array.from([2, 0, 0, 0, ...u8s(lamports, 8)]) },
      { programAddress: address(TOKEN_PROGRAM), accounts: [w(wsolAta)], data: Uint8Array.from([17]) },
    ],
    after: [{ programAddress: address(TOKEN_PROGRAM), accounts: [w(wsolAta), w(wallet, true, true), w(wallet, true, true)], data: Uint8Array.from([9]) }],
  };
}

/** A simulateTransaction result with the fields the direct-delivery proof reads. */
export function simulation(over: Record<string, unknown> = {}) {
  return rpcContext({
    err: null,
    logs: ["Program log: ok"],
    accounts: null,
    unitsConsumed: 1234,
    fee: 5200,
    preBalances: [],
    postBalances: [],
    preTokenBalances: [],
    postTokenBalances: [],
    ...over,
  });
}

/** A token balance entry as simulateTransaction and getTransaction report it. */
export const tokenEntry = (accountIndex: number, mint: string, owner: string, amount: bigint | number) => ({
  accountIndex,
  mint,
  owner,
  programId: TOKEN_PROGRAM,
  uiTokenAmount: { amount: String(amount), decimals: 6, uiAmount: Number(amount) / 1e6, uiAmountString: String(Number(amount) / 1e6) },
});

/** An idempotent associated-token-account creation, as Jupiter puts in front of a swap for the wallet's own accounts. */
export function createAtaIdempotent(payer: string, ata: string, owner: string, mint: string, tokenProgram = TOKEN_PROGRAM): Instruction {
  const w = (a: string, role: AccountRole) => ({ address: address(a), role });
  return {
    programAddress: address(ATA_PROGRAM),
    accounts: [
      w(payer, AccountRole.WRITABLE_SIGNER),
      w(ata, AccountRole.WRITABLE),
      w(owner, AccountRole.READONLY),
      w(mint, AccountRole.READONLY),
      w(SYSTEM_PROGRAM, AccountRole.READONLY),
      w(tokenProgram, AccountRole.READONLY),
    ],
    data: Uint8Array.from([1]),
  };
}
