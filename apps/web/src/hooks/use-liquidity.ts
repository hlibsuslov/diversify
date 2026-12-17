import { useMemo } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChainKey, LiquidityAnswer } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import { useDebounced } from "./use-debounced";
import { PLACEMENT_KEY } from "./use-tokens";

/** A profile as the server answers it: the profile, and whether a measurement of it waits in the queue. */
export type LiquidityView = LiquidityAnswer["profiles"][number];

export interface LiquidityToken {
  chain: ChainKey;
  address: string;
  /** One buy of this token, USD; the grade is read at this size (the server's default is $100). */
  buyUsd?: number | undefined;
}

/** The request's own limit. */
const MAX_TOKENS = 40;
/** While a measurement waits in the server's queue, look again this often. */
const POLL_MS = 10_000;
/** A new list (a weight dragged, a buy size typed) is sent once it has held still this long. */
const SETTLE_MS = 300;

export const liquidityKey = (chain: ChainKey, address: string): string => `${chain}:${address.toLowerCase()}`;

/** Each token once, its buy size to the cent (left out when it is not a positive amount), at most 40 tokens. */
export function liquidityTokens(tokens: readonly LiquidityToken[]): LiquidityToken[] {
  const seen = new Set<string>();
  const out: LiquidityToken[] = [];
  for (const { chain, address, buyUsd } of tokens) {
    const key = liquidityKey(chain, address);
    if (seen.has(key)) continue;
    seen.add(key);
    const cents = buyUsd !== undefined && Number.isFinite(buyUsd) ? Math.round(buyUsd * 100) / 100 : 0;
    out.push({ chain, address, ...(cents > 0 && { buyUsd: Math.min(cents, 1_000_000) }) });
    if (out.length === MAX_TOKENS) break;
  }
  return out;
}

/** Look again every 10 s while any profile is queued for a measurement; stop when none is. */
export function liquidityPollMs(answer: LiquidityAnswer | undefined): number | false {
  return answer?.profiles.some((p) => p.queued) ? POLL_MS : false;
}

/**
 * The liquidity profile of each token (what a buy costs at $10 to $10k, and the grade at its buy size). Looking is enough to
 * measure: the server queues tokens it has not measured, and this keeps asking until none waits. Read-only.
 */
export function useLiquidity(tokens: readonly LiquidityToken[]) {
  const qc = useQueryClient();
  const settled = useDebounced(JSON.stringify(liquidityTokens(tokens)), SETTLE_MS);
  const list = useMemo(() => JSON.parse(settled) as LiquidityToken[], [settled]);
  const key = qk.liquidity(list);
  const query = useQuery({
    queryKey: key,
    queryFn: async () => {
      const before = qc.getQueryData<LiquidityAnswer>(key);
      const answer = await api.post<LiquidityAnswer>("/liquidity", { tokens: list, check: true });
      // A measurement just ended. Placement reads the same quotes, so it looks again.
      if (liquidityPollMs(before) !== false && liquidityPollMs(answer) === false) void qc.invalidateQueries({ queryKey: PLACEMENT_KEY });
      return answer;
    },
    enabled: list.length > 0,
    refetchInterval: (q) => liquidityPollMs(q.state.data),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: false,
  });
  const byToken = useMemo(() => new Map((query.data?.profiles ?? []).map((p) => [liquidityKey(p.chain, p.token), p] as const)), [query.data]);
  return {
    profileOf: (chain: ChainKey, address: string): LiquidityView | undefined => byToken.get(liquidityKey(chain, address)),
    /** The first answer is still on its way. */
    loading: query.isFetching,
  };
}
