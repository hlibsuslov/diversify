import {
  asciiLower,
  CHAINS,
  ChainKey,
  companyTickersByTier,
  MatchTier,
  MIN_CONTAINS,
  normalizeHeld,
  pinnedTokenKeys,
  searchText,
  TRUSTED_RANK_MAX,
  TRUSTED_STOCK_PROVIDERS,
  TrustTier,
  WORD_SEPARATORS,
  WRAPPED_NATIVE,
} from "@diversify/shared";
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
  parts.push("EXISTS (SELECT 1 FROM json_each(t.tags) WHERE value = 'stablecoin')");
  return { sql: `(${parts.join(" OR ")})`, args };
}

/** LIKE text matched literally: `\` escapes its own wildcards. */
const likeText = (text: string) => text.replace(/[\\%_]/g, "\\$&");
const LIKE = "LIKE ? ESCAPE '\\'";

/** The name with WORD_SEPARATORS as spaces and a leading space, as token-rank.ts's word-prefix match reads it. */
const NAME_WORDS = WORD_SEPARATORS.reduce((sql, sep) => `REPLACE(${sql}, '${sep}', ' ')`, "(' ' || lower(name))");

const STOCK_TICKER = "UPPER(json_extract(stock, '$.ticker'))";
const tickerIn = (tickers: readonly string[] | undefined): SqlPart =>
  tickers?.length ? { sql: `(asset_class = 'stock' AND ${STOCK_TICKER} IN (${marks(tickers.length)}))`, args: [...tickers] } : { sql: "0", args: [] };

/**
 * How closely each token matches a free-text search (MatchTier in packages/shared/src/token-rank.ts, which this mirrors): its
 * address, the chain's coin as its wrapped token ("bnb" is WBNB), an exact symbol or stock ticker; an exact name or the company a
 * stock is of ("nvidia"); symbol or ticker prefix; name or company prefix; the start of a word of either; a substring from three
 * characters. NULL when it doesn't match.
 */
export function matchTierSql(text: string): SqlPart {
  const q = searchText(text);
  const like = likeText(q);
  const companies = companyTickersByTier(text);
  const natives = ChainKey.options.flatMap((c) => {
    const wrapped = WRAPPED_NATIVE[c];
    return wrapped && asciiLower(CHAINS[c].nativeSymbol) === q ? [{ chain: c, address: wrapped.address }] : [];
  });
  const native: SqlPart = natives.length
    ? { sql: `(${natives.map(() => "(chain = ? AND address = ?)").join(" OR ")})`, args: natives.flatMap((n) => [n.chain, n.address]) }
    : { sql: "0", args: [] };
  const exactName = tickerIn(companies.get(MatchTier.exactName));
  const namePrefix = tickerIn(companies.get(MatchTier.namePrefix));
  const wordPrefix = tickerIn(companies.get(MatchTier.wordPrefix));
  const contains = q.length >= MIN_CONTAINS ? `(symbol ${LIKE} OR name ${LIKE})` : "0";
  return {
    sql: `CASE
      WHEN address = ? OR ${native.sql} OR lower(symbol) = ? OR lower(json_extract(stock, '$.ticker')) = ? THEN ${MatchTier.exact}
      WHEN lower(name) = ? OR ${exactName.sql} THEN ${MatchTier.exactName}
      WHEN symbol ${LIKE} OR json_extract(stock, '$.ticker') ${LIKE} THEN ${MatchTier.symbolPrefix}
      WHEN name ${LIKE} OR ${namePrefix.sql} THEN ${MatchTier.namePrefix}
      WHEN ${NAME_WORDS} ${LIKE} OR ${wordPrefix.sql} THEN ${MatchTier.wordPrefix}
      WHEN ${contains} THEN ${MatchTier.contains}
    END`,
    args: [
      exactAddress(text),
      ...native.args,
      q,
      q,
      q,
      ...exactName.args,
      `${like}%`,
      `${like}%`,
      `${like}%`,
      ...namePrefix.args,
      `% ${like}%`,
      ...wordPrefix.args,
      ...(q.length >= MIN_CONTAINS ? [`%${like}%`, `%${like}%`] : []),
    ],
  };
}

/** The search as an address the catalog keys: EVM addresses are stored in lower case, Solana mints as they are. */
export const exactAddress = (text: string): string => (text.trim().startsWith("0x") ? text.trim().toLowerCase() : text.trim());

/** Who vouches for each token (TrustTier in token-rank.ts): issuer list, a rank or CoinGecko id, or pinned in code; a list; nothing. */
export function trustTierSql(): SqlPart {
  const pinned = pinnedTokenKeys();
  return {
    sql: `CASE
      WHEN (asset_class = 'stock' AND json_extract(stock, '$.provider') IS NOT NULL AND COALESCE(json_extract(stock, '$.halted'), 0) = 0)
        OR mcap_rank IS NOT NULL OR coingecko_id IS NOT NULL OR (chain || ':' || address) IN (${marks(pinned.length)}) THEN ${TrustTier.vouched}
      WHEN verified = 1 OR favorite = 1 THEN ${TrustTier.listed}
      ELSE ${TrustTier.unverified}
    END`,
    args: pinned,
  };
}

/** 0 for a token the caller holds (TokenQuery.held), 1 for the rest. */
export function heldSql(held: readonly string[] | undefined): SqlPart {
  const keys = (held ?? []).map(normalizeHeld);
  return keys.length ? { sql: `CASE WHEN (chain || ':' || address) IN (${marks(keys.length)}) THEN 0 ELSE 1 END`, args: keys } : { sql: "1", args: [] };
}
