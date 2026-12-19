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

export function redactSecrets(text: string): string {
  return (
    text
      .replace(/\b(?:https?|wss?):\/\/[^\s"'<>)]+/gi, hostOf)
      // A Telegram bot token, with or without the api.telegram.org/bot prefix.
      .replace(/(?<!\d)(\d{5,}):[A-Za-z0-9_-]{30,}/g, "$1:[redacted]")
      .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]")
      .replace(/\b(x-api-key|api[-_]?key|x-access-token)(\s*:\s*)[^\s,;"'}]+/gi, "$1$2[redacted]")
      .replace(/"((?:x-)?api[-_]?key|apikey|(?:x-)?access[-_]?token|token|secret|password|auth)"(\s*:\s*)"[^"]*"/gi, '"$1"$2"[redacted]"')
      .replace(/\b(api[-_]?key|apikey|access[-_]?token|token|key|secret|password|auth)=([^&\s"']+)/gi, "$1=[redacted]")
  );
}
