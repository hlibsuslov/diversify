import { useQueries } from "@tanstack/react-query";
import type { ChainKey, Token } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

export interface TokenRef {
  chain: ChainKey;
  address: string;
}

export interface TokenLookup {
  ref: TokenRef;
  token: Token | undefined;
  pending: boolean;
}

/**
 * Catalog entries (with market data) for tokens on any chain. Same cache key as the rest of the app, so a token
 * the Tokens screen already loaded costs nothing, and the browser only ever talks to our own server.
 */
export function useTokenLookups(refs: TokenRef[]): TokenLookup[] {
  const results = useQueries({
    queries: refs.map((r) => ({
      queryKey: qk.token(r.chain, r.address),
      queryFn: ({ signal }: { signal: AbortSignal }) => api.get<Token>(`/tokens/${r.chain}/${r.address}`, undefined, signal),
      staleTime: 60_000,
      retry: false,
    })),
  });
  return refs.map((ref, i) => ({ ref, token: results[i]?.data, pending: results[i]?.isPending ?? false }));
}
