import { useEffect, useRef, useState } from "react";
import type { DeviceWaiting } from "@diversify/shared";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import type { ApiKey } from "@/lib/types";
import { approvedElsewhere, askingNow, collectedKey, connectedKey, type GuideState } from "./connect-model";

/** The terminal asks every 2 seconds; the panel looks as often as that is worth, and only while the tab is shown. */
const LOOK_MS = 2_500;
const refused = (error: unknown) => error instanceof ApiError && error.status === 403;
/** The terminal picks its key up within seconds of the yes. */
const PICKUP_MS = 20_000;

/** Notices that the pasted line's request was approved in another tab or from the printed link. */
function useApprovedElsewhere(keys: readonly ApiKey[] | undefined, approved: boolean, names: readonly string[], onFound: (key: ApiKey) => void) {
  const before = useRef<{ names: string; ids: ReadonlySet<string> } | null>(null);
  const watched = names.join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new list of keys or another line to watch is what matters
  useEffect(() => {
    if (approved) before.current = null;
    if (approved || !keys) return;
    if (before.current?.names !== watched) {
      before.current = { names: watched, ids: new Set(keys.map((k) => k.id)) };
      return;
    }
    const found = approvedElsewhere(keys, before.current.ids, names);
    if (found) onFound(found);
  }, [keys, approved, watched]);
}

/** True once an approval has stood long enough for its key to be there. */
function usePickupOverdue(approval: string): boolean {
  const [overdue, setOverdue] = useState("");
  useEffect(() => {
    if (!approval) return;
    const timer = setTimeout(() => setOverdue(approval), PICKUP_MS);
    return () => clearTimeout(timer);
  }, [approval]);
  return approval !== "" && overdue === approval;
}

/** What the guide learns by looking while a line is out: who asks, whether the key was picked up, whether it has called. */
export function useLineWatch({
  state,
  names,
  asked,
  onElsewhere,
}: {
  state: GuideState;
  names: readonly string[];
  /** A line to paste is on screen. */
  asked: boolean;
  onElsewhere: (key: ApiKey) => void;
}) {
  const approved = state.key !== "";
  const waiting = useQuery({
    queryKey: qk.deviceWaiting,
    queryFn: () => api.get<DeviceWaiting>("/auth/device/waiting"),
    enabled: !approved && asked,
    // Without a wallet sign-in the list is refused for good.
    retry: (count, error) => !refused(error) && count < 1,
    refetchInterval: (q) => (refused(q.state.error) ? false : LOOK_MS),
    gcTime: 0,
  });
  const noRequests = refused(waiting.error);
  const keys = useQuery({
    queryKey: qk.apiKeys,
    queryFn: () => api.get<ApiKey[]>("/api-keys"),
    refetchInterval: (q) => {
      if (!approved) return asked && !noRequests ? LOOK_MS : false;
      return connectedKey(q.state.data ?? [], state.key, state.since) ? false : LOOK_MS;
    },
  });
  const connected = approved && connectedKey(keys.data ?? [], state.key, state.since) !== null;
  const overdue = usePickupOverdue(approved ? `${state.key} ${state.since}` : "");
  const lost = overdue && keys.data !== undefined && collectedKey(keys.data, state.key, state.since) === null;
  useApprovedElsewhere(keys.data, approved, names, onElsewhere);
  const asking = approved ? null : askingNow(waiting.data?.waiting ?? [], names);
  return { waiting, keys, noRequests, connected, lost, asking };
}
