import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBase58Decoder, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { vi } from "vitest";
import { NATIVE, type StepTiming, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../../src/api/http.ts";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { BOOK_KEY } from "../../src/engine/address-book.ts";
import { StepClock } from "../../src/engine/step-timing.ts";
import { pda } from "./direct-world.ts";
import {
  addr,
  json,
  jupiterLikeTx,
  mockNetwork,
  parsedMint,
  parsedTokenAccount,
  RPC_URL,
  rpcContext,
  RpcError,
  simulation,
  tokenEntry,
  TOKEN_PROGRAM,
  USDC,
  WSOL,
} from "./helpers.ts";

/**
 * The whole engine (scheduler, executor, the real Solana driver) on a simulated clock, against a fake Jupiter and a fake chain: how many
 * requests a batch makes, and how long it takes, at each of Jupiter's paces. Tokens are worth $1 with 6 decimals, a SOL $150.
 */

/** Answer times and how long a transaction takes to be confirmed: the medians seen in production (docs/design/buy-speed.md). */
const JUPITER_MS = 250;
const RPC_MS = 60;
const landsAfterMs = (n: number) => 2_600 + ((n * 370) % 1_600);
const LAMPORTS = 1_000_000_000;
export const COLD = addr(8);
export const tokenOf = (i: number) => addr(100 + i);

export interface SpeedOptions {
  keyed: boolean;
  buys: number;
  forward?: boolean;
  /** What the order venue answers, per request; default: it can't fill. */
  order?: (query: URLSearchParams) => { status: number; body: unknown };
  /** Output per unit of input on the pinned route (1 = the fair price). */
  metisRate?: number;
  /** Hours since the tokens' last analysis. */
  analysedHoursAgo?: number;
  /** Jupiter names its limits and holds to them, as it does (2026-12-22): per 10 s 100 quotes, 20 orders and 5 of everything else. */
  limits?: boolean;
  /** With `limits`: a free key's in place of the keyless ones: 60 requests in any 60 s, all of them together (developers.jup.ag, read 2026-12-22). */
  freeKey?: boolean;
  /** Buys of the batch run in parallel, and forwards share transactions (ADR 0015). Default: neither. */
  together?: boolean;
  /** How long the chain takes to confirm the n-th transaction, in ms. */
  landsAfterMs?: (n: number) => number;
  /** How long one Jupiter request takes, in ms. */
  jupiterMs?: number;
  /** The first token is SOL, held in the basket as wrapped SOL: its swap pays the wallet's lamports, as Jupiter's does (wrapAndUnwrapSol). */
  sol?: boolean;
  /** Money of an earlier batch too small for a buy, kept for a token: the scheduler looks at it every 5 s. */
  kept?: boolean;
  /** Token accounts of the wallet, with the deposit scan running beside the batch, and what the node takes a second before it answers 429. */
  scan?: { accounts: number; nodePerSecond: number };
  /** With `together`: whether forwards share transactions. Default: they do. */
  sweep?: boolean;
  /**
   * Production's endpoints of 2026-12-23 in place of the one node, each with its limits (see NODES), and three deposit wallets scanned
   * beside the batch, the buying one with `accounts` token accounts.
   */
  nodes?: { accounts: number; publicPerSecond?: number; ownPerSecond?: number; seed?: number };
}
/**
 * What each endpoint takes before it answers 429, measured on 2026-12-23: Helius free takes 10 requests and 1 send a second
 * (helius.dev/docs/billing/rate-limits); api.mainnet-beta names its limits per method and 10 s in x-ratelimit-method-limit and answers a
 * refusal with Retry-After: 10; publicnode refuses getTokenAccountsByOwner with 403 after 3 s. Its own limit is not published: 20 a second here.
 */
const NODES = {
  own: "https://own.example/",
  publicnode: "https://solana.publicnode.com/",
  beta: "https://api.mainnet-beta.solana.com/",
};
const BETA_PER_10S: Record<string, number> = {
  getSignatureStatuses: 10,
  getSignaturesForAddress: 10,
  getTokenAccountsByOwner: 10,
  getTransaction: 10,
  getRecentPrioritizationFees: 20,
  getBlockHeight: 50,
  getAccountInfo: 50,
  getMultipleAccounts: 50,
};

export interface SpeedResult {
  /** With `nodes`: requests each endpoint answered and refused, by "endpoint method". */
  byNode: Record<string, { ok: number; refused: number }>;
  /** The longest a signed transaction waited for its first send, s. */
  longestUnsent: number;
  /** From the deposit's credit to the last buy confirmed, s. */
  boughtSeconds: number;
  /** Jupiter requests by kind ("quote", "swap", "order", "search"), of the whole batch. */
  jupiter: Record<string, number>;
  jupiterTotal: number;
  /** With `limits`: requests Jupiter refused (429). */
  jupiterRefused: number;
  rpcTotal: number;
  /** From the deposit's credit to the last confirmation, s. */
  seconds: number;
  buyTimes: StepTiming[];
  forwardTimes: StepTiming[];
  confirmed: number;
  /** Most RPC requests in any 10 seconds, all methods and one method. */
  rpcPeak: { all: number; method: number };
  /** With `scan`: requests the node refused (429), scans that went through, and the longest time without one, s. */
  limited: number;
  scans: number;
  longestWithoutScan: number;
  sent: string[];
  app: App;
}

export async function runBatch(o: SpeedOptions): Promise<SpeedResult> {
  const tokenAt = (i: number) => (o.sol && i === 0 ? WSOL : tokenOf(i));
  const dir = mkdtempSync(join(tmpdir(), "diversify-speed-"));
  const turn = setImmediate;
  const realTurns = async (n: number) => {
    for (let i = 0; i < n; i++) await new Promise<void>((r) => turn(r));
  };
  // WebCrypto (addresses, keys, signatures) answers outside the simulated clock: time stands still while a call of it is out.
  let outside = 0;
  const subtle = crypto.subtle as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const name of ["digest", "sign", "verify", "importKey", "exportKey", "generateKey"]) {
    const real = subtle[name]!.bind(crypto.subtle); // every name above is a method of SubtleCrypto
    vi.spyOn(subtle, name).mockImplementation(async (...args) => {
      outside++;
      try {
        return await real(...args);
      } finally {
        outside--;
      }
    });
  }

  const app = await createApp(
    loadConfig({
      DIVERSIFY_DATA_DIR: dir,
      DIVERSIFY_CHAINS: "solana",
      DIVERSIFY_AUTH: "none",
      DIVERSIFY_ALLOW_LIVE: "true",
      DIVERSIFY_RPC_SOLANA: o.nodes ? Object.values(NODES).join(",") : RPC_URL,
      DIVERSIFY_LOG_LEVEL: process.env.SPEED_LOG ?? "error",
      DIVERSIFY_PARALLEL_LEGS: String(o.together === true),
      DIVERSIFY_SWEEP: String(o.together === true && o.sweep !== false),
      ...(o.keyed ? { DIVERSIFY_JUPITER_API_KEY: "test-key" } : {}),
    }),
  );
  const server = await buildServer(app);
  const post = async <T>(url: string, payload: object): Promise<T> => {
    const res = await server.inject({ method: "POST", url, payload });
    if (res.statusCode >= 300) throw new Error(`${url}: ${res.body}`);
    return res.json() as T;
  };

  const balances = new Map<string, bigint>([[USDC, 1_000_000_000n]]);
  let wallet = "";
  let landings = 0;
  /** The swaps built for the wallet, by message. */
  const built = new Map<string, { out: string; amountIn: bigint; amountOut: bigint }>();
  /** What sent transactions do to the wallet's balances once they land. */
  let landing: { at: number; apply: () => void }[] = [];
  const settle = () => {
    const now = Date.now();
    for (const l of landing.filter((x) => x.at <= now)) l.apply();
    landing = landing.filter((x) => x.at > now);
  };
  const chain = new Map<string, { at: number; tx: unknown }>();
  const rate = o.metisRate ?? 1;
  const jupiter: Record<string, number> = {};
  let jupiterRefused = 0;
  const slid: number[] = [];
  const windows = new Map<string, { until: number; used: number }>();
  /** Counts one request against its window; the headers its answer carries, and whether it is refused. */
  const limitOf = (kind: string) => {
    if (!o.limits) return { headers: {}, refused: false };
    if (o.freeKey) {
      const now = Date.now();
      while (slid[0] !== undefined && slid[0] <= now - 60_000) slid.shift();
      const refused = slid.length >= 60;
      if (refused) jupiterRefused++;
      else slid.push(now);
      const reset = Math.ceil((slid[0]! + 60_000) / 1000); // just pushed, or full
      return {
        headers: { "x-ratelimit-current": String(slid.length), "x-ratelimit-remaining": String(60 - slid.length), "x-ratelimit-reset": String(reset) },
        refused,
      };
    }
    const group = kind === "quote" || kind === "order" ? kind : "other";
    const max = { quote: 100, order: 20, other: 5 }[group];
    const now = Date.now();
    let w = windows.get(group);
    if (!w || w.until <= now) {
      w = { until: Math.floor(now / 1000) * 1000 + 10_000, used: 0 };
      windows.set(group, w);
    }
    const refused = w.used >= max;
    if (refused) jupiterRefused++;
    else w.used++;
    const headers = { "x-ratelimit-current": w.used, "x-ratelimit-remaining": max - w.used, "x-ratelimit-reset": w.until / 1000 };
    return { headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v)])), refused };
  };
  let limited = 0;
  const scannedAt: number[] = [];
  const rpcAt: { at: number; method: string }[] = [];
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  const quoteOf = (q: URLSearchParams) => {
    const [inMint, outMint, amount] = [q.get("inputMint")!, q.get("outputMint")!, BigInt(q.get("amount")!)];
    const usd = (Number(amount) / (inMint === WSOL ? 1e9 : 1e6)) * (inMint === WSOL ? 150 : 1);
    const out = BigInt(Math.floor((outMint === WSOL ? (usd / 150) * 1e9 : usd * 1e6) * rate));
    return {
      inputMint: inMint,
      inAmount: amount.toString(),
      outputMint: outMint,
      outAmount: out.toString(),
      otherAmountThreshold: ((out * 99n) / 100n + 1n).toString(),
      swapMode: "ExactIn",
      slippageBps: 100,
      priceImpactPct: "0.0005",
      routePlan: [{ swapInfo: { ammKey: addr(20), label: "Raydium", inputMint: inMint, outputMint: outMint }, percent: 100 }],
    };
  };
  /** What a transaction moves: a swap built here, or the token transfers it holds (TransferChecked: source, mint, destination, authority). */
  const moves = (raw: string): { spend: string; spent: bigint; gain: string; gained: bigint; owner: string; swap: boolean }[] => {
    const swap = built.get(messageOf(raw));
    if (swap) return [{ spend: USDC, spent: swap.amountIn, gain: swap.out, gained: swap.amountOut, owner: wallet, swap: true }];
    const msg = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(getBase64Encoder().encode(raw)).messageBytes);
    if (!("instructions" in msg)) throw new Error("unknown message version");
    return msg.instructions
      .filter((i) => String(msg.staticAccounts[i.programAddressIndex]) === TOKEN_PROGRAM && i.data?.[0] === 12)
      .map((i) => {
        const mint = String(msg.staticAccounts[i.accountIndices![1]!]);
        const amount = Buffer.from(i.data!).readBigUInt64LE(1);
        return { spend: mint, spent: amount, gain: mint, gained: amount, owner: COLD, swap: false };
      });
  };
  const lamportsOf = (m: { gain: string; gained: bigint }) => (m.gain === WSOL ? Number(m.gained) : 0);
  const messageOf = (raw: string) => Buffer.from(getTransactionDecoder().decode(getBase64Encoder().encode(raw)).messageBytes).toString("base64");
  const rpc = {
    getBalance: () => rpcContext(LAMPORTS),
    getTokenAccountsByOwner: ([owner, filter]: unknown[]) => {
      const { mint, programId } = filter as { mint?: string; programId?: string };
      if (programId) {
        const own =
          programId === TOKEN_PROGRAM
            ? Array.from({ length: o.scan?.accounts ?? (owner === wallet ? (o.nodes?.accounts ?? 0) : 0) }, (_, i) => addr(150 + i))
            : [];
        return rpcContext(
          own.map((pubkey) => ({ pubkey, account: { data: ["", "base64"], executable: false, lamports: 1, owner: programId, rentEpoch: 0, space: 0 } })),
        );
      }
      if (!mint) return rpcContext([]);
      return rpcContext([{ pubkey: addr(30), account: parsedTokenAccount({ mint, owner: wallet, amount: balances.get(mint) ?? 0n }) }]);
    },
    getAccountInfo: ([key]: unknown[]) => rpcContext(key === USDC || key === WSOL || mints.has(key as string) ? parsedMint() : null),
    // Only a sweep reads several accounts: the wallet's own and the recipient's of each token in turn.
    getMultipleAccounts: ([list]: unknown[]) =>
      rpcContext((list as string[]).map((_, i) => (i % 2 === 0 ? parsedTokenAccount({ mint: USDC, owner: wallet, amount: 10n ** 15n }) : null))),
    getMinimumBalanceForRentExemption: () => 2_039_280,
    getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 5_000 }),
    getBlockHeight: () => 4_000,
    getFeeForMessage: () => rpcContext(5_000),
    sendTransaction: () => "sent",
    getSignatureStatuses: ([list]: unknown[]) =>
      rpcContext(
        (list as string[]).map((s) =>
          (chain.get(s)?.at ?? Infinity) <= Date.now() ? { slot: 10, confirmations: 1, err: null, confirmationStatus: "confirmed" } : null,
        ),
      ),
    getSignaturesForAddress: () => [],
    getSlot: () => 10 + Math.floor(Date.now() / 400),
    getTransaction: ([s]: unknown[]) => chain.get(s as string)?.tx ?? null,
  };
  const mints = new Set(Array.from({ length: o.buys }, (_, i) => tokenAt(i)));
  const sent: string[] = [];
  /** When a node first took each transaction. */
  const takenAt = new Map<string, number>();

  const net = mockNetwork({
    rpc: {
      ...rpc,
      simulateTransaction: () => new RpcError(-32000, "answered below"),
    },
    http: () => json({ error: "not faked" }, 500),
  });
  const base = globalThis.fetch;
  const byNode: SpeedResult["byNode"] = {};
  const nodeAt: { node: string; method: string; at: number }[] = [];
  /** An endpoint's answer when it refuses the request; null when it takes it. */
  const refusalOf = (node: string, method: string, id: number): Response | null => {
    const now = Date.now();
    const within = (ms: number, m?: string) => nodeAt.filter((r) => r.node === node && r.at > now - ms && (m === undefined || r.method === m)).length;
    const key = `${node} ${method}`;
    const said = byNode[key] ?? { ok: 0, refused: 0 };
    byNode[key] = said;
    const body = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
    let refusal: Response | null = null;
    if (node === "own" && (within(1_000) >= (o.nodes?.ownPerSecond ?? 10) || (method === "sendTransaction" && within(1_000, method) >= 1)))
      refusal = json(body(-32429, "rate limited"), 429);
    if (node === "publicnode" && method === "getTokenAccountsByOwner") refusal = json(body(-32602, "Request blocked"), 403);
    else if (node === "publicnode" && within(1_000) >= (o.nodes?.publicPerSecond ?? 20)) refusal = json(body(-32005, "Rate limit exceeded"), 429);
    if (node === "beta" && within(10_000, method) >= (BETA_PER_10S[method] ?? 100)) {
      refusal = json(body(429, "Too many requests for a specific RPC call"), 429);
      refusal.headers.set("retry-after", "10");
      refusal.headers.set("x-ratelimit-method-remaining", "0");
    }
    nodeAt.push({ node, method, at: now });
    said[refusal ? "refused" : "ok"]++;
    return refusal;
  };
  vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const node = o.nodes && Object.entries(NODES).find(([, u]) => u === url.href)?.[0];
    if (node || String(input) === RPC_URL || url.href === `${RPC_URL}/`) {
      const body = JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] };
      rpcAt.push({ at: Date.now(), method: body.method });
      // Answer times over the internet differ from request to request, so requests sent evenly arrive in bunches.
      await wait(node ? RPC_MS + (((rpcAt.length + (o.nodes?.seed ?? 0)) * 7_919) % 90) : RPC_MS);
      const refusal = node ? refusalOf(node, body.method, body.id) : null;
      if (refusal) {
        if (refusal.status === 403) await wait(3_000);
        return refusal;
      }
      if (o.scan && rpcAt.filter((r) => r.at > Date.now() - RPC_MS - 1_000).length > o.scan.nodePerSecond) {
        limited++;
        return json({ jsonrpc: "2.0", id: body.id, error: { code: -32005, message: "Too many requests" } }, 429);
      }
      if (body.method === "simulateTransaction") {
        settle();
        const [m] = moves(String(body.params[0]));
        const held = balances.get(m?.spend ?? "") ?? 0n;
        const result = m?.swap
          ? simulation({
              preBalances: [LAMPORTS],
              postBalances: [LAMPORTS - 5_000 + lamportsOf(m)],
              preTokenBalances: [tokenEntry(1, m.spend, wallet, held)],
              postTokenBalances: [tokenEntry(1, m.spend, wallet, held - m.spent), ...(m.gain === WSOL ? [] : [tokenEntry(2, m.gain, wallet, m.gained)])],
            })
          : simulation();
        return json({ jsonrpc: "2.0", id: body.id, result });
      }
      if (body.method === "sendTransaction") {
        const raw = String(body.params[0]);
        const tx = getTransactionDecoder().decode(getBase64Encoder().encode(raw));
        const id = getBase58Decoder().decode(Object.values(tx.signatures)[0]!);
        if (!chain.has(id)) {
          sent.push(raw);
          takenAt.set(id, Date.now());
          const all = moves(raw);
          const at = Date.now() + (o.landsAfterMs ?? landsAfterMs)(landings++);
          landing.push({
            at,
            apply: () => {
              for (const m of all) {
                balances.set(m.spend, (balances.get(m.spend) ?? 0n) - m.spent);
                if (m.owner === wallet) balances.set(m.gain, (balances.get(m.gain) ?? 0n) + m.gained);
              }
            },
          });
          const before = (mint: string) => balances.get(mint) ?? 0n;
          const keys = [wallet, ...Array.from({ length: all.length * 2 }, (_, i) => addr(41 + i))];
          chain.set(id, {
            at,
            tx: {
              slot: 10,
              blockTime: Math.floor(Date.now() / 1000),
              version: 0,
              meta: {
                err: null,
                fee: 5_000,
                preBalances: keys.map((_, i) => (i === 0 ? LAMPORTS : 0)),
                postBalances: keys.map((_, i) => (i === 0 ? LAMPORTS - 5_000 + all.reduce((n, m) => n + lamportsOf(m), 0) : 0)),
                preTokenBalances: all.map((m, i) => tokenEntry(1 + i * 2, m.spend, wallet, before(m.spend))),
                postTokenBalances: all.flatMap((m, i) => [
                  tokenEntry(1 + i * 2, m.spend, wallet, before(m.spend) - m.spent),
                  ...(m.gain === WSOL ? [] : [tokenEntry(2 + i * 2, m.gain, m.owner, m.gained)]),
                ]),
                innerInstructions: [],
                logMessages: [],
              },
              transaction: {
                signatures: [id],
                message: {
                  recentBlockhash: addr(77),
                  instructions: [],
                  accountKeys: keys.map((pubkey, i) => ({ pubkey, signer: i === 0, writable: true, source: "transaction" })),
                },
              },
            },
          });
        }
        return json({ jsonrpc: "2.0", id: body.id, result: id });
      }
      settle();
      return base(RPC_URL, init);
    }
    const kind = url.pathname.endsWith("/swap/v2/order") ? "order" : url.pathname.includes("/tokens/") ? "search" : url.pathname.split("/").at(-1)!;
    if (url.hostname !== "api.jup.ag") return json({ error: `not faked: ${url.hostname}` }, 503);
    jupiter[kind] = (jupiter[kind] ?? 0) + 1;
    const { headers, refused } = limitOf(kind);
    await wait(o.jupiterMs ?? JUPITER_MS);
    const res = refused ? json({ code: 429, message: "[API Gateway] Too many requests" }, 429) : await answerOf(kind, url, init);
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
    return res;
  });
  const answerOf = async (kind: string, url: URL, init: RequestInit): Promise<Response> => {
    if (kind === "quote") return json(quoteOf(url.searchParams));
    if (kind === "order") {
      const a = o.order?.(url.searchParams) ?? { status: 400, body: { error: "Failed to get quotes" } };
      return json(a.body, a.status);
    }
    if (kind === "swap") {
      const { quoteResponse: q, userPublicKey } = JSON.parse(String(init.body)) as { quoteResponse: ReturnType<typeof quoteOf>; userPublicKey: string };
      const tx = await jupiterLikeTx(userPublicKey, [], 1_000n, {
        inputMint: q.inputMint,
        outputMint: q.outputMint,
        inAmount: BigInt(q.inAmount),
        quotedOut: BigInt(q.outAmount),
      });
      if (userPublicKey === wallet) built.set(messageOf(tx), { out: q.outputMint, amountIn: BigInt(q.inAmount), amountOut: BigInt(q.outAmount) });
      return json({
        swapTransaction: tx,
        lastValidBlockHeight: 5_000,
        prioritizationType: { computeBudget: { microLamports: 1_000, estimatedMicroLamports: 1_000 } },
        simulationError: null,
      });
    }
    return json([]);
  };
  void net;

  // Prices are ours (the market sources), never Jupiter's: given here.
  const perUnit = (asset: string) => (asset === NATIVE || asset === WSOL ? 150 / 1e9 : 1 / 1e6);
  vi.spyOn(app.prices, "valueUsd").mockImplementation(async (_c, asset, amount) => Number(amount) * perUnit(asset));
  vi.spyOn(app.prices, "limitValueUsd").mockImplementation(async (_c, asset, amount) => Number(amount) * perUnit(asset));
  vi.spyOn(app.prices, "amountForUsd").mockImplementation(async (_c, asset, usd) => BigInt(Math.floor(usd / perUnit(asset))));
  vi.spyOn(app.catalog, "refreshMarket").mockResolvedValue(new Map());

  await post("/api/vault/init", { password: "correct horse battery staple" });
  app.store.updateSettings({ tradingMode: "live", venues: { ...app.store.getSettings().venues, jupiterOrder: { enabled: true, minAdvantageBps: 50 } } });
  const w = await post<Wallet>("/api/wallets", { mode: "generate", chain: "solana", label: "W" });
  wallet = w.address;
  app.store.setKv(BOOK_KEY, [
    { id: "00000000-0000-4000-8000-000000000001", chain: "solana", address: COLD, label: "Cold", createdAt: new Date().toISOString() },
  ]);
  if (o.nodes) for (const label of ["W2", "W3"]) await post<Wallet>("/api/wallets", { mode: "generate", chain: "solana", label });
  const analysed = new Date(Date.now() - (o.analysedHoursAgo ?? 1) * 3_600_000).toISOString();
  const seed = (address: string, symbol: string) => {
    app.store.upsertTokenSeed({ chain: "solana", address, symbol, name: symbol, decimals: 6, logoUrl: null, source: "test", verified: true, tags: [] });
    app.store.setTokenRisk("solana", address, { level: "low", flags: [], checkedAt: analysed });
  };
  seed(USDC, "USDC");
  for (let i = 0; i < o.buys; i++) seed(tokenAt(i), `T${i}`);
  const basket = await post<{ id: string }>("/api/baskets", {
    name: "Speed",
    chain: "solana",
    items: Array.from({ length: o.buys }, (_, i) => ({
      token: tokenAt(i),
      weightBps: Math.floor(10_000 / o.buys) + (i === 0 ? 10_000 - o.buys * Math.floor(10_000 / o.buys) : 0),
    })),
  });
  const s = await post<Strategy>("/api/strategies", {
    name: "Speed",
    enabled: true,
    walletId: w.id,
    percentBps: 10_000,
    triggerAssets: [USDC],
    allocation: { mode: "basket", basketId: basket.id },
    schedule: { mode: "per_deposit" },
    catchUpBps: 0,
    maxAssetsPerBuy: "all",
    executionMode: "adaptive",
    maxFeePct: 5,
    minLiquidityUsd: null,
    ...(o.forward === false ? {} : { destination: { mode: "forward", address: COLD, delivery: "forward" } }),
  });
  await Promise.all([pda(wallet, USDC)]);

  vi.useFakeTimers({ now: Date.now(), toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const started = Date.now();
  app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: USDC, amount: (BigInt(o.buys) * 1_000_000n).toString() });
  if (o.kept) app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: USDC, amount: "100", reservedFor: tokenOf(0) });
  // The clock took Date.now before it was simulated.
  Object.assign(app.executor, { clock: new StepClock(() => Date.now()) });
  app.executor.start();
  app.scheduler.start();
  if (o.together !== undefined) app.scheduler.wake(); // as a stored deposit does
  if (o.scan || o.nodes) {
    const tick = app.monitor.tick.bind(app.monitor);
    vi.spyOn(app.monitor, "tick").mockImplementation(async (...args) => {
      const r = await tick(...args);
      if (r.ok) scannedAt.push(Date.now());
      return r;
    });
    app.monitor.start();
  }
  const want = o.buys * (o.forward === false ? 1 : 2);
  const rows = () => app.store.listExecutions({ limit: 500, offset: 0 }).items.filter((e) => e.kind !== "gas_topup");
  let boughtSeconds = 0;
  const done = () => rows().filter((e) => e.status === "confirmed").length;
  for (let i = 0; i < 200_000 && done() < want && Date.now() - started < 3_600_000; i++) {
    for (let quiet = 0; quiet < 6; quiet = outside > 0 ? 0 : quiet + 1) await realTurns(1);
    await vi.advanceTimersToNextTimerAsync();
    if (boughtSeconds === 0 && rows().filter((e) => e.kind === "auto_buy" && e.status === "confirmed").length >= o.buys)
      boughtSeconds = (Date.now() - started) / 1000;
  }
  const seconds = (Date.now() - started) / 1000;
  app.executor.stop();
  app.scheduler.stop();
  app.monitor.stop();
  const marks = [started, ...scannedAt, started + seconds * 1000];
  vi.useRealTimers();
  const unsentFor = rows().flatMap((e) => e.txs.map((t) => (takenAt.get(t.signed.hash) ?? Date.now()) - (t.signedAt ?? 0)));
  const timings = (app.store.db.prepare("SELECT data FROM events WHERE type = 'executor.timing'").all() as { data: string }[]).map(
    (r) => JSON.parse(r.data) as { kind: string; timing: StepTiming },
  );
  const peak = (pick: (m: string) => boolean) => {
    const at = rpcAt.filter((r) => pick(r.method)).map((r) => r.at);
    return at.reduce((max, t, i) => Math.max(max, at.slice(i).filter((x) => x < t + 10_000).length), 0);
  };
  const result: SpeedResult = {
    byNode,
    longestUnsent: Math.max(0, ...unsentFor) / 1000,
    boughtSeconds,
    jupiter,
    jupiterTotal: Object.values(jupiter).reduce((a, b) => a + b, 0),
    jupiterRefused,
    rpcTotal: rpcAt.length,
    seconds,
    buyTimes: timings.filter((t) => t.kind === "auto_buy").map((t) => t.timing),
    forwardTimes: timings.filter((t) => t.kind === "forward").map((t) => t.timing),
    confirmed: done(),
    rpcPeak: { all: peak(() => true), method: Math.max(0, ...[...new Set(rpcAt.map((r) => r.method))].map((m) => peak((x) => x === m))) },
    limited,
    scans: scannedAt.length,
    longestWithoutScan: Math.max(...marks.slice(1).map((t, i) => t - marks[i]!)) / 1000,
    sent,
    app,
  };
  await server.close();
  app.stop();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows may still hold the file for a moment.
  }
  return result;
}
