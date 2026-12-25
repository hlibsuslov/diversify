import { useMemo } from "react";
import { keepPreviousData, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { MAX_BASKET_ITEMS, type ChainKey, type LiquidityAnswer } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import { useBuySize } from "./buy-context";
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
const MAX_TOKENS = MAX_BASKET_ITEMS;
/** While a measurement waits in the server's queue, look again this often (only reading: a poll never queues anything). */
const POLL_MS = 30_000;
/** A new list (a weight dragged, a buy size typed) is sent once it has held still this long. */
const SETTLE_MS = 300;

export const liquidityKey = (chain: ChainKey, address: string): string => `${chain}:${address.toLowerCase()}`;

/** Each token once, its buy size to the cent (left out when it is not a positive amount), at most `max` (one request's limit: a whole basket). */
export function liquidityTokens(tokens: readonly LiquidityToken[], max = MAX_TOKENS): LiquidityToken[] {
  const seen = new Set<string>();
  const out: LiquidityToken[] = [];
  for (const { chain, address, buyUsd } of tokens) {
    const key = liquidityKey(chain, address);
    if (seen.has(key)) continue;
    seen.add(key);
    const cents = buyUsd !== undefined && Number.isFinite(buyUsd) ? Math.round(buyUsd * 100) / 100 : 0;
    out.push({ chain, address, ...(cents > 0 && { buyUsd: Math.min(cents, 1_000_000) }) });
    if (out.length === max) break;
  }
  return out;
}

/** Look again every 30 s while any profile waits for a measurement that can start today; stop when none does. */
export function liquidityPollMs(answer: LiquidityAnswer | undefined): number | false {
  return answer?.profiles.some((p) => (p.queued && p.wait?.why !== "budget") || p.wait?.why === "queue_full") ? POLL_MS : false;
}

/** The first look asks for measurements, and so does one that finds the queue free again after some tokens got no place in it. */
export const asksToMeasure = (before: LiquidityAnswer | undefined): boolean =>
  before === undefined || (before.profiles.some((p) => p.wait?.why === "queue_full") && !before.profiles.some((p) => p.queued));

/** Something waited, by the last answer or (before the first one) by the caller's, and nothing does now. */
export function measurementEnded(before: LiquidityAnswer | undefined, answer: LiquidityAnswer, waiting: readonly string[] = []): boolean {
  const waited = before ? liquidityPollMs(before) !== false : waiting.length > 0;
  return waited && liquidityPollMs(answer) === false;
}

/**
 * The liquidity profile of each token (what a buy costs at $10 to $10k, and the grade at its buy size). Looking is enough to
 * measure: the first look at a list asks the server to queue what it hasn't measured lately; the polls after it only read, so a
 * token the server gave up on isn't queued again every 30 s by an open dialog.
 *
 * `waiting`: only read, because the caller's own answer (a placement) already queued what it needs, and these tokens of it wait.
 */
export function useLiquidity(tokens: readonly LiquidityToken[], waiting?: readonly string[]) {
  const qc = useQueryClient();
  const wanted = JSON.stringify(liquidityTokens(tokens));
  const settled = useDebounced(wanted, SETTLE_MS);
  const list = useMemo(() => JSON.parse(settled) as LiquidityToken[], [settled]);
  // A new set of waiting tokens is a new look: a placement measures its options two at a time.
  const key = waiting ? [...qk.liquidity(list), "read", ...waiting] : qk.liquidity(list);
  const query = useQuery({
    queryKey: key,
    queryFn: async () => {
      const before = qc.getQueryData<LiquidityAnswer>(key);
      const answer = await api.post<LiquidityAnswer>("/liquidity", { tokens: list, check: !waiting && asksToMeasure(before) });
      // A measurement just ended. Placement reads the same quotes, so it looks again.
      if (measurementEnded(before, answer, waiting)) void qc.invalidateQueries({ queryKey: PLACEMENT_KEY });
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
    loading: query.isFetching || wanted !== settled,
    /** The last request failed: what is shown is older. */
    failed: query.isError,
    retry: () => void query.refetch(),
  };
}

/** A long list's tokens, each once and at one buy size, a request's limit at a time. */
export function lookupChunks(tokens: readonly { chain: ChainKey; address: string }[], buyUsd?: number): LiquidityToken[][] {
  const unique = liquidityTokens(
    tokens.map(({ chain, address }) => ({ chain, address, buyUsd })),
    Number.POSITIVE_INFINITY,
  );
  const chunks: LiquidityToken[][] = [];
  for (let i = 0; i < unique.length; i += MAX_TOKENS) chunks.push(unique.slice(i, i + MAX_TOKENS));
  return chunks;
}

export type LookupState = "loading" | "failed" | "ready";

/**
 * Where a token's answer stands: its request still on its way, refused (rate limit, a token the server doesn't know, offline) or
 * answered. A token no request asked about reads as failed, so nothing claims it was never measured.
 */
export function lookupState(
  chunks: readonly LiquidityToken[][],
  answers: readonly { isPending: boolean; isError: boolean }[],
  chain: ChainKey,
  address: string,
): LookupState {
  const key = liquidityKey(chain, address);
  const at = chunks.findIndex((c) => c.some((t) => liquidityKey(t.chain, t.address) === key));
  const answer = answers[at];
  if (!answer) return "failed";
  return answer.isPending ? "loading" : answer.isError ? "failed" : "ready";
}

/**
 * The last profile of each token of a long list (a picker's rows), a request's limit at a time, without queueing anything: a list scrolled past
 * is not a request to measure every row, so a token never measured reads "Not measured". Graded at the buy of the place it is opened from.
 */
export function useLiquidityLookup(tokens: readonly { chain: ChainKey; address: string }[]) {
  const chunks = lookupChunks(tokens, useBuySize().buyUsd);
  const answers = useQueries({
    queries: chunks.map((list) => ({
      queryKey: [...qk.liquidity(list), "lookup"] as const,
      queryFn: () => api.post<LiquidityAnswer>("/liquidity", { tokens: list, check: false }),
      staleTime: 60_000,
      retry: false,
    })),
  });
  const byToken = new Map<string, LiquidityView>();
  for (const a of answers) for (const p of a.data?.profiles ?? []) byToken.set(liquidityKey(p.chain, p.token), p);
  return (chain: ChainKey, address: string): { profile: LiquidityView | undefined; state: LookupState } => ({
    profile: byToken.get(liquidityKey(chain, address)),
    state: lookupState(chunks, answers, chain, address),
  });
}
