import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  marketPhaseAt,
  nextMarketPhaseChange,
  type MarketPhase,
  type MarketStatus,
  type PricingPolicy,
  type PricingPolicyApplyResult,
  type ReferenceCoverage,
} from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

/** The US market now and which reference sources price the share in each part of the day. Read again every minute. */
export function useMarketStatus() {
  return useQuery({
    queryKey: qk.market,
    queryFn: ({ signal }) => api.get<MarketStatus>("/market", undefined, signal),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
}

/** The current time, refreshed every `everyMs` so countdowns and the market phase stay true while a page stays open. */
export function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

export interface MarketClock {
  now: Date;
  /** The server's answer; its phase and times are only the first reading, the clock below recomputes them locally. */
  status: MarketStatus | undefined;
  pending: boolean;
  failed: boolean;
  phase: MarketPhase;
  /** The first minute the phase differs from now's. */
  nextChangeAt: Date;
  /** The phase after that change. */
  nextPhase: MarketPhase;
  coverage: ReferenceCoverage | null;
}

/**
 * The market as the panel shows it: the sources come from the server, the phase and its change are worked out here from the same
 * calendar, so they stay right between two refetches. Ticks every 30 seconds.
 */
export function useMarketClock(): MarketClock {
  const q = useMarketStatus();
  const now = useNow();
  // The calendar moves by the minute: one computation per minute, not per render.
  const minute = Math.floor(now.getTime() / 60_000);
  const { phase, nextChangeAt, nextPhase } = useMemo(() => {
    const at = new Date(minute * 60_000);
    const change = nextMarketPhaseChange(at);
    return { phase: marketPhaseAt(at), nextChangeAt: change, nextPhase: marketPhaseAt(change) };
  }, [minute]);
  return {
    now,
    status: q.data,
    pending: q.isPending,
    failed: q.isError && !q.data,
    phase,
    nextChangeAt,
    nextPhase,
    coverage: q.data?.coverage ?? null,
  };
}

/** Which strategies a pricing policy would change and how many unsigned buys that replans. Nothing is changed. */
export function usePricingPolicyPreview(policy: PricingPolicy, enabled: boolean) {
  return useQuery({
    queryKey: ["pricing-policy-preview", policy],
    queryFn: () => api.post<PricingPolicyApplyResult>("/strategies/pricing-policy", { policy, dryRun: true }),
    enabled,
    staleTime: 0,
    gcTime: 0,
  });
}

/** Owner-only: sets the policy on the open strategies that buy stocks and replans their unsigned buys. */
export function useApplyPricingPolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (policy: PricingPolicy) => api.post<PricingPolicyApplyResult>("/strategies/pricing-policy", { policy, dryRun: false }),
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.strategies }),
        qc.invalidateQueries({ queryKey: qk.overview }),
        qc.invalidateQueries({ queryKey: qk.executionsAll }),
      ]),
  });
}
