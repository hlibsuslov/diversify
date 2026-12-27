import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MarketStatus, PricingPolicy, PricingPolicyApplyResult } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";

/** The US market now and which reference sources price the share in each part of the day. Read again every minute. */
function useMarketStatus() {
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

/** Reference price coverage and current time for stock strategy views. */
export function useMarketClock() {
  const q = useMarketStatus();
  const now = useNow();
  return {
    now,
    pending: q.isPending,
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
    meta: { answers: "nod" },
    mutationFn: (policy: PricingPolicy) => api.post<PricingPolicyApplyResult>("/strategies/pricing-policy", { policy, dryRun: false }),
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: qk.strategies }),
        qc.invalidateQueries({ queryKey: qk.overview }),
        qc.invalidateQueries({ queryKey: qk.executionsAll }),
      ]),
  });
}
