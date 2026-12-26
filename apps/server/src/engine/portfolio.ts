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
  type PortfolioGroupBy,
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
import { CONFIRMED_BUYS, NOT_CONVERSION, type Store } from "../db/store.ts";
import { isStable, WRAPPED_NATIVE } from "../chains/coins.ts";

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

const PURCHASES = `${CONFIRMED_BUYS} AND asset_out IS NOT NULL AND ${NOT_CONVERSION}`;

/** Who bought in which mode, from one read of the purchases. The kept stablecoin share counts too: a strategy that only kept money so far is real all the same. */
function countBuys(store: Store): { buys: Portfolio["buys"]; modes: Map<string, PortfolioMode>; kept: KeptCash } {
  const buys = { live: 0, paper: 0 };
  const modes = new Map<string, PortfolioMode>();
  const note = (id: unknown, mode: PortfolioMode) => {
    if (typeof id === "string" && modes.get(id) !== "live") modes.set(id, mode);
  };
  const rows = store.db.prepare(`SELECT strategy_id AS id, mode, COUNT(*) AS n FROM ${PURCHASES} GROUP BY strategy_id, mode`).all();
  for (const r of rows) {
    const mode = r.mode === "live" ? "live" : "paper";
    buys[mode] += Number(r.n);
    note(r.id, mode);
  }
  const kept = keptCash(store);
  for (const mode of ["live", "paper"] as const) {
    buys[mode] += kept[mode].length;
    for (const t of kept[mode]) note(t.strategyId, mode);
  }
  return { buys, modes, kept };
}

/** A chain's coin and its wrapped token are one asset: a basket buys SOL as wSOL, and it is sold as SOL. */
const heldAs = (chain: ChainKey, asset: string) => (asset === NATIVE ? (WRAPPED_NATIVE[chain] ?? NATIVE) : normalizeAsset(chain, asset));
const isCoin = (chain: ChainKey, address: string) => address === NATIVE || address === WRAPPED_NATIVE[chain];

/** Each token is read from the catalog once, however many trades it has: years of them must not hold up the server's other work. */
function tokenReader(store: Store): (chain: ChainKey, address: string) => Token | null {
  const read = new Map<string, Token | null>();
  return (chain, address) => {
    const key = tokenKey(chain, address);
    const known = read.get(key);
    if (known !== undefined) return known;
    const token = store.getToken(chain, address) ?? null;
    read.set(key, token);
    return token;
  };
}

function readTrades(store: Store, mode: PortfolioMode, tokenOf: ReturnType<typeof tokenReader>): PortfolioTrade[] {
  /** 0 when the token is not in the catalog: its decimals are unknown. */
  const units = (chain: ChainKey, asset: string, amount: string | null): number => {
    const decimals = isCoin(chain, asset) ? CHAINS[chain].nativeDecimals : tokenOf(chain, asset)?.decimals;
    return decimals === undefined || amount === null ? 0 : toFloat(BigInt(amount), decimals);
  };
  // The order is part of the answer: trades of one moment are counted in it, and an asset is named after its first token here. It is the
  // one the index on status gave before the purchases had their own.
  const rows = store.db
    .prepare(
      `SELECT kind, created_at, strategy_id, wallet_id, chain, asset_in, asset_out, amount_in, actual_out, usd_value, fee_usd,
         COALESCE(json_extract(params, '$.cash'), 0) AS cash
       FROM ${PURCHASES} AND mode = ? ORDER BY next_attempt_at, rowid`,
    )
    .all(mode) as unknown as BuyRow[];
  return rows.map((r): PortfolioTrade => {
    const base = { at: r.created_at, strategyId: r.strategy_id, walletId: r.wallet_id, chain: r.chain, usd: r.usd_value, feeUsd: r.fee_usd ?? 0 };
    // The stablecoin share of a strategy, turned into the stablecoin it keeps: money kept, not an asset bought.
    if (r.cash) return { ...base, address: CASH, quantity: r.usd_value ?? 0, sold: null };
    const byHand = r.kind === "manual_buy";
    const address = heldAs(r.chain, r.asset_out);
    const given = heldAs(r.chain, r.asset_in);
    const quantity = units(r.chain, address, r.actual_out);
    const sale = byHand && isStable(r.chain, address);
    return {
      ...base,
      // usd_value is what was given at its market price; a sale is worth the dollars that came back.
      usd: sale && quantity > 0 ? quantity : r.usd_value,
      // Turned back into dollars by hand: a sale. A strategy buys a stablecoin only when its basket lists one.
      address: sale ? null : address,
      quantity,
      // A strategy spends its pot, never what it bought before.
      sold: byHand ? { address: given, quantity: units(r.chain, given, r.amount_in), stable: isStable(r.chain, given) } : null,
    };
  });
}

type KeptCash = Record<PortfolioMode, PortfolioTrade[]>;

/** What batches kept in stablecoins as they were. A batch has no mode of its own (Store.cashKeptUsdSince): one without trades is real. It
 *  stays in the wallet of the lane that kept it. Read once for both modes: it opens the plan of every batch. */
function keptCash(store: Store): KeptCash {
  const kept: KeptCash = { live: [], paper: [] };
  const rows = store.db
    .prepare(
      `SELECT b.created_at, b.strategy_id, COALESCE(l.wallet_id, s.wallet_id) AS wallet_id, COALESCE(json_extract(b.plan, '$.lane'), s.chain) AS chain,
         json_extract(b.plan, '$.cashKeptUsd') AS usd,
         CASE WHEN EXISTS (SELECT 1 FROM executions x WHERE x.batch_id = b.id AND x.mode = 'live')
           OR NOT EXISTS (SELECT 1 FROM executions x WHERE x.batch_id = b.id) THEN 'live' ELSE 'paper' END AS mode
       FROM batches b JOIN strategies s ON s.id = b.strategy_id
         LEFT JOIN strategy_lanes l ON l.strategy_id = s.id AND l.chain = json_extract(b.plan, '$.lane')
       WHERE json_extract(b.plan, '$.cashKeptUsd') > 0`,
    )
    .all();
  for (const r of rows)
    kept[r.mode as PortfolioMode].push({
      at: String(r.created_at),
      strategyId: String(r.strategy_id),
      walletId: String(r.wallet_id),
      chain: r.chain as ChainKey,
      address: CASH,
      quantity: Number(r.usd),
      usd: Number(r.usd),
      feeUsd: 0,
      sold: null,
    });
  return kept;
}

function gather(app: Pick<App, "store" | "prices">, mode: PortfolioMode, kept: KeptCash = keptCash(app.store)): PortfolioInput {
  const { store } = app;
  const tokenOf = tokenReader(store);
  const trades = [...readTrades(store, mode, tokenOf), ...kept[mode]];
  const history = new PriceDaysStore(store);
  const prices = new Map<string, TokenPrices>();
  const symbols = new Map<string, string>();
  const tokens: Token[] = [];
  for (const { chain, address } of trades) {
    if (address === null || address === CASH || prices.has(tokenKey(chain, address))) continue;
    const key = tokenKey(chain, address);
    const token = tokenOf(chain, address);
    if (token) tokens.push(token);
    symbols.set(key, isCoin(chain, address) ? CHAINS[chain].nativeSymbol : (token?.symbol ?? `${address.slice(0, 6)}…`));
    const last = app.prices.storedPrice(chain, address);
    prices.set(key, {
      now: last?.usd ?? null,
      old: last?.old ?? false,
      indirect: last !== null && last.basis !== "market",
      days: history.days({ chain, address }),
      stable: isStable(chain, address),
    });
  }
  const assets = identifyAssets(tokens);
  // A wrapped coin is shown as the coin it is.
  for (const { chain, address } of tokens) {
    const known = isCoin(chain, address) ? assets.get(tokenKey(chain, address)) : undefined;
    if (known) assets.set(tokenKey(chain, address), { ...known, symbol: CHAINS[chain].nativeSymbol });
  }
  return { now: Date.now(), trades, assets, symbols, prices };
}

const usualMode = (buys: Portfolio["buys"]): PortfolioMode => (buys.live > 0 ? "live" : "paper");

/**
 * The one mode everything is counted in when nobody asked for another: real trades when there are any. And the mode of each strategy's own
 * results: real once it bought anything real, else test. A strategy that bought nothing is absent.
 */
export function portfolioModes(store: Store): { usual: PortfolioMode; of: ReadonlyMap<string, PortfolioMode> } {
  const { buys, modes } = countBuys(store);
  return { usual: usualMode(buys), of: modes };
}

interface Scope {
  mode?: PortfolioMode | undefined;
  strategyId?: string | undefined;
}

/** A strategy asked for without a mode is shown in its own: it may have made only test trades beside others' real ones. */
const modeAskedFor = ({ mode, strategyId }: Scope, { buys, modes }: ReturnType<typeof countBuys>): PortfolioMode =>
  mode ?? (strategyId ? modes.get(strategyId) : undefined) ?? usualMode(buys);

/**
 * What was bought since a moment and what it is worth now, by the same model as the portfolio page: every profit the API gives comes
 * from here, so two answers can't disagree.
 */
export function boughtSince(app: Pick<App, "store" | "prices">, mode: PortfolioMode, since: string): Pick<Portfolio, "assets" | "positions" | "skipped"> {
  return buildPortfolio(gather(app, mode), { since });
}

export function portfolio(app: Pick<App, "store" | "prices">, opts: Scope & { groupBy?: PortfolioGroupBy | undefined; days?: number | undefined }): Portfolio {
  const counted = countBuys(app.store);
  const mode = modeAskedFor(opts, counted);
  const input = gather(app, mode, counted.kept);
  const used = new Set(input.trades.map((t) => t.strategyId));
  return {
    generatedAt: new Date(input.now).toISOString(),
    mode,
    buys: counted.buys,
    strategies: app.store
      .strategyRecords()
      .filter((s) => used.has(s.id))
      .map((s) => ({ id: s.id, name: s.name, archived: s.lifecycle === "archived", ...(s.removedAt ? { removed: true } : {}) })),
    ...buildPortfolio(input, { strategyId: opts.strategyId }, opts.groupBy ? { groupBy: opts.groupBy, days: opts.days ?? null } : null),
  };
}

export function portfolioAsset(app: Pick<App, "store" | "prices">, opts: Scope & { id: string }): PortfolioAssetHistory {
  const counted = opts.mode ? null : countBuys(app.store);
  return assetHistory(gather(app, counted ? modeAskedFor(opts, counted) : opts.mode!, counted?.kept), opts.id, opts.strategyId);
}
