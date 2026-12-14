import { isRpcUrl, type ChainKey } from "@diversify/shared";
import type { ProviderItem, ProviderUpdate } from "@/hooks/use-providers";

/** The most RPC endpoints the server keeps per chain. */
export const MAX_RPC = 5;
/** The server's limits on one value: an RPC URL is 8 to 500 characters, a key up to 200. */
const MIN_URL = 8;
const MAX_URL = 500;
export const MAX_KEY = 200;

export type DraftError = "tooMany" | "invalidUrl" | "keyTooLong";

export const chainOf = (id: string): ChainKey | null => (id.startsWith("rpc:") ? (id.slice("rpc:".length) as ChainKey) : null);

/** The lines of a text box, trimmed, without the empty ones. */
export const splitLines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

const validUrl = (url: string) => url.length >= MIN_URL && url.length <= MAX_URL && isRpcUrl(url);

/** What was typed for an item, checked before it is sent: the URLs of an RPC list, or the one key. Nothing typed gives no values and no error. */
export function parseDraft(kind: ProviderItem["kind"], text: string): { values: string[]; error: DraftError | null } {
  if (kind === "key") {
    const key = text.trim();
    return { values: key ? [key] : [], error: key.length > MAX_KEY ? "keyTooLong" : null };
  }
  const values = splitLines(text);
  if (values.length > MAX_RPC) return { values, error: "tooMany" };
  return { values, error: values.every(validUrl) ? null : "invalidUrl" };
}

/**
 * The PUT body that sets an item to `values`, or clears it with null. The server replaces a chain's whole list ([] clears it)
 * and clears a key with null.
 */
export function saveBody(id: string, values: string[] | null): ProviderUpdate {
  const chain = chainOf(id);
  if (chain) return { rpc: { [chain]: values ?? [] } };
  const key = values?.[0] ?? null;
  if (id === "jupiter") return { jupiterApiKey: key };
  if (id === "pyth") return { pythApiKey: key };
  if (id === "coingecko") return { coingeckoApiKey: key };
  throw new Error(`Unknown provider ${id}`);
}

/** The host of a URL typed in a text box, to name it in a result without echoing a key that sits in its path or query. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "•••";
  }
}
