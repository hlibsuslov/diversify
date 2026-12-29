import { UNTRUSTED_NOTE } from "../src/format.ts";
import { vi } from "vitest";
import { createClient, type DiversifyClient } from "../src/client.ts";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { McpServer } from "@modelcontextprotocol/server";
import { createToolContext, createTools, registerTools } from "../src/tools.ts";
import { registerPrompts } from "../src/prompts.ts";
import { registerResources } from "../src/resources.ts";

export interface RecordedCall {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  headers: Record<string, string>;
}

type Reply = { status?: number; body?: unknown; raw?: string };
type Handler = Reply | ((call: RecordedCall) => Reply);

/** A fake diversify API: routes are keyed "METHOD /path" and every request is recorded. */
export function fakeApi(routes: Record<string, Handler>) {
  const calls: RecordedCall[] = [];
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const call: RecordedCall = {
      method: init?.method ?? "GET",
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      headers: (init?.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    if (!route) return new Response(JSON.stringify({ error: "not_found", message: `no route ${call.method} ${call.path}` }), { status: 404 });
    const reply = typeof route === "function" ? route(call) : route;
    return new Response(reply.raw ?? JSON.stringify(reply.body ?? null), { status: reply.status ?? 200 });
  });
  const api: DiversifyClient = createClient({ baseUrl: "http://diversify.test", apiKey: "test-key" }, fetchMock as unknown as typeof fetch);
  return { api, calls, fetchMock };
}

export const overviewFixture = {
  tradingMode: "paper",
  killSwitch: false,
  vault: { initialized: true, unlocked: true, autoUnlock: false, hasSeed: true, seedBackedUp: true, derivedWallets: 1, importedWallets: 0 },
  chains: [
    {
      key: "ethereum",
      kind: "evm",
      name: "Ethereum",
      nativeSymbol: "ETH",
      nativeDecimals: 18,
      testnet: false,
      enabled: true,
      rpcHost: "rpc.example",
      healthy: true,
      head: "100",
      lastError: null,
      lastCheckedAt: null,
      dexes: ["uniswap-v3"],
      vaultAvailable: false,
    },
    {
      key: "bsc",
      kind: "evm",
      name: "BNB Smart Chain",
      nativeSymbol: "BNB",
      nativeDecimals: 18,
      testnet: false,
      enabled: true,
      rpcHost: null,
      healthy: false,
      head: null,
      lastError: "rpc timeout",
      lastCheckedAt: null,
      dexes: ["pancake-v3"],
      vaultAvailable: false,
    },
  ],
  counts: { wallets: 2, strategies: 3, activeStrategies: 1, deposits24h: 4, executions24h: 5, failed24h: 1, held: 0, inFlight: 0 },
  volume24hUsd: 1234.5,
  fees24hUsd: 3.21,
};

export const walletFixture = {
  id: "w1",
  chain: "ethereum",
  address: "0x1111111111111111111111111111111111111111",
  label: "Main",
  role: "deposit",
  hasKey: true,
  keySource: "seed",
  vault: null,
  derivationPath: "m/44'/60'/0'/0/0",
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
};

export const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
export const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";

export const timestamps = { createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };

export function tokenFixture(overrides: Record<string, unknown> = {}) {
  return {
    chain: "ethereum",
    assetClass: "crypto",
    stock: null,
    address: USDC.toLowerCase(),
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    logoUrl: null,
    sources: ["uniswap"],
    verified: true,
    favorite: false,
    tags: [],
    market: null,
    risk: null,
    rank: null,
    updatedAt: timestamps.updatedAt,
    ...overrides,
  };
}

export const basketFixture = {
  id: "b1",
  name: "Blue chips",
  chain: "ethereum",
  description: "",
  sector: "Blue chips",
  items: [
    { token: USDC.toLowerCase(), weightBps: 6000 },
    { token: WETH.toLowerCase(), weightBps: 4000 },
  ],
  ...timestamps,
};

export function strategyFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "s1",
    name: "Weekly blue chips",
    enabled: false,
    lifecycle: "paused",
    closedAt: null,
    walletId: "w1",
    chain: "ethereum",
    triggerAssets: ["*"],
    percentBps: 2500,
    allocation: { mode: "basket", basketId: "b1" },
    rebalance: "drift",
    catchUpBps: 10_000,
    maxAssetsPerBuy: 1,
    executionMode: "instant",
    schedule: { mode: "per_deposit" },
    minBatchUsd: null,
    maxFeePct: 2,
    feeLevel: "economy",
    minDepositUsd: null,
    minTradeUsd: null,
    maxTradeUsd: null,
    dailyCapUsd: null,
    slippageBps: 100,
    maxPriceImpactBps: 300,
    minLiquidityUsd: null,
    stockRules: { tradingHours: "market_hours", maxPremiumPct: 2, closedMarket: "wait" },
    pricingPolicy: "STRICT_MARKET_HOURS",
    dex: "auto",
    destination: { mode: "hold" },
    lanes: [],
    state: { pot: [], potUsd: 0, activeBasketId: "b1", nextBasketAt: null, nextRunAt: null, lastBatchAt: null, waitingReason: null },
    ...timestamps,
    ...overrides,
  };
}

export const executionFixture = {
  id: "e1",
  kind: "auto_buy",
  mode: "paper",
  status: "confirmed",
  chain: "ethereum",
  walletId: "w1",
  depositId: "d1",
  strategyId: "s1",
  batchId: "bt1",
  parentId: null,
  assetIn: "native",
  assetOut: USDC.toLowerCase(),
  amountIn: "125000000000000000",
  expectedOut: "375000000",
  minOut: "371000000",
  actualOut: "374000000",
  toAddress: null,
  dex: "uniswap-v3",
  route: null,
  priceImpactBps: 3,
  usdValue: 375,
  txHash: null,
  feeNative: null,
  feeUsd: null,
  error: null,
  attempts: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

export const sendConfirmation = {
  walletId: "w1",
  asset: USDC.toLowerCase(),
  amount: "25123456",
  recipient: "0x1111111111111111111111111111111111111111",
  to: { kind: "address", address: "0x1111111111111111111111111111111111111111" },
  mode: "live",
  maxFeeNative: "1000000000000",
  expiresAt: "2026-12-14T12:05:00.000Z",
  planHash: "b".repeat(64),
};

export const convertConfirmation = {
  walletId: "w1",
  asset: "native",
  to: { kind: "primary" },
  inputs: [{ asset: "USDC", amount: "25000000" }],
  slippageBps: 100,
  maxImpactBps: 500,
  maxFeePct: 2,
  bounds: {
    minOut: [{ asset: "USDC", amount: "148500000" }],
    maxFeesUsd: 0.07,
    recipient: "HomeWallet1111111111111111111111111111111111",
    mode: "live",
    expiresAt: "2026-12-14T12:05:00.000Z",
  },
  planHash: "a".repeat(64),
};

export function tool(name: string) {
  const found = createTools().find((t) => t.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
}

export const textOf = (result: unknown) => (result as { content: Array<{ text: string }> }).content[0]?.text ?? "";
/** Tool text that carries untrusted values ends with the one-line warning. */
export const noted = (text: string) => `${text}\n${UNTRUSTED_NOTE}`;

/**
 * A real MCP server (tools, resources, prompts) on the fake API, and a client connected to it in memory: calls go through the SDK,
 * which checks inputs and every result against the tool's outputSchema.
 */
export async function connectServer(routes: Record<string, Handler>) {
  const { api, calls } = fakeApi(routes);
  const server = new McpServer({ name: "diversify", version: "test" });
  const ctx = createToolContext(api);
  const applyScope = registerTools(server, ctx);
  registerResources(server, ctx);
  registerPrompts(server);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return { client, calls, applyScope };
}
