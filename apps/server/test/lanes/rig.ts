import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { laneCoinAddress, type Basket, type ChainKey, type Strategy, type Wallet } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { vi } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import type { ChainDriver } from "../../src/chains/types.ts";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import type { DepositRow, WalletRow } from "../../src/db/store.ts";
import { PASSWORD, ABANDON } from "../vault/helpers.ts";

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

/**
 * An app that runs Ethereum, BNB Smart Chain and Solana as far as no network is needed: wallets are derived from a recovery phrase,
 * baskets read tokens seeded in the catalog, deposits are written the way the monitor writes them. Nothing is sent anywhere.
 */
export interface LaneRig {
  app: App;
  server: FastifyInstance;
  dir: string;
  call<T = unknown>(method: Method, url: string, body?: unknown, key?: string): Promise<{ status: number; body: T }>;
  close(): Promise<void>;
}

export async function bootLanes(chains = "mock,ethereum,bsc,solana", reuseDir?: string): Promise<LaneRig> {
  const dir = reuseDir ?? mkdtempSync(join(tmpdir(), "diversify-lanes-"));
  const app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: chains, DIVERSIFY_AUTH: "none", DIVERSIFY_ALLOW_LIVE: "true" }));
  const server = await buildServer(app);
  return {
    app,
    server,
    dir,
    async call(method, url, body, key) {
      const res = await server.inject({ method, url, payload: body as object, ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}) });
      return { status: res.statusCode, body: res.json() as never };
    },
    async close() {
      await server.close();
      app.stop();
      if (!reuseDir) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A vault with the published test phrase, ready to derive wallets. */
export async function withSeed(rig: LaneRig): Promise<void> {
  expectOk(await rig.call("POST", "/api/vault/init", { password: PASSWORD }));
  expectOk(await rig.call("POST", "/api/vault/seed", { mode: "import", mnemonic: ABANDON }));
}

function expectOk(res: { status: number; body: unknown }): void {
  if (res.status !== 200) throw new Error(`setup failed: ${res.status} ${JSON.stringify(res.body)}`);
}

export async function deriveWallet(rig: LaneRig, chain: ChainKey, label = "Deposits"): Promise<Wallet> {
  const res = await rig.call<Wallet>("POST", "/api/wallets", { mode: "derive", chain, label, role: "deposit" });
  expectOk(res);
  return res.body;
}

/** Makes the catalog know a token, so that no basket or strategy check goes to the network for it. */
export function seedToken(app: App, chain: ChainKey, address: string, symbol: string, decimals = 18): void {
  app.store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals, logoUrl: null, source: "test", verified: true, tags: [] });
}

export async function makeBasket(
  rig: LaneRig,
  chain: ChainKey,
  items: { token: string; weightBps: number; chain?: ChainKey }[],
  name = "Mix",
): Promise<Basket> {
  const res = await rig.call<Basket>("POST", "/api/baskets", { name, chain, items });
  expectOk(res);
  return res.body;
}

export function strategyBody(walletId: string, basketId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "Lanes",
    enabled: true,
    walletId,
    percentBps: 10_000,
    triggerAssets: ["*"],
    allocation: { mode: "basket", basketId },
    // A new strategy starts with it off (ADR 0011); these tests are about lanes money moves between.
    laneTransfers: true,
    ...over,
  };
}

export async function makeStrategy(rig: LaneRig, walletId: string, basketId: string, over: Record<string, unknown> = {}): Promise<Strategy> {
  const res = await rig.call<Strategy>("POST", "/api/strategies", strategyBody(walletId, basketId, over));
  expectOk(res);
  return res.body;
}

export const stable = (chain: ChainKey, coin: "USDT" | "USDC"): string => {
  const address = laneCoinAddress(chain, coin);
  if (!address) throw new Error(`${coin} is not on ${chain}`);
  return address;
};

let seq = 0;
/** A confirmed deposit as the monitor stores it, and the wallet it is on. */
export function depositOf(app: App, wallet: Pick<WalletRow, "id" | "chain">, asset: string, amount: bigint, over: Partial<DepositRow> = {}): DepositRow {
  const row = app.store.insertDeposit({
    chain: wallet.chain,
    walletId: wallet.id,
    txHash: `0x${(++seq).toString(16).padStart(64, "0")}`,
    logIndex: 0,
    asset,
    amount: amount.toString(),
    fromAddress: "0xfeed",
    blockNumber: "1",
    blockTime: null,
    status: "confirmed",
    note: null,
    usdValue: null,
    simulated: false,
    ...over,
  });
  if (!row) throw new Error("deposit already known");
  return row;
}

/**
 * Makes Ethereum and BNB Smart Chain answer the scheduler without a network: a wallet with plenty of the coin, a fee of nothing
 * worth counting, stablecoins at $1 with 6 decimals, any other token at $10 with 18, the coin at $2,000. Call it after the
 * strategies exist (wallet derivation needs the real drivers).
 */
export function stubLaneChains(app: App): void {
  const real = app.chains.get.bind(app.chains);
  const fake = (chain: ChainKey) =>
    ({
      kind: "evm",
      getBalance: async () => 10n ** 20n,
      estimateSwapFee: async () => 1_000n,
      estimateApprovalFee: async () => 500n,
      isValidAddress: (a: string) => /^0x[0-9a-fA-F]{40}$/.test(a),
      addressFromSecret: (k: Uint8Array) => real(chain).addressFromSecret(k),
    }) as unknown as ChainDriver;
  vi.spyOn(app.chains, "get").mockImplementation((chain) => (chain === "ethereum" || chain === "bsc" ? fake(chain) : real(chain)));
  vi.spyOn(app.prices, "limitGoodUntil").mockReturnValue(Number.POSITIVE_INFINITY);
  vi.spyOn(app.prices, "limitValueUsd").mockImplementation((chain, asset, amount) => app.prices.valueUsd(chain, asset, amount));
  vi.spyOn(app.prices, "valueUsd").mockImplementation(async (chain, asset, amount) => {
    if (asset === "native") return (Number(amount) / 1e18) * 2_000;
    const stable = laneCoinAddress(chain, "USDC") === asset || laneCoinAddress(chain, "USDT") === asset;
    return stable ? Number(amount) / 1e6 : (Number(amount) / 1e18) * 10;
  });
}

/**
 * Adds a quote to what `stubLaneChains` made, so a preview or a run can quote its legs: every swap pays out at the stub's prices
 * (a token is $10) with deep liquidity and no price impact worth a check. With `solana`, Solana answers too (a fee of nothing worth
 * counting, 6-decimal stablecoins); without it Solana stays the real driver.
 */
export function stubLaneQuotes(app: App, opts: { solana?: boolean } = {}): void {
  const get = vi.mocked(app.chains.get);
  const before = get.getMockImplementation();
  if (!before) throw new Error("stubLaneQuotes needs stubLaneChains first");
  const dexes = { ethereum: "uniswap-v3", bsc: "pancake-v3", solana: "jupiter" } as const;
  const withQuote = (chain: "ethereum" | "bsc" | "solana", driver: object) =>
    ({
      ...driver,
      quote: async (q: { assetIn: string; assetOut: string; amountIn: bigint }) => ({
        dex: dexes[chain],
        assetIn: q.assetIn,
        assetOut: q.assetOut,
        amountIn: q.amountIn,
        expectedOut: q.amountIn * 10n ** 11n,
        minOut: (q.amountIn * 10n ** 11n * 99n) / 100n,
        priceImpactBps: 5,
        route: `${chain} stub`,
        liquidityUsd: 1_000_000,
        gasEstimate: null,
        payload: {},
        quotedAt: Date.now(),
      }),
    }) as unknown as ChainDriver;
  const solana = {
    kind: "solana",
    getBalance: async () => 10n ** 20n,
    estimateSwapFee: async () => 1_000n,
    isValidAddress: (a: string) => a.length >= 32 && a.length <= 44,
  };
  get.mockImplementation((chain) => {
    if (chain === "ethereum" || chain === "bsc") return withQuote(chain, before(chain));
    if (chain === "solana" && opts.solana) return withQuote(chain, solana);
    return before(chain);
  });
}
