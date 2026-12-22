import { z } from "zod";
import type { ChainKey } from "@diversify/shared";
import { cleanText, createPacer, getJson, httpsUrlOrNull, type ProviderOptions } from "./http.ts";
import type { StockSeed } from "./tokenLists.ts";

export interface XStocksOptions extends ProviderOptions {
  /** Minimum gap between request starts, shared by all callers in the process. Default 100 ms. */
  minIntervalMs?: number;
  /** The caller keeps to a budget of its own (market/service.ts): a buy's reference price never waits behind it. */
  ownPace?: boolean;
}

export type XStockChain = Extract<ChainKey, "ethereum" | "bsc" | "solana">;

/** xStocks (Backed) public API. Keyless; only token symbols are sent. */
const BASE_URL = "https://api.xstocks.fi";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MIN_INTERVAL_MS = 100;
/** The list is ~1,550 tokens (~2.7 MB). Pages of 500 keep each response below 1 MB. */
const PAGE_SIZE = 500;
const MAX_PAGES = 20;

/** The API's network names, and the chain each maps to. */
const NETWORK_NAME: Record<XStockChain, string> = { ethereum: "Ethereum", bsc: "BinanceSmartChain", solana: "Solana" };
const CHAIN_BY_NETWORK: Record<string, XStockChain> = { Ethereum: "ethereum", BinanceSmartChain: "bsc", Solana: "solana" };

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Symbols look like TSLAx, bMSFT, ABI.BEx. */
const SYMBOL = /^[A-Za-z0-9._-]{1,24}$/;

const TokenPageResponse = z.object({
  nodes: z.array(z.unknown()),
  page: z.object({ currentPage: z.number(), hasNextPage: z.boolean() }),
});
const XStockNode = z.object({
  symbol: z.string(),
  name: z.string(),
  isin: z.string().nullish(),
  underlyingSymbol: z.string().nullish(),
  logo: z.string().nullish(),
  isTradingHalted: z.boolean().nullish(),
  deployments: z.array(z.object({ address: z.string(), network: z.string() })),
});
const MultiplierResponse = z.object({
  currentMultiplier: z.number().positive(),
  newMultiplier: z.number().nullish(),
  activationDateTime: z.number().nullish(),
  reason: z.string().nullish(),
});
/**
 * The API answers `{"quote": null}` when it has no price (seen on weekends and for assets it doesn't price): that is "no quote", not
 * a malformed response. A zero or negative quote is never a price.
 */
const PriceResponse = z.object({ quote: z.number().positive().nullable() });

const waitForSlot = createPacer();

function deploymentAddress(chain: XStockChain, raw: string): string | null {
  if (chain === "solana") {
    const mint = raw.replace(/^svm:/, "");
    return SOLANA_ADDRESS.test(mint) ? mint : null;
  }
  return EVM_ADDRESS.test(raw) ? raw.toLowerCase() : null;
}

function toSeeds(rawNodes: readonly unknown[], out: Map<string, StockSeed>): void {
  for (const raw of rawNodes) {
    const parsed = XStockNode.safeParse(raw);
    if (!parsed.success) continue;
    const node = parsed.data;
    const symbol = cleanText(node.symbol, 32);
    const ticker = cleanText(node.underlyingSymbol ?? "", 32) || symbol;
    if (!symbol) continue;
    for (const deployment of node.deployments) {
      const chain = CHAIN_BY_NETWORK[deployment.network];
      const address = chain ? deploymentAddress(chain, deployment.address) : null;
      if (!chain || !address || out.has(`${chain}:${address}`)) continue;
      out.set(`${chain}:${address}`, {
        chain,
        address,
        symbol,
        name: cleanText(node.name, 100) || symbol,
        decimals: null,
        logoUrl: httpsUrlOrNull(node.logo),
        source: "xstocks",
        verified: true,
        tags: ["stock", "xstocks"],
        stock: { provider: "xstocks", ticker, isin: node.isin ? cleanText(node.isin, 16) : null, halted: node.isTradingHalted === true },
      });
    }
  }
}

/**
 * Every xStocks token deployed on Ethereum, BNB Chain or Solana, as stock seeds. The API pages with
 * `pageSize` and a zero-based `page`; pages are read in order until `hasNextPage` is false. Decimals
 * are not in the API (null): read them on-chain. Never throws: a failing page ends the walk, keeps the
 * tokens read so far and reports through `opts.onError`.
 */
export async function fetchXStocks(opts: XStocksOptions = {}): Promise<StockSeed[]> {
  const seeds = new Map<string, StockSeed>();
  for (let page = 0; page < MAX_PAGES; page++) {
    await waitForSlot(opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
    const res = await getJson(
      `${BASE_URL}/api/v1/token?pageSize=${PAGE_SIZE}&page=${page}`,
      TokenPageResponse,
      "xstocks",
      opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    if (!res.ok) {
      opts.onError?.(res.error);
      break;
    }
    toSeeds(res.data.nodes, seeds);
    if (!res.data.page.hasNextPage) break;
  }
  return [...seeds.values()];
}

export interface XStockMultiplier {
  /** UI amount = raw amount x current multiplier (corporate actions: splits, dividends). */
  current: number;
  /** Announced next multiplier, null when none is scheduled. */
  next: number | null;
  /** Activation time of the next multiplier exactly as the API reports it (not documented), null when none. */
  activation: number | null;
  reason: string | null;
}

async function getAssetJson<S extends z.ZodType>(symbol: string, path: string, schema: S, label: string, opts: XStocksOptions): Promise<z.output<S> | null> {
  if (!SYMBOL.test(symbol)) return null;
  await waitForSlot(opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
  const res = await getJson(`${BASE_URL}/api/v2/public/assets/${encodeURIComponent(symbol)}/${path}`, schema, label, opts.timeoutMs ?? 10_000);
  if (res.ok) return res.data;
  // A symbol xStocks does not know is an answer, not a failure.
  if (res.status !== 404) opts.onError?.(res.error);
  return null;
}

/** Corporate-action multiplier of one xStock on one chain. Null when unknown or on failure. */
export async function fetchXStockMultiplier(symbol: string, chain: XStockChain, opts: XStocksOptions = {}): Promise<XStockMultiplier | null> {
  const data = await getAssetJson(symbol, `multiplier?network=${NETWORK_NAME[chain]}`, MultiplierResponse, "xstocks-multiplier", opts);
  if (!data) return null;
  const pending = typeof data.newMultiplier === "number" && data.newMultiplier > 0;
  return {
    current: data.currentMultiplier,
    next: pending ? (data.newMultiplier ?? null) : null,
    activation: pending && data.activationDateTime ? data.activationDateTime : null,
    reason: data.reason ? cleanText(data.reason, 200) : null,
  };
}

/** Last reference price of the underlying share in USD (what the token should trade near). Null when unknown or on failure. */
export async function fetchXStockReferencePrice(symbol: string, opts: XStocksOptions = {}): Promise<number | null> {
  const res = await readXStockPrice(symbol, opts);
  return res.ok ? res.quote : null;
}

/**
 * The reference price with the difference that matters to a caller that keeps a last good price: `quote: null` is the API saying it
 * has no price now (keep the last one), `ok: false` is a failure (count it against the source). The API gives no quote time.
 */
export async function readXStockPrice(symbol: string, opts: XStocksOptions = {}): Promise<{ ok: true; quote: number | null } | { ok: false; error: string }> {
  if (!SYMBOL.test(symbol)) return { ok: true, quote: null };
  if (!opts.ownPace) await waitForSlot(opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
  const res = await getJson(
    `${BASE_URL}/api/v2/public/assets/${encodeURIComponent(symbol)}/price-data`,
    PriceResponse,
    "xstocks-price",
    opts.timeoutMs ?? 10_000,
  );
  if (res.ok) return { ok: true, quote: res.data.quote };
  // A symbol xStocks does not know is an answer, not a failure.
  if (res.status === 404) return { ok: true, quote: null };
  opts.onError?.(res.error);
  return { ok: false, error: res.error };
}
