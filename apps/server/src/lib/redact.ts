/**
 * Error texts from RPC clients and HTTP libraries can quote the endpoint they called, API key included (viem's errors carry the
 * URL; some providers put the key in the path or query). Before such a text is stored or shown, every URL is cut down to its
 * host, and bearer tokens and key-like query parameters are masked.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/https?:\/\/[^\s"'<>)]+/gi, (url) => {
      try {
        return new URL(url).host;
      } catch {
        return "[url]";
      }
    })
    .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]")
    .replace(/\b(api[-_]?key|apikey|token|key|secret)=([^&\s"']+)/gi, "$1=[redacted]");
}
