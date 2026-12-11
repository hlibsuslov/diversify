import { z } from "zod";
import { stockCompany } from "@diversify/shared";
import { cleanText, getJson, type ProviderOptions } from "./http.ts";
import type { StockSeed } from "./tokenLists.ts";

/**
 * Binance's list of tokenized stocks, on Binance's own domain. Binance documents this endpoint for agents in its Skills Hub
 * (https://www.binance.com/en/skills/detail/binance-web3/binance-tokenized-securities-info, "Token Symbol List"): keyless and
 * public. Issuer `type` 3 is bStocks: Binance's own metadata endpoint on the same host names those tokens "NVIDIA (bStocks)"
 * and so on, and their symbols are the ticker plus B, the way Binance lists them for trading (NVDAB/USDT). Contract addresses
 * are taken from here only, never from an aggregator. Set to null to list no bStocks.
 */
export const BSTOCKS_LIST_URL: string | null =
  "https://www.binance.com/bapi/defi/v1/public/wallet-direct/buw/wallet/market/token/rwa/stock/detail/list/ai?type=3";

const DEFAULT_TIMEOUT_MS = 30_000;
/** Binance's issuer number for bStocks in that list (1 is Ondo, 2 xStocks). */
const BSTOCKS_TYPE = 3;
/** bStocks are issued on BNB Chain only. */
const BSC_CHAIN_ID = "56";
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/**
 * A US ticker, with an optional share class (BRK.B). The list also has Hong Kong listings under numeric tickers (00700 for
 * Tencent): those are left out, because the engine's stock rules know only the US market's hours and the reference share
 * prices are US quotes.
 */
const US_TICKER = /^[A-Z][A-Z0-9]{0,5}(\.[A-Z])?$/;

const ListResponse = z.object({ data: z.array(z.unknown()) });
const ListEntry = z.object({
  chainId: z.string(),
  contractAddress: z.string(),
  symbol: z.string(),
  ticker: z.string(),
  type: z.number(),
  /** Shares one token stands for after corporate actions, as a decimal string ("1.0019"). */
  multiplier: z.string().nullish(),
  /** Decimals. */
  d: z.number().int().min(0).max(36).nullish(),
});

/** A positive finite multiplier, or null. */
function parseMultiplier(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * bStocks seeds from Binance's list: BNB Chain entries of issuer type 3 whose symbol is the ticker plus B, with a US ticker
 * and a contract address. Anything else (other issuers and chains, odd shapes) is skipped, and every address appears once.
 */
export function parseBStocks(rawEntries: readonly unknown[]): StockSeed[] {
  const out = new Map<string, StockSeed>();
  for (const raw of rawEntries) {
    const parsed = ListEntry.safeParse(raw);
    if (!parsed.success) continue;
    const e = parsed.data;
    if (e.type !== BSTOCKS_TYPE || e.chainId !== BSC_CHAIN_ID || !EVM_ADDRESS.test(e.contractAddress)) continue;
    const ticker = cleanText(e.ticker, 16).toUpperCase();
    const symbol = cleanText(e.symbol, 32);
    // The symbol must be the ticker plus B (BRK.B -> BRKBB): a guard against the list renumbering its issuers.
    if (!US_TICKER.test(ticker) || symbol !== `${ticker.replace(".", "")}B`) continue;
    const address = e.contractAddress.toLowerCase();
    if (out.has(address)) continue;
    out.set(address, {
      chain: "bsc",
      address,
      symbol,
      name: `${stockCompany(ticker) ?? ticker} (bStocks)`,
      decimals: e.d ?? null,
      logoUrl: null,
      source: "bstocks",
      verified: true,
      tags: ["stock", "bstocks"],
      stock: { provider: "bstocks", ticker, isin: null, halted: false, multiplier: parseMultiplier(e.multiplier) },
    });
  }
  return [...out.values()];
}

export interface BStocksOptions extends ProviderOptions {
  /** Where the list is read from; defaults to {@link BSTOCKS_LIST_URL}. Null lists no bStocks and makes no request. */
  url?: string | null;
}

/**
 * Every bStock on BNB Chain, as stock seeds. The list has no halt flag: a bStock counts as trading unless something else
 * says otherwise. Never throws: a failure returns [] and is reported through `opts.onError`.
 */
export async function fetchBStocks(opts: BStocksOptions = {}): Promise<StockSeed[]> {
  const url = opts.url === undefined ? BSTOCKS_LIST_URL : opts.url;
  if (!url) return [];
  const res = await getJson(url, ListResponse, "bstocks", opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (!res.ok) {
    opts.onError?.(res.error);
    return [];
  }
  return parseBStocks(res.data.data);
}
