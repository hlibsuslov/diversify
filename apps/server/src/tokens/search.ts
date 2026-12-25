import {
  asciiLower,
  CHAINS,
  ChainKey,
  companyTickersByTier,
  lookalikeKeys,
  MatchTier,
  MIN_CONTAINS,
  normalizeHeld,
  pinnedTokenKeys,
  searchText,
  OWNER_PICKED_STOCK_PROVIDERS,
  TRUSTED_RANK_MAX,
  TRUSTED_STOCK_PROVIDERS,
  TrustTier,
  WORD_SEPARATORS,
  WRAPPED_NATIVE,
} from "@diversify/shared";
import { STABLECOINS } from "../chains/coins.ts";

/** A piece of SQL with its `?` arguments in order. The text is fixed or built from placeholders only, never from request input. */
export interface SqlPart {
  sql: string;
  args: (string | number)[];
}

const marks = (n: number) => Array.from({ length: n }, () => "?").join(", ");

/**
 * The trusted universe (TokenQuery.trusted): rank within TRUSTED_RANK_MAX, or a stock from a trusted issuer that is not halted.
 * A token of an issuer the owner picks by name (OWNER_PICKED_STOCK_PROVIDERS) is never in it, whatever CoinGecko ranks it: SpaceX by
 * Backpack was 802nd on 2026-12-25. Never NULL, so `NOT` of it is exactly everything else (TokenQuery.untrusted).
 */
/** OWNER_PICKED_COINGECKO_ID in SQL: a row ranked before the rank sync knew the issuer (store.setTokenRanks) keeps its rank until the next one. */
const NOT_OWNER_PICKED_ID = "COALESCE(coingecko_id, '') NOT LIKE '%-backpack-securities'";

export function trustedCondition(): SqlPart {
  return {
    sql: `COALESCE((mcap_rank <= ? AND COALESCE(json_extract(stock, '$.provider'), '') NOT IN (${marks(OWNER_PICKED_STOCK_PROVIDERS.length)}) AND ${NOT_OWNER_PICKED_ID}) OR (asset_class = 'stock' AND json_extract(stock, '$.provider') IN (${marks(TRUSTED_STOCK_PROVIDERS.length)}) AND COALESCE(json_extract(stock, '$.halted'), 0) = 0), 0)`,
    args: [TRUSTED_RANK_MAX, ...OWNER_PICKED_STOCK_PROVIDERS, ...TRUSTED_STOCK_PROVIDERS],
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
  const exactCompany = tickerIn(companies.get(MatchTier.exact));
  const namePrefix = tickerIn(companies.get(MatchTier.namePrefix));
  const wordPrefix = tickerIn(companies.get(MatchTier.wordPrefix));
  const contains = q.length >= MIN_CONTAINS ? `(symbol ${LIKE} OR name ${LIKE})` : "0";
  return {
    sql: `CASE
      WHEN ${native.sql} THEN ${MatchTier.coin}
      WHEN address = ? OR lower(symbol) = ? OR lower(json_extract(stock, '$.ticker')) = ? OR ${exactCompany.sql} THEN ${MatchTier.exact}
      WHEN lower(name) = ? THEN ${MatchTier.exactName}
      WHEN symbol ${LIKE} OR json_extract(stock, '$.ticker') ${LIKE} THEN ${MatchTier.symbolPrefix}
      WHEN name ${LIKE} OR ${namePrefix.sql} THEN ${MatchTier.namePrefix}
      WHEN ${NAME_WORDS} ${LIKE} OR ${wordPrefix.sql} THEN ${MatchTier.wordPrefix}
      WHEN ${contains} THEN ${MatchTier.contains}
    END`,
    args: [
      ...native.args,
      exactAddress(text),
      q,
      q,
      ...exactCompany.args,
      q,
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

/**
 * A cheap test every token matchTierSql places passes (a superset of it), run first so only those tokens are scored: the address,
 * the coin, the companies the search names, and the text inside the symbol, ticker or name. A search shorter than three characters
 * only matches at the start of the symbol, ticker, name or one of its words, so it tests those starts instead.
 */
export function matchFilterSql(text: string): SqlPart {
  const q = searchText(text);
  const like = likeText(q);
  const company = tickerIn([...companyTickersByTier(text).values()].flat());
  const natives = ChainKey.options.flatMap((c) => {
    const wrapped = WRAPPED_NATIVE[c];
    return wrapped && asciiLower(CHAINS[c].nativeSymbol) === q ? [{ chain: c, address: wrapped.address }] : [];
  });
  const starts = [" ", ...WORD_SEPARATORS];
  // A search with a space or separator in it can match a word start the plain name doesn't show ("foo bar" in "Foo(Bar)").
  const spaced = starts.some((c) => q.includes(c));
  const short = q.length < MIN_CONTAINS;
  const ticker = `(asset_class = 'stock' AND json_extract(stock, '$.ticker') ${LIKE})`;
  const parts: SqlPart[] = [
    { sql: "address = ?", args: [exactAddress(text)] },
    ...natives.map((n) => ({ sql: "(chain = ? AND address = ?)", args: [n.chain, n.address] })),
    company,
    ...(short
      ? [{ sql: `symbol ${LIKE}`, args: [`${like}%`] }, { sql: ticker, args: [`${like}%`] }, { sql: `name ${LIKE}`, args: [`${like}%`] }, wordStart(q, starts)]
      : [
          { sql: `symbol ${LIKE}`, args: [`%${like}%`] },
          { sql: ticker, args: [`%${like}%`] },
          { sql: `name ${LIKE}`, args: [`%${like}%`] },
        ]),
    ...(spaced ? [{ sql: `${NAME_WORDS} ${LIKE}`, args: [`% ${like}%`] }] : []),
  ];
  return { sql: `(${parts.map((p) => p.sql).join(" OR ")})`, args: parts.flatMap((p) => p.args) };
}

/**
 * A name with a word starting with q, for a short search: one GLOB with the word starts as a character class (case folded by hand,
 * GLOB minds case) instead of a LIKE per separator. Letters and digits only; anything else takes the LIKE per separator.
 */
function wordStart(q: string, starts: readonly string[]): SqlPart {
  if (/^[a-z0-9]+$/.test(q)) {
    const cls = `[${starts.filter((c) => c !== "-").join("")}-]`;
    const text = [...q].map((c) => (/[a-z]/.test(c) ? `[${c}${c.toUpperCase()}]` : c)).join("");
    return { sql: "name GLOB ?", args: [`*${cls}${text}*`] };
  }
  return { sql: `(${starts.map(() => `name ${LIKE}`).join(" OR ")})`, args: starts.map((c) => `%${likeText(c)}${likeText(q)}%`) };
}

/** The search as an address the catalog keys: EVM addresses are stored in lower case, Solana mints as they are. */
export const exactAddress = (text: string): string => (/^0x/i.test(text.trim()) ? text.trim().toLowerCase() : text.trim());

/** Who vouches for each token (TrustTier in token-rank.ts): issuer list, a rank or CoinGecko id, or pinned in code; a list; nothing. */
export function trustTierSql(): SqlPart {
  const pinned = pinnedTokenKeys();
  const refused = lookalikeKeys();
  return {
    sql: `CASE
      WHEN (chain || ':' || address) IN (${marks(refused.length)}) THEN ${TrustTier.unverified}
      WHEN (asset_class = 'stock' AND json_extract(stock, '$.provider') IS NOT NULL AND COALESCE(json_extract(stock, '$.halted'), 0) = 0)
        OR ((mcap_rank IS NOT NULL OR coingecko_id IS NOT NULL) AND ${NOT_OWNER_PICKED_ID}) OR (chain || ':' || address) IN (${marks(pinned.length)}) THEN ${TrustTier.vouched}
      WHEN verified = 1 OR favorite = 1 THEN ${TrustTier.listed}
      ELSE ${TrustTier.unverified}
    END`,
    args: [...refused, ...pinned],
  };
}

/** 0 for a token the caller holds (TokenQuery.held), 1 for the rest. */
export function heldSql(held: readonly string[] | undefined): SqlPart {
  const keys = (held ?? []).map(normalizeHeld);
  return keys.length ? { sql: `CASE WHEN (chain || ':' || address) IN (${marks(keys.length)}) THEN 0 ELSE 1 END`, args: keys } : { sql: "1", args: [] };
}
