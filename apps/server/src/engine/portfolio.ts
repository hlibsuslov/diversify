import {
  assetHistory,
  buildPortfolio,
  CASH,
  CHAINS,
  type ChainKey,
  identifyAssets,
  NATIVE,
  normalizeAsset,
  type Portfolio,
  type PortfolioAssetHistory,
  type PortfolioInput,
  type PortfolioMode,
  type PortfolioTrade,
  type Token,
  toFloat,
  tokenKey,
  type TokenPrices,
} from "@diversify/shared";
import type { App } from "../app.ts";
import { PriceDaysStore } from "../db/price-days-store.ts";
import { NOT_CONVERSION, type Store } from "../db/store.ts";
import { isStable, WRAPPED_NATIVE } from "./prices.ts";

/** Gathers what the portfolio is computed from (packages/shared/src/portfolio.ts): the confirmed buys and the prices. Reads only. */

interface BuyRow {
  kind: "auto_buy" | "manual_buy";
  created_at: string;
  strategy_id: string | null;
  wallet_id: string;
  chain: ChainKey;
  asset_in: string;
  asset_out: string;
  amount_in: string;
  actual_out: string | null;
  usd_value: number | null;
  fee_usd: number | null;
  cash: number;
}

const A_PURCHASE = `AND kind IN ('auto_buy','manual_buy') AND asset_out IS NOT NULL AND ${NOT_CONVERSION}`;

function countBuys(store: Store): Portfolio["buys"] {
  const rows = store.db.prepare(`SELECT mode, COUNT(*) AS n FROM executions WHERE status = 'confirmed' ${A_PURCHASE} GROUP BY mode`).all();
  const of = (mode: PortfolioMode) => Number(rows.find((r) => r.mode === mode)?.n ?? 0);
  return { live: of("live"), paper: of("paper") };
}

/** A chain's coin and its wrapped token are one asset: a basket buys SOL as wSOL, and it is sold as SOL. */
const heldAs = (chain: ChainKey, asset: string) => (asset === NATIVE ? (WRAPPED_NATIVE[chain] ?? NATIVE) : normalizeAsset(chain, asset));
const isCoin = (chain: ChainKey, address: string) => address === NATIVE || address === WRAPPED_NATIVE[chain];

/** Units of an amount of a token; 0 when the token is not in the catalog (its decimals are unknown). */
function units(store: Store, chain: ChainKey, asset: string, amount: string | null): number {
  const decimals = isCoin(chain, asset) ? CHAINS[chain].nativeDecimals : store.getToken(chain, asset)?.decimals;
  return decimals === undefined || amount === null ? 0 : toFloat(BigInt(amount), decimals);
}

function readTrades(store: Store, mode: PortfolioMode): PortfolioTrade[] {
  const rows = store.db
    .prepare(
      `SELECT kind, created_at, strategy_id, wallet_id, chain, asset_in, asset_out, amount_in, actual_out, usd_value, fee_usd,
         COALESCE(json_extract(params, '$.cash'), 0) AS cash
       FROM executions WHERE status = 'confirmed' AND mode = ? ${A_PURCHASE}`,
    )
    .all(mode) as unknown as BuyRow[];
  const bought = rows.map((r): PortfolioTrade => {
    const base = { at: r.created_at, strategyId: r.strategy_id, walletId: r.wallet_id, chain: r.chain, usd: r.usd_value, feeUsd: r.fee_usd ?? 0 };
    // The stablecoin share of a strategy, turned into the stablecoin it keeps: money kept, not an asset bought.
    if (r.cash) return { ...base, address: CASH, quantity: r.usd_value ?? 0, sold: null };
    const byHand = r.kind === "manual_buy";
    const address = heldAs(r.chain, r.asset_out);
    const given = heldAs(r.chain, r.asset_in);
    return {
      ...base,
      // Turned back into dollars by hand: a sale. A strategy buys a stablecoin only when its basket lists one.
      address: byHand && isStable(r.chain, address) ? null : address,
      quantity: units(store, r.chain, address, r.actual_out),
      // A strategy spends its pot, never what it bought before.
      sold: byHand ? { address: given, quantity: units(store, r.chain, given, r.amount_in) } : null,
    };
  });
  return [...bought, ...keptCash(store, mode)];
}

/** What batches kept in stablecoins as they were. A batch has no mode of its own (Store.cashKeptUsdSince): one without trades is real. */
function keptCash(store: Store, mode: PortfolioMode): PortfolioTrade[] {
  return store.db
    .prepare(
      `SELECT b.created_at, b.strategy_id, s.wallet_id, s.chain, json_extract(b.plan, '$.cashKeptUsd') AS usd
       FROM batches b JOIN strategies s ON s.id = b.strategy_id
       WHERE json_extract(b.plan, '$.cashKeptUsd') > 0
         AND ? = CASE WHEN EXISTS (SELECT 1 FROM executions x WHERE x.batch_id = b.id AND x.mode = 'live')
           OR NOT EXISTS (SELECT 1 FROM executions x WHERE x.batch_id = b.id) THEN 'live' ELSE 'paper' END`,
    )
    .all(mode)
    .map((r) => ({
      at: String(r.created_at),
      strategyId: String(r.strategy_id),
      walletId: String(r.wallet_id),
      chain: r.chain as ChainKey,
      address: CASH,
      quantity: Number(r.usd),
      usd: Number(r.usd),
      feeUsd: 0,
      sold: null,
    }));
}

function gather(app: Pick<App, "store" | "prices">, mode: PortfolioMode): PortfolioInput {
  const { store } = app;
  const trades = readTrades(store, mode);
  const history = new PriceDaysStore(store);
  const prices = new Map<string, TokenPrices>();
  const symbols = new Map<string, string>();
  const tokens: Token[] = [];
  for (const { chain, address } of trades) {
    if (address === null || address === CASH || prices.has(tokenKey(chain, address))) continue;
    const key = tokenKey(chain, address);
    const token = store.getToken(chain, address);
    if (token) tokens.push(token);
    symbols.set(key, isCoin(chain, address) ? CHAINS[chain].nativeSymbol : (token?.symbol ?? `${address.slice(0, 6)}…`));
    prices.set(key, { now: app.prices.storedPriceUsd(chain, address), days: history.days({ chain, address }), stable: isStable(chain, address) });
  }
  const assets = identifyAssets(tokens);
  // A wrapped coin is shown as the coin it is.
  for (const { chain, address } of tokens) {
    const known = isCoin(chain, address) ? assets.get(tokenKey(chain, address)) : undefined;
    if (known) assets.set(tokenKey(chain, address), { ...known, symbol: CHAINS[chain].nativeSymbol });
  }
  return { now: Date.now(), trades, assets, symbols, prices };
}

const modeOf = (buys: Portfolio["buys"], asked: PortfolioMode | undefined): PortfolioMode => asked ?? (buys.live > 0 ? "live" : "paper");

export function portfolio(app: Pick<App, "store" | "prices">, opts: { mode?: PortfolioMode | undefined; strategyId?: string | undefined }): Portfolio {
  const buys = countBuys(app.store);
  const mode = modeOf(buys, opts.mode);
  const input = gather(app, mode);
  const used = new Set(input.trades.map((t) => t.strategyId));
  return {
    generatedAt: new Date(input.now).toISOString(),
    mode,
    buys,
    strategies: app.store
      .listStrategies()
      .filter((s) => used.has(s.id))
      .map((s) => ({ id: s.id, name: s.name, archived: s.lifecycle === "archived" })),
    ...buildPortfolio(input, { strategyId: opts.strategyId }),
  };
}

export function portfolioAsset(
  app: Pick<App, "store" | "prices">,
  opts: { id: string; mode?: PortfolioMode | undefined; strategyId?: string | undefined },
): PortfolioAssetHistory {
  return assetHistory(gather(app, modeOf(countBuys(app.store), opts.mode)), opts.id, opts.strategyId);
}
