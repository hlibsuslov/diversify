/**
 * Error texts from RPC clients and HTTP libraries can quote the endpoint they called, API key included (viem's errors carry the
 * URL; some providers put the key in the path or query, or in a WebSocket URL). Before such a text is stored or shown, every URL
 * is cut down to its host, and tokens, key-like parameters, headers and JSON fields are masked.
 */

// The WHATWG URL parser, as in browsers and Node: shared code is typed without DOM or Node globals.
const UrlParser = (globalThis as unknown as { URL: new (url: string) => { host: string } }).URL;

/** The URL's host as the URL parser reads it (`\` as `/`, user:password@ dropped), or "[url]" when it can't be parsed. */
function hostOf(url: string): string {
  try {
    return new UrlParser(url).host || "[url]";
  } catch {
    return "[url]";
  }
}

/** RPC providers that put the key in the path: `eth-mainnet.g.alchemy.com/v2/KEY`, `mainnet.infura.io/v3/KEY`, `….quiknode.pro/KEY/`. */
const KEYED_HOST = String.raw`(?:[\w-]+\.)*(?:alchemy\.com|alchemyapi\.io|infura\.io|quiknode\.pro|ankr\.com|chainstack\.com|helius-rpc\.com|drpc\.org|blastapi\.io|getblock\.io)`;

export function redactSecrets(text: string): string {
  return (
    text
      .replace(/\b(?:https?|wss?):\/\/[^\s"'<>)]+/gi, hostOf)
      // The same providers quoted without a scheme.
      .replace(new RegExp(String.raw`\b(${KEYED_HOST})\/[^\s"'<>)]+`, "gi"), "$1")
      // A Telegram bot token, with or without the api.telegram.org/bot prefix.
      .replace(/(?<!\d)(\d{5,}):[A-Za-z0-9_-]{30,}/g, "$1:[redacted]")
      .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]")
      .replace(/\b(x-api-key|api[-_]?key|x-access-token)(\s*:\s*)[^\s,;"'}]+/gi, "$1$2[redacted]")
      .replace(/(["'])((?:x-)?api[-_]?key|apikey|(?:x-)?access[-_]?token|token|secret|password|auth)\1(\s*:\s*)(["'])[^"']*\4/gi, "$1$2$1$3$4[redacted]$4")
      // A seed phrase (BIP-39: 12 to 24 words of 3 to 8 lowercase letters), with whatever such words run on around it. Ordinary
      // text breaks such a run early with a short word, a capital or punctuation.
      .replace(/\b[a-z]{3,8}(?: [a-z]{3,8}){11,}\b/g, "[redacted words]")
      .replace(/\b(api[-_]?key|apikey|access[-_]?token|token|key|secret|password|auth)=([^&\s"']+)/gi, "$1=[redacted]")
  );
}
