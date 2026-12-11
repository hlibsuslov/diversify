import type { ChainKey } from "@diversify/shared";
import { getJson, type ProviderOptions } from "./http.ts";
import { fetchXStockReferencePrice, type XStocksOptions } from "./xstocks.ts";
import { EvmListFile, fetchTokenList, parseEvmTokens, type EvmListSource, type StockSeed, type TokenSeed } from "./tokenLists.ts";

export interface OndoOptions extends ProviderOptions {
  /**
   * The Solana token seeds from fetchTokenList("solana"), when the caller already has them: avoids
   * downloading Jupiter's 5 MB verified list a second time.
   */
  solanaTokens?: readonly TokenSeed[];
}

/** Ondo Global Markets' own token list (Ethereum and BNB Chain). */
const ONDO_LIST_URL = "https://raw.githubusercontent.com/ondoprotocol/ondo-global-markets-token-list/main/tokenlist.json";
const DEFAULT_TIMEOUT_MS = 30_000;

const EVM_CHAIN_IDS: ReadonlyArray<{ chain: ChainKey; chainId: number }> = [
  { chain: "ethereum", chainId: 1 },
  { chain: "bsc", chainId: 56 },
];

/** In Ondo's lists but not equities: the USD token and the yield token. */
const NOT_STOCKS = new Set(["USDon", "USDY"]);

/** Ondo tickers are the underlying ticker plus "on": NVDAon -> NVDA. */
function tickerOf(symbol: string): string | null {
  if (NOT_STOCKS.has(symbol) || !symbol.endsWith("on") || symbol.length <= 2) return null;
  return symbol.slice(0, -2);
}

function toStockSeed(seed: TokenSeed): StockSeed | null {
  const ticker = tickerOf(seed.symbol);
  if (!ticker) return null;
  return { ...seed, tags: ["stock", "ondo"], stock: { provider: "ondo", ticker, isin: null, halted: false } };
}

/**
 * Ondo Global Markets tokenized stocks and ETFs on Ethereum, BNB Chain and Solana.
 * EVM tokens come from Ondo's own token list. Solana mints come from Jupiter's verified list: only
 * tokens tagged "ondo" AND verified are accepted, because the mint space is full of look-alike clones.
 * Never throws; failures are reported through `opts.onError` and the other chains still return.
 */
export async function fetchOndoStocks(opts: OndoOptions = {}): Promise<StockSeed[]> {
  const evm = getJson(ONDO_LIST_URL, EvmListFile, "ondo", opts.timeoutMs ?? DEFAULT_TIMEOUT_MS).then((res) => {
    if (!res.ok) {
      opts.onError?.(res.error);
      return [];
    }
    return EVM_CHAIN_IDS.flatMap(({ chain, chainId }) =>
      parseEvmTokens(chain, { source: "ondo", url: ONDO_LIST_URL, chainId, verified: true } satisfies EvmListSource, res.data.tokens),
    );
  });
  const solana = opts.solanaTokens ? Promise.resolve(opts.solanaTokens) : fetchTokenList("solana", opts);

  const [evmSeeds, solanaSeeds] = await Promise.all([evm, solana]);
  const ondoOnSolana = solanaSeeds.filter((s) => s.chain === "solana" && s.verified && s.tags.includes("ondo"));
  const out = new Map<string, StockSeed>();
  for (const seed of [...evmSeeds, ...ondoOnSolana]) {
    const stock = toStockSeed(seed);
    if (stock && !out.has(`${stock.chain}:${stock.address}`)) out.set(`${stock.chain}:${stock.address}`, stock);
  }
  return [...out.values()];
}

/**
 * Reference share price in USD for an Ondo ticker, taken from the xStocks price of `${ticker}x`.
 * Pass the xStocks symbols you already know (from fetchXStocks) to skip the request for tickers
 * xStocks does not list. Null when there is no reference.
 */
export async function fetchOndoReferencePrice(
  ticker: string,
  opts: XStocksOptions & { xStockSymbols?: ReadonlySet<string> } = {},
): Promise<number | null> {
  const symbol = `${ticker}x`;
  if (opts.xStockSymbols && !opts.xStockSymbols.has(symbol)) return null;
  return fetchXStockReferencePrice(symbol, opts);
}
