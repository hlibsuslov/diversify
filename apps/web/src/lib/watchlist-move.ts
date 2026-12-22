import { ChainKey, readStored, type KeyValueStorage, type Watchlist, type WatchToken } from "@diversify/shared";

/** Where the watchlist was kept before it moved to the server. */
export const OLD_WATCHLIST_KEY = "diversify-home-watchlist";

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;

/** The tokens in a browser's old list; what is not a token is left out, damaged text is an empty list. */
export function parseOldWatchlist(text: string | null): WatchToken[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text ?? "null");
  } catch {
    return [];
  }
  if (!isRecord(raw) || !Array.isArray(raw.tokens)) return [];
  return (raw.tokens as unknown[]).flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.address !== "string") return [];
    const chain = ChainKey.safeParse(entry.chain);
    return chain.success && entry.address.length >= 20 && entry.address.length <= 120 ? [{ chain: chain.data, address: entry.address }] : [];
  });
}

/**
 * The server's watchlist, after handing it the list this browser kept (once: the browser's copy goes only when the server's answer
 * is in, so a failure leaves it for the next time).
 */
export async function loadWatchlist(
  storage: () => KeyValueStorage,
  server: { get: () => Promise<Watchlist>; add: (tokens: WatchToken[]) => Promise<Watchlist> },
): Promise<Watchlist> {
  let text: string | null = null;
  try {
    text = readStored(storage(), OLD_WATCHLIST_KEY);
  } catch {
    /* storage blocked: nothing was kept there */
  }
  const old = parseOldWatchlist(text);
  if (old.length === 0) return server.get();
  const list = await server.add(old);
  try {
    // Another tab may have changed it meanwhile (an older version of the panel): then it is sent again next time.
    if (storage().getItem(OLD_WATCHLIST_KEY) === text) storage().removeItem(OLD_WATCHLIST_KEY);
  } catch {
    /* sent again next time, which changes nothing */
  }
  return list;
}
