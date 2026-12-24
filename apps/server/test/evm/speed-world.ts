import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeFunctionData, keccak256, pad, parseTransaction, toHex, zeroAddress } from "viem";
import type { Abi, Hex, TransactionSerialized } from "viem";
import { vi } from "vitest";
import { NATIVE, type StepTiming, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../../src/api/http.ts";
import { createApp } from "../../src/app.ts";
import { erc20Abi, v3FactoryAbi, v3QuoterAbi } from "../../src/chains/evm/abis.ts";
import { EVM_CHAIN_CONFIG, type V3Dex } from "../../src/chains/evm/dexes.ts";
import { encodeV3Path } from "../../src/chains/evm/math.ts";
import { loadConfig } from "../../src/config.ts";
import { StepClock } from "../../src/engine/step-timing.ts";
import { fakeChain, type FakeContract } from "./fake-chain.ts";
import { rpcFeeHistory, rpcReceipt, type RpcHandler } from "./fake-rpc.ts";

/**
 * The whole engine (scheduler, executor, the real EVM driver) on a simulated clock, against one fake node that answers every request in
 * the same time: how many requests a buy makes, and how many of them wait for the one before. Tokens are worth $1, the coin $3,000 or
 * $600. Transactions land with the next block.
 */
const BLOCK_MS = { ethereum: 12_000, bsc: 750 } as const;
const GAS_PRICE = { ethereum: 100_000_000n, bsc: 50_000_000n } as const;
const E18 = 10n ** 18n;
const RPC_URL = "http://node.example/";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const lower = (s: string) => s.toLowerCase();
const tokenOf = (i: number) => `0x${(0xb000 + i).toString(16).padStart(40, "0")}`;
const topic = (address: string): Hex => pad(address as Hex, { size: 32 });

export interface EvmSpeed {
  /** From the deposit's credit to the last buy confirmed, s. */
  seconds: number;
  buys: StepTiming[];
  requests: number;
  /** Most requests in any second. */
  peak: number;
  /** Transactions sent: "approve" or "swap". */
  sent: string[];
}

export async function runEvmBatch(o: { chain: "ethereum" | "bsc"; buys: number; rpcMs: number }): Promise<EvmSpeed> {
  const cfg = EVM_CHAIN_CONFIG[o.chain];
  const dex = cfg.dexes.find((d): d is V3Dex => d.kind === "v3")!;
  const stable = cfg.stables[0]!;
  const [USD, COIN] = [lower(stable.address), lower(cfg.wrappedNative.address)];
  const coinUsd = o.chain === "ethereum" ? 3_000 : 600;
  const tier = dex.feeTiers[2]!; // 0.3% on Uniswap, 0.25% on PancakeSwap
  const scale = 10n ** BigInt(18 - stable.decimals);
  const tokens = Array.from({ length: o.buys }, (_, i) => tokenOf(i));
  const dir = mkdtempSync(join(tmpdir(), "diversify-evm-speed-"));
  const turn = setImmediate;

  // Keys, hashes and passwords answer outside the simulated clock: time stands still while a call of it is out.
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

  let wallet = "";
  let usd = 1_000n * 10n ** BigInt(stable.decimals);
  let allowance = 0n;
  let nonce = 0;
  let started = 0;
  const sent: string[] = [];
  const height = () => 1_000n + BigInt(Math.floor(Date.now() / BLOCK_MS[o.chain])) - BigInt(Math.floor(started / BLOCK_MS[o.chain]));
  const landed = new Map<string, { block: bigint; at: number; apply: () => void; done: boolean; receipt: unknown }>();
  const settle = () => {
    for (const t of landed.values())
      if (!t.done && t.at <= Date.now()) {
        t.done = true;
        t.apply();
      }
  };

  const erc20 = (fns: FakeContract["fns"]): FakeContract => ({ abi: erc20Abi as Abi, fns });
  const swaps = new Map(tokens.map((t) => [lower(encodeV3Path([USD as Hex, t as Hex], [tier])), t]));
  const { handlers: calls } = fakeChain({
    [USD]: erc20({
      symbol: () => stable.symbol,
      name: () => stable.symbol,
      decimals: () => stable.decimals,
      balanceOf: () => usd,
      allowance: () => allowance,
      approve: () => true,
    }),
    ...Object.fromEntries(tokens.map((t, i) => [t, erc20({ symbol: () => `T${i}`, name: () => `T${i}`, decimals: () => 18, balanceOf: () => 0n })])),
    [dex.factory]: {
      abi: v3FactoryAbi as Abi,
      fns: {
        getPool: ([a, b, fee]) => {
          const pair = [lower(String(a)), lower(String(b))];
          return Number(fee) === tier && pair.includes(USD) && !pair.includes(COIN) && pair.some((t) => tokens.includes(t)) ? tokenOf(0xfff) : zeroAddress;
        },
      },
    },
    [dex.quoter]: {
      abi: v3QuoterAbi as Abi,
      fns: { quoteExactInput: ([path, amountIn]) => [swaps.has(lower(String(path))) ? (amountIn as bigint) * scale : 0n, [], [], 82_000n] },
    },
  });

  const send = (raw: TransactionSerialized): string => {
    const hash = keccak256(raw);
    if (landed.has(hash)) return hash;
    const tx = parseTransaction(raw);
    const approve = lower(tx.to!) === USD ? decodeFunctionData({ abi: erc20Abi, data: tx.data! }) : null;
    sent.push(approve ? "approve" : "swap");
    nonce = Math.max(nonce, tx.nonce! + 1);
    const token = [...swaps].find(([path]) => lower(tx.data!).includes(path.slice(2)))?.[1];
    const spent = token === undefined ? 0n : asked.get(token)!;
    const block = height() + 1n;
    const at = (Math.floor(Date.now() / BLOCK_MS[o.chain]) + 1) * BLOCK_MS[o.chain];
    const log = token && {
      address: token,
      topics: [TRANSFER, topic(tokenOf(0xfff)), topic(wallet)],
      data: pad(toHex(spent * scale), { size: 32 }),
      blockNumber: toHex(block),
      blockHash: `0x${"b".repeat(64)}`,
      transactionHash: hash,
      transactionIndex: "0x0",
      logIndex: "0x0",
      removed: false,
    };
    landed.set(hash, {
      block,
      at,
      done: false,
      apply: () => {
        if (approve) allowance = (approve.args as readonly [string, bigint])[1];
        else {
          usd -= spent;
          allowance -= spent;
        }
      },
      receipt: rpcReceipt({
        transactionHash: hash,
        blockNumber: toHex(block),
        from: wallet,
        to: tx.to,
        gasUsed: toHex(approve ? 46_000n : 128_000n),
        effectiveGasPrice: toHex(GAS_PRICE[o.chain]),
        logs: log ? [log] : [],
      }),
    });
    return hash;
  };
  /** What the swap of each token spends, noted as the engine builds it. */
  const asked = new Map<string, bigint>();

  const handlers: Record<string, RpcHandler> = {
    ...calls,
    eth_chainId: () => toHex(cfg.evmChainId),
    eth_blockNumber: () => toHex(height()),
    eth_getBalance: () => toHex(E18),
    // Asked at a block it counts what was mined by then, else also what waits.
    eth_getTransactionCount: ([, block]) =>
      toHex(block === "pending" ? nonce : [...landed.values()].filter((t) => t.at <= Date.now() && t.block <= BigInt(String(block))).length),
    eth_feeHistory: () => rpcFeeHistory(GAS_PRICE[o.chain], [0n, 1_000n, 2_000n]),
    eth_gasPrice: () => toHex(GAS_PRICE[o.chain]),
    eth_estimateGas: ([tx]) => toHex(lower((tx as { to: string }).to) === USD ? 46_000n : 128_000n),
    eth_sendRawTransaction: ([raw]) => send(raw as TransactionSerialized),
    eth_getTransactionReceipt: ([hash]) => {
      const t = landed.get(String(hash));
      return t && t.at <= Date.now() ? t.receipt : null;
    },
  };

  const log: { at: number; method: string }[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(RPC_URL.slice(0, -1))) return new Response("{}", { status: 503 });
    const body = JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] };
    log.push({ at: Date.now() - started, method: body.method });
    await new Promise<void>((r) => setTimeout(r, o.rpcMs));
    settle();
    const handler = handlers[body.method];
    const answer = handler ? { result: handler(body.params ?? []) } : { error: { code: -32601, message: `not faked: ${body.method}` } };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...answer }), { headers: { "content-type": "application/json" } });
  });

  const app = await createApp(
    loadConfig({
      DIVERSIFY_DATA_DIR: dir,
      DIVERSIFY_CHAINS: o.chain,
      DIVERSIFY_AUTH: "none",
      DIVERSIFY_ALLOW_LIVE: "true",
      [o.chain === "ethereum" ? "DIVERSIFY_RPC_ETHEREUM" : "DIVERSIFY_RPC_BSC"]: RPC_URL,
      DIVERSIFY_LOG_LEVEL: process.env.SPEED_LOG ?? "error",
    }),
  );
  const server = await buildServer(app);
  const post = async <T>(url: string, payload: object): Promise<T> => {
    const res = await server.inject({ method: "POST", url, payload });
    if (res.statusCode >= 300) throw new Error(`${url}: ${res.body}`);
    return res.json() as T;
  };
  // Prices are ours (the market sources): given here.
  const perUnit = (asset: string) => (asset === NATIVE || lower(asset) === COIN ? coinUsd / 1e18 : 1 / 10 ** (lower(asset) === USD ? stable.decimals : 18));
  vi.spyOn(app.prices, "valueUsd").mockImplementation(async (_c, asset, amount) => Number(amount) * perUnit(asset));
  vi.spyOn(app.prices, "limitValueUsd").mockImplementation(async (_c, asset, amount) => Number(amount) * perUnit(asset));
  vi.spyOn(app.prices, "amountForUsd").mockImplementation(async (_c, asset, value) => BigInt(Math.floor(value / perUnit(asset))));
  vi.spyOn(app.catalog, "refreshMarket").mockResolvedValue(new Map());

  await post("/api/vault/init", { password: "correct horse battery staple" });
  app.store.updateSettings({ tradingMode: "live" });
  const w = await post<Wallet>("/api/wallets", { mode: "generate", chain: o.chain, label: "W" });
  wallet = lower(w.address);
  const seed = (address: string, symbol: string, decimals: number) => {
    app.store.upsertTokenSeed({ chain: o.chain, address, symbol, name: symbol, decimals, logoUrl: null, source: "test", verified: true, tags: [] });
    app.store.setTokenRisk(o.chain, address, { level: "low", flags: [], checkedAt: new Date().toISOString() });
  };
  seed(USD, stable.symbol, stable.decimals);
  tokens.forEach((t, i) => seed(t, `T${i}`, 18));
  const basket = await post<{ id: string }>("/api/baskets", {
    name: "Speed",
    chain: o.chain,
    items: tokens.map((token, i) => ({ token, weightBps: Math.floor(10_000 / o.buys) + (i === 0 ? 10_000 % o.buys : 0) })),
  });
  const s = await post<Strategy>("/api/strategies", {
    name: "Speed",
    enabled: true,
    walletId: w.id,
    percentBps: 10_000,
    triggerAssets: [USD],
    allocation: { mode: "basket", basketId: basket.id },
    schedule: { mode: "per_deposit" },
    catchUpBps: 0,
    maxAssetsPerBuy: "all",
    executionMode: "adaptive",
    maxFeePct: 5,
    minLiquidityUsd: null,
    destination: { mode: "hold" },
  });
  const driver = app.chains.get(o.chain);
  const build = driver.buildSwap.bind(driver);
  vi.spyOn(driver, "buildSwap").mockImplementation(async (quote, ...rest) => {
    asked.set(lower(quote.assetOut), quote.amountIn);
    return build(quote, ...rest);
  });

  vi.useFakeTimers({
    now: Math.ceil(Date.now() / 12_000) * 12_000 + 300,
    toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  started = Date.now();
  log.length = 0;
  app.store.addCredit({
    strategyId: s.id,
    walletId: w.id,
    depositId: null,
    asset: USD,
    amount: (BigInt(o.buys) * 50n * 10n ** BigInt(stable.decimals)).toString(),
  });
  // The clock took Date.now before it was simulated.
  Object.assign(app.executor, { clock: new StepClock(() => Date.now()) });
  app.executor.start();
  app.scheduler.start();
  app.scheduler.wake(); // as a stored deposit does
  const done = () => app.store.listExecutions({ limit: 100, offset: 0 }).items.filter((e) => e.status === "confirmed").length;
  for (let i = 0; i < 50_000 && done() < o.buys && Date.now() - started < 1_800_000; i++) {
    for (let quiet = 0; quiet < 6; quiet = outside > 0 ? 0 : quiet + 1) await new Promise<void>((r) => turn(r));
    await vi.advanceTimersToNextTimerAsync();
  }
  const seconds = (Date.now() - started) / 1000;
  app.executor.stop();
  app.scheduler.stop();
  vi.useRealTimers();
  const buys = (app.store.db.prepare("SELECT data FROM events WHERE type = 'executor.timing'").all() as { data: string }[]).map(
    (r) => (JSON.parse(r.data) as { timing: StepTiming }).timing,
  );
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
  const at = log.map((r) => r.at);
  return { seconds, buys, requests: log.length, peak: Math.max(0, ...at.map((t, i) => at.slice(i).filter((x) => x < t + 1_000).length)), sent };
}
