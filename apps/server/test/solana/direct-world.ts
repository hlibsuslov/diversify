import { ed25519 } from "@noble/curves/ed25519.js";
import { address, getBase64Encoder, getTransactionDecoder } from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import { expect, vi } from "vitest";
import { generateSolanaKey } from "../../src/chains/solana/keys.ts";
import type { SolanaDriver } from "../../src/chains/solana/driver.ts";
import type { PreparedTx, SwapQuote } from "../../src/chains/types.ts";
import {
  addr,
  createAtaIdempotent,
  driver,
  JUP,
  json,
  TOKEN_PROGRAM,
  jupiterRouteTx,
  mockNetwork,
  parsedMint,
  parsedTokenAccount,
  rawSystemAccount,
  rawTokenAccount,
  RpcError,
  rpcContext,
  simulation,
  tokenEntry,
  USDC,
  WSOL,
  wsolWrap,
  type RouteTxOptions,
} from "./helpers.ts";

/**
 * A fake chain for the direct-delivery flow: one wallet A pays 10 USDC, the recipient B receives JUP. It answers the RPC
 * and Jupiter calls the driver makes from per-test state, and `deliver` walks a PreparedTx list the way the engine's
 * executor does (simulate, check minOut, sign, broadcast) so tests can assert nothing was signed or sent on a refusal.
 */
export const KEY = generateSolanaKey();
export const A = KEY.address;
export const B = addr(8);
export const ATTACKER = addr(66);
export const AMOUNT_IN = 10_000_000n;
export const MIN_OUT = 3_027_005n;
export const QUOTED_OUT = 3_057_580n;
export const FEE = 5_200; // 5000 base + ceil(1000 micro-lamports x 200k CU)
export const WALLET_LAMPORTS = 1_000_000_000;
export const RECEIVED = 3_100_000;
export const OUT_BEFORE = 1_000;

/** Fixture rent: the default rent formula, (128 + size) x 3480 x 2 lamports. The code never uses it; the fake RPC answers with it. */
export const exampleRent = (size: number): number => (128 + size) * 3480 * 2;

export const pda = async (owner: string, mint: string, program = TOKEN_PROGRAM): Promise<string> =>
  (await findAssociatedTokenPda({ owner: address(owner), mint: address(mint), tokenProgram: address(program) }))[0];

export function makeQuote(over: Partial<SwapQuote> = {}, payload: Record<string, unknown> = {}): SwapQuote {
  const assetIn = over.assetIn ?? USDC;
  const assetOut = over.assetOut ?? JUP;
  return {
    dex: "jupiter",
    assetIn,
    assetOut,
    amountIn: AMOUNT_IN,
    expectedOut: QUOTED_OUT,
    minOut: MIN_OUT,
    priceImpactBps: 1,
    route: "USDC → JUP via Raydium",
    liquidityUsd: null,
    gasEstimate: null,
    payload: {
      inputMint: assetIn === "native" ? WSOL : assetIn,
      inAmount: AMOUNT_IN.toString(),
      outputMint: assetOut === "native" ? WSOL : assetOut,
      outAmount: QUOTED_OUT.toString(),
      otherAmountThreshold: MIN_OUT.toString(),
      swapMode: "ExactIn",
      slippageBps: 100,
      platformFee: null,
      priceImpactPct: "0.0001",
      routePlan: [{ swapInfo: { label: "Raydium" }, percent: 100 }],
      ...payload,
    },
    quotedAt: Date.now(),
    ...over,
  };
}

export interface World {
  /** getAccountInfo(jsonParsed) values by address. */
  parsed: Map<string, unknown>;
  /** getMultipleAccounts (base64) values by address. */
  raw: Map<string, unknown>;
  /** What /swap answers with (the transaction Jupiter would build). */
  swapTransaction: () => Promise<string>;
  /** Set to make /swap report that Jupiter's own simulation of the transaction failed. */
  jupiterSimulationError: unknown;
  /** What simulateTransaction answers with. */
  simulate: (params: unknown[]) => unknown;
  /** Make a method fail like an unreachable RPC. */
  failing: Set<string>;
  inAta: string;
  /** The recipient's associated token account for the output mint. */
  outAta: string;
  /** The wallet's own associated token account for the output mint (Jupiter routes the output through it). */
  ownOutAta: string;
  outProgram: string;
  solInput: boolean;
  net: ReturnType<typeof mockNetwork>;
  /** Raw transactions the fake RPC accepted for sending. */
  sent: string[];
  /** The /swap request bodies seen. */
  swapBodies: () => Record<string, unknown>[];
}

export interface WorldOptions {
  /** Input is native SOL: the wallet's wSOL account is created and closed inside the swap. */
  solInput?: boolean;
  route?: Partial<RouteTxOptions>;
  outMint?: unknown;
  /** The recipient's account as getAccountInfo(jsonParsed) shows it (null = does not exist). */
  recipientAccount?: unknown;
  /** Token program of the output mint (default SPL Token); the recipient's canonical account is derived under it. */
  outProgram?: string;
}

export async function world(options: WorldOptions = {}): Promise<World> {
  const inMint = options.solInput ? WSOL : USDC;
  const inAta = await pda(A, inMint);
  const outProgram = options.outProgram ?? TOKEN_PROGRAM;
  const outAta = await pda(B, JUP, outProgram);
  const ownOutAta = await pda(A, JUP, outProgram);
  const parsed = new Map<string, unknown>([
    [JUP, options.outMint ?? parsedMint()],
    [USDC, parsedMint()],
    [
      outAta,
      options.recipientAccount === undefined
        ? parsedTokenAccount({ program: outProgram, mint: JUP, owner: B, amount: BigInt(OUT_BEFORE) })
        : options.recipientAccount,
    ],
  ]);
  const raw = new Map<string, unknown>([
    [A, rawSystemAccount(WALLET_LAMPORTS)],
    [outAta, rawTokenAccount({ program: outProgram, mint: JUP, owner: B, amount: BigInt(OUT_BEFORE) })],
    ...(options.solInput ? [] : ([[inAta, rawTokenAccount({ mint: USDC, owner: A, amount: 50_000_000n })]] as [string, unknown][])),
  ]);
  const w: World = {
    parsed,
    raw,
    inAta,
    outAta,
    ownOutAta,
    outProgram,
    solInput: options.solInput === true,
    failing: new Set(),
    jupiterSimulationError: null,
    swapTransaction: () => routeTx(w, options.route),
    simulate: () => okSimulation(w, options.solInput === true),
    net: undefined as never,
    sent: [],
    swapBodies: () => w.net.httpCalls.filter((c) => c.url.endsWith("/swap")).map((c) => JSON.parse(String(c.init.body)) as Record<string, unknown>),
  };
  const guard = (method: string, fn: (params: unknown[]) => unknown) => (params: unknown[]) =>
    w.failing.has(method) ? new RpcError(-32000, `${method} is unavailable`) : fn(params);
  w.net = mockNetwork({
    rpc: {
      getAccountInfo: guard("getAccountInfo", ([a]) => rpcContext(parsed.get(a as string) ?? null)),
      getMultipleAccounts: guard("getMultipleAccounts", ([list]) => rpcContext((list as string[]).map((a) => raw.get(a) ?? null))),
      getMinimumBalanceForRentExemption: guard("getMinimumBalanceForRentExemption", ([size]) => exampleRent(Number(size))),
      getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 5000 }),
      simulateTransaction: guard("simulateTransaction", (params) => w.simulate(params)),
      getFeeForMessage: () => rpcContext(FEE),
      sendTransaction: (params) => {
        w.sent.push(String(params[0]));
        return "signature";
      },
    },
    http: async (url) =>
      url.endsWith("/swap")
        ? json({ swapTransaction: await w.swapTransaction(), lastValidBlockHeight: 479_999_000, simulationError: w.jupiterSimulationError })
        : json({ error: `unexpected request ${url}` }, 500),
  });
  return w;
}

/**
 * The transaction Jupiter builds for a direct swap, in the shape recorded from api.jup.ag/swap/v1: the wallet's own output
 * account is opened (idempotently) and routed through, the recipient's account is the destination, a SOL input is wrapped and
 * closed around the route, and the mints and the token program sit behind a lookup table.
 */
export function routeTx(w: Pick<World, "inAta" | "outAta" | "ownOutAta" | "outProgram" | "solInput">, over: Partial<RouteTxOptions> = {}): Promise<string> {
  const wrap = w.solInput ? wsolWrap(A, w.inAta, AMOUNT_IN) : { before: [], after: [] };
  return jupiterRouteTx({
    wallet: A,
    source: w.inAta,
    destination: w.outAta,
    userDestination: w.ownOutAta,
    sourceMint: w.solInput ? WSOL : USDC,
    destinationMint: JUP,
    inAmount: AMOUNT_IN,
    quotedOut: QUOTED_OUT,
    form: w.outProgram !== TOKEN_PROGRAM ? "shared" : "route",
    lookup: [JUP, w.solInput ? WSOL : USDC, addr(71), addr(72)],
    ...wrap,
    before: [...wrap.before, createAtaIdempotent(A, w.ownOutAta, A, JUP, w.outProgram)],
    ...over,
  });
}

/** What opening the wallet's own output account costs it: a rent deposit on an account it owns (165 bytes). */
export const OWN_ACCOUNT_RENT = exampleRent(165);

/** The simulation of a swap that behaves: 10 USDC out of the wallet, 3.1 JUP into the recipient, only the fee paid. */
export function okSimulation(w: Pick<World, "inAta" | "outAta" | "outProgram">, solInput: boolean, over: Record<string, unknown> = {}) {
  return simulation({
    accounts: [
      solInput ? null : rawTokenAccount({ mint: USDC, owner: A, amount: 40_000_000n }),
      rawSystemAccount(WALLET_LAMPORTS - FEE - OWN_ACCOUNT_RENT - (solInput ? Number(AMOUNT_IN) : 0)),
      rawTokenAccount({ program: w.outProgram, mint: JUP, owner: B, amount: BigInt(OUT_BEFORE + RECEIVED) }),
      // Opened by the swap, and empty again once the output has been handed on.
      rawTokenAccount({ program: w.outProgram, mint: JUP, owner: A, amount: 0n, lamports: OWN_ACCOUNT_RENT }),
    ],
    preBalances: [WALLET_LAMPORTS, 2_039_280],
    postBalances: [WALLET_LAMPORTS - FEE, 2_039_280],
    preTokenBalances: [...(solInput ? [] : [tokenEntry(1, USDC, A, 50_000_000)]), tokenEntry(2, JUP, B, OUT_BEFORE)],
    postTokenBalances: [...(solInput ? [] : [tokenEntry(1, USDC, A, 40_000_000)]), tokenEntry(2, JUP, B, OUT_BEFORE + RECEIVED), tokenEntry(3, JUP, A, 0)],
    ...over,
  });
}

/** What the engine does with a list of prepared transactions: simulate, honour minOut, sign, broadcast. Stops at the first refusal. */
export async function deliver(d: SolanaDriver, txs: PreparedTx[], minOut = MIN_OUT): Promise<void> {
  for (const tx of txs) {
    const sim = await d.simulate(tx, A);
    if (!sim.ok) throw new Error(`Simulation failed (${tx.label}): ${sim.error}`);
    if (tx.label === "swap" && sim.amountOut !== null && sim.amountOut < minOut)
      throw new Error(`Simulation returned ${sim.amountOut} below the minimum ${minOut}; not signing`);
    await d.broadcast(await d.sign(tx, KEY.secret));
  }
}

/** A driver whose sign and broadcast are watched. */
export function watchedDriver(overrides: Parameters<typeof driver>[0] = {}) {
  const d = driver(overrides);
  return { d, sign: vi.spyOn(d, "sign"), broadcast: vi.spyOn(d, "broadcast") };
}

export function expectNothingSigned(w: World, spies: { sign: { mock: { calls: unknown[] } }; broadcast: { mock: { calls: unknown[] } } }): void {
  expect(spies.sign.mock.calls).toHaveLength(0);
  expect(spies.broadcast.mock.calls).toHaveLength(0);
  expect(w.net.calls("sendTransaction")).toHaveLength(0);
}

export function verifySignature(raw: string, signer: string): boolean {
  const wire = getTransactionDecoder().decode(getBase64Encoder().encode(raw));
  const signature = wire.signatures[signer as keyof typeof wire.signatures]!;
  return ed25519.verify(signature, Uint8Array.from(wire.messageBytes), ed25519.getPublicKey(KEY.secret.slice(0, 32)));
}

export function messageBytesOf(base64: string): Uint8Array {
  return Uint8Array.from(getTransactionDecoder().decode(getBase64Encoder().encode(base64)).messageBytes);
}
