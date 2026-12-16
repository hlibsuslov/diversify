import { isRpcUrl, type ChainKey } from "@diversify/shared";
import type { ProviderItem, ProviderUpdate } from "@/hooks/use-providers";

/** The most RPC endpoints the server keeps per chain. */
export const MAX_RPC = 5;
/** The server's limits on one value: an RPC URL is 8 to 500 characters, a key up to 200. */
const MIN_URL = 8;
const MAX_URL = 500;
export const MAX_KEY = 200;

export type DraftError = "tooMany" | "invalidUrl" | "keyTooLong" | "masked" | "duplicate";

export const chainOf = (id: string): ChainKey | null => (id.startsWith("rpc:") ? (id.slice("rpc:".length) as ChainKey) : null);

/** The lines of a text box, trimmed, without the empty ones. */
export const splitLines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

const validUrl = (url: string) => url.length >= MIN_URL && url.length <= MAX_URL && isRpcUrl(url);

/** What the panel shows in place of a hidden part. A value containing it was copied from the screen, not the real one. */
export const MASK = "••••";

/** What was typed for an item, checked before it is sent: the URLs of an RPC list, or the one key. Nothing typed gives no values and no error. */
export function parseDraft(kind: ProviderItem["kind"], text: string): { values: string[]; error: DraftError | null } {
  if (kind === "key") {
    const key = text.trim();
    // The masked value from the list ("••••1234") is not a key: sending it would replace the real one with dots.
    if (key.includes("•")) return { values: [key], error: "masked" };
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
  if (id === "uniswap") return { uniswapApiKey: key };
  if (id === "pyth") return { pythApiKey: key };
  if (id === "coingecko") return { coingeckoApiKey: key };
  throw new Error(`Unknown provider ${id}`);
}

/** The host of a URL typed in a text box, to name it in a result without echoing a key that sits in its path or query. */
export function hostOf(url: string): string {
  try {
    return maskHost(new URL(url).host);
  } catch {
    return MASK;
  }
}

/**
 * A host with a key-like first label hidden: some providers put the key in the subdomain
 * (`<key>.solana-mainnet.quiknode.pro`). A label of 16+ characters that mixes letters and digits is treated as one.
 */
export function maskHost(host: string): string {
  const labels = host.split(".");
  if (labels.length < 3) return host;
  const first = labels[0]!;
  const secretLike = first.length >= 16 && /\d/.test(first) && /[a-z]/i.test(first);
  return secretLike ? [MASK, ...labels.slice(1)].join(".") : host;
}

/**
 * An RPC URL as the panel may show it: scheme and host, with a path or query (where keys usually sit) and a key-like
 * subdomain replaced by dots. Also applied to the server's already masked values, which hide the path but not a subdomain.
 */
export function maskRpcUrl(url: string): string {
  try {
    const u = new URL(url);
    const hidden = u.pathname.length > 1 || u.search.length > 0 || u.username !== "" || u.password !== "";
    return `${u.protocol}//${maskHost(u.host)}${hidden ? `/${MASK}` : ""}`;
  } catch {
    return MASK;
  }
}

// ---------- The RPC list editor ----------

/** One endpoint in the editor. `url` is the full value, kept in memory only; the screen shows `maskRpcUrl(url)`. */
export interface RpcEntry {
  /** A local id for keys, results and focus; never derived from the URL. */
  id: string;
  url: string;
}

let nextEntry = 0;
export const newEntry = (url: string): RpcEntry => ({ id: `e${++nextEntry}`, url });

/** The list with one entry moved by `delta` places (−1 up, +1 down); unchanged at either end. */
export function moveEntry<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const to = index + delta;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  [next[index], next[to]] = [next[to]!, next[index]!];
  return next;
}

/** The typed lines added at the end of the list, after the checks the server would make, plus repeats and the limit. */
export function addEntries(list: readonly RpcEntry[], text: string): { list: RpcEntry[]; error: DraftError | null } {
  const lines = splitLines(text);
  if (lines.length === 0) return { list: [...list], error: null };
  if (!lines.every(validUrl)) return { list: [...list], error: "invalidUrl" };
  const seen = new Set(list.map((e) => e.url));
  for (const line of lines) {
    if (seen.has(line)) return { list: [...list], error: "duplicate" };
    seen.add(line);
  }
  if (list.length + lines.length > MAX_RPC) return { list: [...list], error: "tooMany" };
  return { list: [...list, ...lines.map(newEntry)], error: null };
}

/** Whether the edited list differs from the saved one, order included. */
export const listChanged = (saved: readonly string[], list: readonly RpcEntry[]) => saved.length !== list.length || list.some((e, i) => e.url !== saved[i]);

// ---------- Test results ----------

export type TestOutcome = "ok" | "timeout" | "auth" | "rateLimited" | "wrongNetwork" | "unreachable" | "failed";

/**
 * What a failed check means, from the server's message (rpc-probe.ts and routes-providers.ts), so the panel can say it
 * in the owner's language. The message itself is already free of keys; an unknown one is shown as it is.
 */
export function testOutcome(ok: boolean, message: string | null | undefined): TestOutcome {
  if (ok) return "ok";
  const m = message ?? "";
  if (/no answer within|timed? ?out|timeout|aborted/i.test(m)) return "timeout";
  if (/HTTP 40[13]\b/.test(m)) return "auth";
  if (/HTTP 429\b/.test(m)) return "rateLimited";
  if (/wrong network/i.test(m)) return "wrongNetwork";
  if (/cannot connect|fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(m)) return "unreachable";
  return "failed";
}
