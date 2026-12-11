import { CHAINS, ChainKey, stockTickersFor, TRUSTED_RANK_MAX, TRUSTED_STOCK_PROVIDERS, WRAPPED_NATIVE } from "@diversify/shared";
import { STABLECOINS } from "../engine/prices.ts";

/** A piece of SQL with its `?` arguments in order. The text is fixed or built from placeholders only, never from request input. */
export interface SqlPart {
  sql: string;
  args: (string | number)[];
}

const marks = (n: number) => Array.from({ length: n }, () => "?").join(", ");

/**
 * The trusted universe (TokenQuery.trusted): rank within TRUSTED_RANK_MAX, or a stock from a trusted issuer that is not halted.
 * Never NULL, so `NOT` of it is exactly everything else (TokenQuery.untrusted).
 */
export function trustedCondition(): SqlPart {
  return {
    sql: `COALESCE(mcap_rank <= ? OR (asset_class = 'stock' AND json_extract(stock, '$.provider') IN (${marks(TRUSTED_STOCK_PROVIDERS.length)}) AND COALESCE(json_extract(stock, '$.halted'), 0) = 0), 0)`,
    args: [TRUSTED_RANK_MAX, ...TRUSTED_STOCK_PROVIDERS],
  };
}

/** Dollar stablecoins (TokenQuery.stablecoin): the ones the engine prices at $1, and tokens a list tags "stablecoin". */
export function stablecoinCondition(chain: ChainKey | undefined): SqlPart {
  const parts: string[] = [];
  const args: string[] = [];
  for (const [c, addresses] of Object.entries(STABLECOINS)) {
    if (!addresses?.length || (chain && c !== chain)) continue;
    parts.push(`(chain = ? AND address IN (${marks(addresses.length)}))`);
    args.push(c, ...addresses);
  }
  parts.push("EXISTS (SELECT 1 FROM json_each(tokens.tags) WHERE value = 'stablecoin')");
  return { sql: `(${parts.join(" OR ")})`, args };
}

export interface TokenSearch {
  /** Which tokens match. */
  where: SqlPart;
  /** How closely each one matches, 0 best: the first key of the picker order (TokenQuery.relevance). */
  tier: SqlPart;
}

/**
 * A free-text search over the catalog. A token matches by symbol or name (substring), by exact address, as a stock whose
 * underlying ticker the text names (the ticker itself or a company name: "nvidia" finds NVDA from every issuer), or as the
 * wrapped token of the chain's coin when the text is the coin's symbol ("bnb" finds WBNB).
 *
 * Tiers: 0 the coin's wrapped token, 1 an exact symbol or a named stock, 2 a symbol or name that starts with the text, 3 the rest.
 */
export function tokenSearch(text: string, chain: ChainKey | undefined): TokenSearch {
  const plain = text.replace(/[%_]/g, "");
  const address = text.startsWith("0x") ? text.toLowerCase() : text;
  const tickers = stockTickersFor(text);
  const coin = text.toLowerCase();
  const natives = (chain ? [chain] : ChainKey.options).flatMap((c) => {
    const wrapped = WRAPPED_NATIVE[c];
    return wrapped && CHAINS[c].nativeSymbol.toLowerCase() === coin ? [{ chain: c, address: wrapped.address }] : [];
  });

  const ticker: SqlPart = tickers.length
    ? { sql: `(asset_class = 'stock' AND UPPER(json_extract(stock, '$.ticker')) IN (${marks(tickers.length)}))`, args: tickers }
    : { sql: "0", args: [] };
  const native: SqlPart = natives.length
    ? { sql: `(${natives.map(() => "(chain = ? AND address = ?)").join(" OR ")})`, args: natives.flatMap((n) => [n.chain, n.address]) }
    : { sql: "0", args: [] };

  return {
    where: {
      sql: `(symbol LIKE ? OR name LIKE ? OR address = ? OR ${ticker.sql} OR ${native.sql})`,
      args: [`%${plain}%`, `%${plain}%`, address, ...ticker.args, ...native.args],
    },
    tier: {
      sql: `CASE WHEN ${native.sql} THEN 0 WHEN symbol = ? COLLATE NOCASE OR ${ticker.sql} THEN 1 WHEN symbol LIKE ? OR name LIKE ? THEN 2 ELSE 3 END`,
      args: [...native.args, plain, ...ticker.args, `${plain}%`, `${plain}%`],
    },
  };
}
