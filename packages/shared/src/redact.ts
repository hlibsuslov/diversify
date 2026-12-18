/**
 * Error texts from RPC clients and HTTP libraries can quote the endpoint they called, API key included (viem's errors carry the
 * URL; some providers put the key in the path or query, or in a WebSocket URL). Before such a text is stored or shown, every URL
 * is cut down to its host, and bearer tokens and key-like query parameters are masked.
 */
export function redactSecrets(text: string): string {
  return (
    text
      // The host only: no path, query or user:password@ (shared code runs without a URL global in its type environment).
      .replace(/\b(?:https?|wss?):\/\/([^\s"'<>)/?#]*)[^\s"'<>)]*/gi, (_url, authority: string) => {
        const host = authority.slice(authority.lastIndexOf("@") + 1);
        return host || "[url]";
      })
      .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]")
      .replace(/\b(api[-_]?key|apikey|access[-_]?token|token|key|secret)=([^&\s"']+)/gi, "$1=[redacted]")
  );
}
