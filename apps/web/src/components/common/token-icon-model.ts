import { NATIVE, tickerInitials, type ChainKey } from "@diversify/shared";

/**
 * Where a token's icon comes from. The server resolves it from trusted sources, caches it and draws a placeholder when it has none,
 * so the browser only ever talks to its own origin and never to a logo host.
 */
export const serverIconUrl = (chain: ChainKey, asset: string) => `/api/icons/${chain}/${asset === NATIVE ? NATIVE : encodeURIComponent(asset)}`;

/** The placeholder shown while the icon loads, and when it cannot: the same letters the server draws on its own. */
export const iconInitials = (symbol: string | null | undefined) => tickerInitials(symbol ?? "");

/**
 * The symbol a bundled mark may be looked up by when the server has no icon (it cannot be reached, or the answer failed).
 * Only a chain's coin: its symbol comes from the chain's own configuration. A token's symbol is whatever its list says, and any
 * token can call itself USDC, so a token never gets another asset's mark by its name.
 */
export const markSymbol = (asset: string, symbol: string | null | undefined) => (asset === NATIVE ? symbol?.trim() || null : null);
